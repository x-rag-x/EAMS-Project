/* EAMS Timetable Workspace — Frontend Module
 * Unified with EAMS base.css design system.
 * Zero hardcoded college branding · Pure live API architecture.
 * ?tab=dash routing · Equal slot sizing & spacing · Editable presets.
 */

// ── Master State & Data Holders (populated ONLY via API) ──

const ALL_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const DAYS = ALL_DAYS;

function getEffectiveSaturdayMode() {
  const raw = (_publicSettings && _publicSettings.academic && _publicSettings.academic.saturdayMode) || 'Mode 1';
  return (raw === 'Mode 2' || raw === 'separate' || raw === 2) ? 2 : 1;
}

function getActiveDays(env = null) {
  const currentEnv = env || (typeof state !== 'undefined' && state && state.env) || 'development';
  if (currentEnv === 'production') {
    return ALL_DAYS;
  }
  return getEffectiveSaturdayMode() === 2 ? ALL_DAYS : WEEKDAYS;
}

// Periods array structure: [code, start24, end24, label, time12]
let PERIODS = [
  ['P1', '08:30', '09:15', 'Period 1', '8:30 AM – 9:15 AM'],
  ['P2', '09:15', '10:00', 'Period 2', '9:15 AM – 10:00 AM'],
  ['P3', '10:15', '11:00', 'Period 3', '10:15 AM – 11:00 AM'],
  ['P4', '11:00', '11:45', 'Period 4', '11:00 AM – 11:45 AM'],
  ['P5', '11:45', '12:30', 'Period 5', '11:45 AM – 12:30 PM'],
  ['P6', '12:30', '13:15', 'Period 6', '12:30 PM – 1:15 PM'],
  ['P7', '14:00', '14:45', 'Period 7', '2:00 PM – 2:45 PM'],
  ['P8', '14:45', '15:30', 'Period 8', '2:45 PM – 3:30 PM'],
  ['P9', '15:45', '16:30', 'Period 9', '3:45 PM – 4:30 PM']
];

let SUBJECTS = [];
let TEACHERS = [];
let ROOMS = [];
let SECTIONS = [];
let BREAK_PERIODS = new Set();
let TIMING_SETS = [];
let LAYOUT_PRESETS = [];

// Master data maps (cached directly from /api/timetable/master-data)
let _masterData = { departments: [], classes: [], subjects: [], teachers: [], rooms: [] };
let _publicSettings = null;
window._masterData = _masterData;
window._publicSettings = _publicSettings;
window.SECTIONS = SECTIONS;

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
window.esc = esc;
const uid = () => `tt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

// ── 12-Hour Time Formatter ──
function format12h(timeStr) {
  if (!timeStr) return '';
  const parts = String(timeStr).trim().split(':');
  let h = parseInt(parts[0], 10);
  if (isNaN(h)) return timeStr;
  const m = (parts[1] || '00').slice(0, 2);
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m} ${ampm}`;
}

function formatSubjectDisplay(subject) {
  if (!subject) return '';
  const str = String(subject).trim();
  const found = (_masterData.subjects || []).find(s =>
    String(s._id) === str ||
    (s.code && s.code.toLowerCase() === str.toLowerCase()) ||
    (s.name && s.name.toLowerCase() === str.toLowerCase()) ||
    (s.shortName && s.shortName.toLowerCase() === str.toLowerCase()) ||
    (`${s.code} ${s.shortName || ''}`.trim().toLowerCase() === str.toLowerCase())
  );
  if (found) {
    const code = (found.code || '').trim();
    const sc = (found.shortName || found.name || '').trim();
    return `${code} ${sc}`.trim() || found.name;
  }
  return str;
}

// ── Accurate Lab Subject Detection Helper ──
function isLabSubject(item, optSubjName) {
  if (!item && !optSubjName) return false;

  // Direct explicit boolean / type check
  if (typeof item === 'object' && item !== null) {
    if (item.isLab === true || item.isLab === 'true') return true;
    if (item.type === 'Lab' || item.type === 'Laboratory') return true;
  }

  // Extract text to inspect
  let str = '';
  if (typeof item === 'string') {
    str = item.trim();
  } else if (item && typeof item === 'object') {
    str = String(item.subject || item.subjectName || item.shortName || item.name || item.code || optSubjName || '').trim();
  } else if (optSubjName) {
    str = String(optSubjName).trim();
  }

  if (!str) return false;

  // String regex detection:
  // - Word "lab", "laboratory", "practical", "practicals"
  // - Suffix/token: "-L", "_L", "(L)", "[L]", "/L", "-Lab", "_Lab", "(Lab)", " L" at word/token boundaries
  if (/\b(?:lab|laboratory|practicals?)\b/i.test(str)) return true;
  if (/(?:[-_]|\s|\/|\()l(?:ab)?(?:\)|\b|$)/i.test(str)) return true;

  // Lookup in _masterData.subjects
  const subjectsList = (_masterData && Array.isArray(_masterData.subjects)) ? _masterData.subjects : [];
  if (subjectsList.length) {
    const strLower = str.toLowerCase();
    const found = subjectsList.find(s => {
      if (!s) return false;
      const sId = String(s._id || '');
      const sCode = String(s.code || '').toLowerCase();
      const sShort = String(s.shortName || '').toLowerCase();
      const sName = String(s.name || '').toLowerCase();
      const sDisplay = `${sCode} ${sShort}`.trim();
      return sId === str ||
             (sCode && sCode === strLower) ||
             (sShort && sShort === strLower) ||
             (sName && sName === strLower) ||
             (sDisplay && sDisplay === strLower) ||
             (strLower.includes(sCode) && sShort && strLower.includes(sShort));
    });

    if (found) {
      if (found.type === 'Lab' || found.type === 'Laboratory' || found.isLab === true) return true;
      const fName = String(found.name || '');
      const fShort = String(found.shortName || '');
      const fCode = String(found.code || '');
      if (/\b(?:lab|laboratory|practicals?)\b/i.test(fName) || /(?:[-_]|\s|\/|\()l(?:ab)?(?:\)|\b|$)/i.test(fName)) return true;
      if (/\b(?:lab|laboratory|practicals?)\b/i.test(fShort) || /(?:[-_]|\s|\/|\()l(?:ab)?(?:\)|\b|$)/i.test(fShort)) return true;
      if (/\b(?:lab|laboratory|practicals?)\b/i.test(fCode) || /(?:[-_]|\s|\/|\()l(?:ab)?(?:\)|\b|$)/i.test(fCode)) return true;
    }
  }

  // If item is an object with slots or lab room
  if (typeof item === 'object' && item !== null) {
    if (item.room && typeof item.room === 'string' && /\b(?:lab|laboratory)\b/i.test(item.room)) {
      const dur = Number(item.span || item.duration || 0);
      if (dur >= 2) return true;
    }
    if (Array.isArray(item.slots) && item.slots.length > 0) {
      if (item.slots.some(s => s && (s.type === 'Lab' || s.isLab === true || isLabSubject(s)))) {
        return true;
      }
    }
  }

  return false;
}

function isSlotLabPart(slot) {
  if (!slot) return false;
  if (typeof slot === 'object') {
    if (slot.part === 'lab') return true;
    if (slot.part === 'theory' || slot.part === 'single') return false;
    if (slot.isLab === true || slot.isLab === 'true' || slot.kind === 'lab' || slot.type === 'Lab' || slot.type === 'Laboratory') {
      return true;
    }
    if (slot.isLab === false || slot.type === 'Theory') return false;
  }
  return isLabSubject(slot);
}

function timeFor(period) {
  const found = PERIODS.find(x => x[0] === period);
  return found ? `${format12h(found[1])} – ${format12h(found[2])}` : period;
}

function spanTimeFor(period, duration = 1) {
  const startIdx = PERIODS.findIndex(x => x[0] === period);
  if (startIdx < 0) return timeFor(period);
  const endIdx = Math.min(PERIODS.length - 1, startIdx + Number(duration || 1) - 1);
  return `${format12h(PERIODS[startIdx][1])} – ${format12h(PERIODS[endIdx][2])}`;
}

// ── Toast & Navigation Notifications ──
const notify = (message, type = 'info') => {
  // Any faculty double-booked notification must be rendered via black showToast
  if (type === 'black' || (typeof message === 'string' && /Faculty double-booked/i.test(message))) {
    const formatted = typeof message === 'string' && message.startsWith('<re-icon icon="x-circle"></re-icon>') ? message : `<re-icon icon="x-circle"></re-icon> ${message}`;
    if (typeof showToast === 'function') return showToast(formatted, 'black');
  }
  // User Requirement 1: Live updating sync text near [Draft — unpublished] instead of spammy dbToast
  if (type === 'saving') {
    setLiveSyncStatus('saving', typeof message === 'string' ? message : 'Saving..');
    return;
  }
  if (type === 'success') {
updateLiveSyncFromCurrentState();
    const isSilentSave = typeof message === 'string' && (/saved/i.test(message) || /relocated/i.test(message) || /slot/i.test(message) || /draft/i.test(message) || /auto-fixed/i.test(message) || /copied/i.test(message));
    if (!isSilentSave && typeof showToast === 'function') {
      showToast(message, 'success');
    }
    return;
  }
  if (type === 'error') {
    setLiveSyncStatus('error', 'Error');
    if (typeof dbToast === 'function') return dbToast(message, 'error');
    if (typeof showToast === 'function') return showToast(message, 'error');
    return;
  }
  if (typeof showToast === 'function') return showToast(message, type);
  if (typeof showPopup === 'function') return showPopup(message, 'Timetable System', type || 'info');
};
window.notify = notify;

let _authGateRedirectTimer = null;
let _authGateCountdownTimer = null;

function clearAuthGateTimers() {
  if (_authGateRedirectTimer) {
    clearTimeout(_authGateRedirectTimer);
    _authGateRedirectTimer = null;
  }
  if (_authGateCountdownTimer) {
    clearInterval(_authGateCountdownTimer);
    _authGateCountdownTimer = null;
  }
}

function redirectToLoginNow() {
  clearAuthGateTimers();
  try {
    sessionStorage.removeItem('eams_return_url');
    sessionStorage.removeItem('eams_verify_return');
  } catch (_) {}
  window.location.replace('/signin');
}
window.redirectToLoginNow = redirectToLoginNow;

function showAccessDeniedGate() {
  clearAuthGateTimers();
  const loader = document.getElementById('page-loader');
  if (loader) loader.style.display = 'none';
  const gate = document.getElementById('auth-gate');
  if (gate) gate.style.display = 'flex';

  const loginBtn = document.getElementById('auth-gate-login-btn');
  if (loginBtn && !loginBtn.dataset.bound) {
    loginBtn.dataset.bound = '1';
    loginBtn.addEventListener('click', redirectToLoginNow);
  }
  const homeBtn = document.getElementById('auth-gate-home-btn');
  if (homeBtn && !homeBtn.dataset.bound) {
    homeBtn.dataset.bound = '1';
    homeBtn.addEventListener('click', goHome);
  }

  let remaining = 5;
  const countdownEl = document.getElementById('auth-gate-countdown');
  if (countdownEl) {
    countdownEl.textContent = `Redirecting to login page in ${remaining}s…`;
  }
  _authGateCountdownTimer = setInterval(() => {
    remaining -= 1;
    if (countdownEl) {
      countdownEl.textContent = remaining > 0
        ? `Redirecting to login page in ${remaining}s…`
        : 'Redirecting to login page…';
    }
    if (remaining <= 0) {
      clearInterval(_authGateCountdownTimer);
      _authGateCountdownTimer = null;
    }
  }, 1000);
  _authGateRedirectTimer = setTimeout(() => {
    redirectToLoginNow();
  }, 5000);
}

function goHome() {
  clearAuthGateTimers();
  if (window.MusterSidebar) window.MusterSidebar.goHome();
}

function openUserProfile() {
  if (window.MusterSidebar) window.MusterSidebar.openProfile();
}

// account menu in the shared sidebar
if (window.MusterSidebar) {
  window.MusterSidebar.configure({
    profile: openUserProfile,
    notifications: () => switchTab('notifications')
  });
}

function updateDocumentTitle() {
  const titles = {
    production: 'Production · Timetable | Muster',
    editor: 'Draft Editor · Timetable | Muster',
    workload: 'Faculty Workload & Schedule · Timetable | Muster',
    faculty: 'Faculty Workload & Schedule · Timetable | Muster',
    rooms: 'Room Allocations · Timetable | Muster',
    overview: 'Department Overview · Timetable | Muster',
    exports: 'Export Center · Timetable | Muster',
    approvals: 'Conflict & Approvals · Timetable | Muster',
    presets: 'Layout Presets · Timetable | Muster',
    history: 'Version History · Timetable | Muster',
    attendance: 'Attendance Insights · Timetable | Muster',
    subjects: 'Department Subjects Curriculum · Timetable | Muster',
    dashboard: 'Operations Dashboard · Timetable | Muster',
    notifications: 'Notifications · Timetable | Muster'
  };
  document.title = titles[state.view] || 'Timetable Workspace · Muster';
}

// ── Application State ──
const state = {
  view: 'grid',
  env: 'development',
  filterDept: 'all',
  filterBatch: 'all',
  filterSection: '',
  search: '',
  selectedId: null,
  selectedPresetId: null,
  clipboard: null,
  entries: [],
  production: [],
  tabData: {}, // per-tab storage { [tabId]: { classId, env, entries, production, draftTemplateId, draftTemplateStatus, devSource, dirty } }
  dirty: false,
  freezePanes: true,
  showEmptyGrid: false,
  showEmptyGridSections: new Set(),
  generator: null,
  modalBusy: false,
  draftTemplateId: null,
  devWorkspaceId: null,
  devRevision: undefined,
  devHasDraft: false,
  devBaseGrid: null,
  devHistory: { canUndo: false, canRedo: false },
  devSlotRevs: {},
  draftTemplateStatus: null,
  devSource: 'development',
  loading: true,
  versions: [],
  loadingVersions: false,
  historyTrack: 'production',
  attendanceInsights: null,
  loadingAttendance: false,
  attendanceRange: 30,
  attendanceSubject: '',
  attendanceSearch: '',
  substitutions: [],
  activeLeaves: [],
  loadingSubstitutions: false,
  workloadTab: 'faculty',
  presetTab: 'templates',
  academicCalendar: null,
  loadingCalendar: false,
  selectedFaculty: '',
  selectedRoom: '__all__',
  commitApprovals: [],
  loadingCommitApprovals: false,
  dashboardData: null,
  loadingDashboard: false,
  dashboardDate: todayIST(),
  dashboardDeptFilter: 'all',
  dashboardTab: 'desk',
  ignoredBoardIds: new Set(),
  floorBlock: '',
  floorLevel: '',
  floorSelectedHall: '',
  floorScrubTime: null,
  floorScrubDragging: false,
  expandedPanel: null,
  cockpitCalMonth: new Date().getMonth(),
  cockpitCalYear: new Date().getFullYear(),
  nudgedAlerts: new Set(),
  subjectDeptFilter: 'all',
  subjectRegFilter: 'all',
  subjectFilter: 'all',
  subjectSearch: '',
  subjectViewMode: 'grid',
  subjectsList: [],
  loadingSubjects: false
};

// Getter/setter alias for environment mode
Object.defineProperty(state, 'mode', {
  get() { return this.env; },
  set(val) { this.env = val; },
  configurable: true,
  enumerable: false
});
window.state = state;

// Returns raw entries based on active environment (Fix 4)
function getRawActiveEntries(tabId) {
  const currentTabId = tabId || (window.workspace && window.workspace.activeTabId);
  const td = currentTabId && state.tabData ? state.tabData[currentTabId] : null;
  if (td) {
    return state.env === 'production' ? (td.production || []) : (td.entries || []);
  }
  return state.env === 'production' ? (state.production || []) : (state.entries || []);
}

// ── Read-Only State Guard ──
function canUserComment() {
  if (state.workspaceCapabilities) return Boolean(state.workspaceCapabilities.canComment);
  return state.env === 'development' && !isReadOnlyMode();
}

function isReadOnlyMode() {
  if (isUserAdminOrPrincipalReadOnly()) return true;
  if (state.env !== 'development' || state.draftTemplateStatus === 'pending_approval' || state.draftState === 'submitted') return true;
  if (state.workspaceCapabilities) {
    return !(state.workspaceCapabilities.canEditSlots || state.workspaceCapabilities.canFillSlots);
  }
  return false;
}

// ── Undo / Redo from the action log (plan task 1.4) ──
// The page keeps no copies of the grid. Undo and redo are requests to the server, which rebuilds
// what can be undone from the user's logged actions (per class), so they survive a reload and are
// themselves logged. `state.devHistory` only remembers whether the buttons should be enabled.
let _isHistoryOpBusy = false;
let _lastHistoryOpTime = 0;

function syncHistoryButtons() {
  const h = state.devHistory || {};
  const pending = state.draftTemplateStatus === 'pending_approval' || state.draftState === 'submitted';
  const undoBtn = document.getElementById('undo-btn');
  const redoBtn = document.getElementById('redo-btn');
  if (undoBtn) undoBtn.disabled = !h.canUndo || pending;
  if (redoBtn) redoBtn.disabled = !h.canRedo || pending;
}

// Asks the server what the user can undo/redo on the open class and updates the buttons.
async function refreshDevHistory(classId, tabCtx) {
  try {
    const wsId = tabCtx?.devWorkspaceId || state.devWorkspaceId;
    const cId = classId || getSelectedClassId(window.workspace?.activeTabId);
    if (!wsId || !cId || state.env !== 'development') {
      state.devHistory = { canUndo: false, canRedo: false };
    } else {
      const h = await apiCall('GET', `/timetable/workspaces/${wsId}/history?classId=${encodeURIComponent(cId)}`);
      state.devHistory = { canUndo: Boolean(h.canUndo), canRedo: Boolean(h.canRedo) };
    }
  } catch (err) {
    state.devHistory = { canUndo: false, canRedo: false };
  }
  syncHistoryButtons();
}

// Kept so the many edit paths that call it still work: the history itself is now the action log,
// so all that is left to do here is to mark the tab as having changes.
function recordHistory(actionLabel = 'Edit Timetable') {
  if (window.workspace) {
    const activeTab = window.workspace.getActiveTab();
    if (activeTab) window.workspace.markDirty(activeTab.id, true);
  }
}

function markCurrentTabDirty() {
  state.dirty = true;
  setLiveSyncStatus('unsaved', 'Unsaved changes');
  const currentTabId = window.workspace?.activeTabId;
  if (currentTabId) {
    if (state.tabData) {
      if (!state.tabData[currentTabId]) state.tabData[currentTabId] = {};
      state.tabData[currentTabId].dirty = true;
      state.tabData[currentTabId].entries = state.entries;
    }
    if (window.workspace?.markDirty) {
      window.workspace.markDirty(currentTabId, true);
    }
  }
}

async function performHistoryStep(kind, e) {
  if (e && typeof e.preventDefault === 'function') e.preventDefault();
  if (e && typeof e.stopPropagation === 'function') e.stopPropagation();

  const now = Date.now();
  if (_isHistoryOpBusy || now - _lastHistoryOpTime < 180) return;
  _isHistoryOpBusy = true;
  _lastHistoryOpTime = now;

  try {
    if (isReadOnlyMode()) {
      return notify('Timetable is currently read-only.', 'warn');
    }
    const tabId = window.workspace?.activeTabId;
    const classId = getSelectedClassId(tabId);
    const tabCtx = (tabId && state.tabData && state.tabData[tabId]) || null;
    const wsId = tabCtx?.devWorkspaceId || state.devWorkspaceId;
    if (!classId || !wsId) {
      return notify(`Nothing to ${kind}.`, 'info');
    }

    const btn = (e && e.target && typeof e.target.closest === 'function' ? e.target.closest('button') : null)
      || document.getElementById(kind === 'undo' ? 'undo-btn' : 'redo-btn');
    const runStep = async () => {
      // Edits not yet saved are saved first, so the undo applies to the newest step.
      const inFlight = _tabPersistPromises.get(tabId || '_default');
      if (inFlight) await inFlight;
      if (state.dirty) {
        const saveRes = await persistState({ silentError: true });
        if (saveRes && saveRes.ok === false) throw new Error(saveRes.error || 'Could not save pending changes.');
      }

      const res = await apiCall('POST', `/timetable/workspaces/${wsId}/history/${kind}`, { classId });
      state.devHistory = { canUndo: Boolean(res.canUndo), canRedo: Boolean(res.canRedo) };
      await loadState(classId, tabId, true);
      render();
      syncHistoryButtons();
    };

    try {
      if (typeof withBtn === 'function') {
        await withBtn(btn, {
          busy: kind === 'undo' ? 'Undoing…' : 'Redoing…',
          done: kind === 'undo' ? 'Undone' : 'Redone'
        }, runStep);
      } else {
        await runStep();
      }
    } catch (err) {
      // "Nothing to undo/redo" is a normal answer, not an error.
      if (/nothing to/i.test(err && err.message ? err.message : '')) {
        notify(`Nothing to ${kind}.`, 'info');
      } else if (typeof dbToast === 'function') {
        dbToast('We couldn’t undo or redo that change just now. Check your connection and try again.', 'error');
      }
      await refreshDevHistory(classId, tabCtx);
    }
  } finally {
    setTimeout(() => { _isHistoryOpBusy = false; }, 40);
  }
}

function performUndo(e) { return performHistoryStep('undo', e); }
function performRedo(e) { return performHistoryStep('redo', e); }

const VALID_TABS = {
  grid: 'grid',
  dash: 'grid',
  production: 'grid',
  editor: 'grid',
  draft: 'grid',
  workload: 'workload',
  faculty: 'workload',
  rooms: 'rooms',
  overview: 'overview',
  exports: 'exports',
  approvals: 'approvals',
  presets: 'presets',
  history: 'history',
  attendance: 'attendance'
};

function isUserHod(u) {
  if (!u) return false;
  if (u.isHod === true || u.isHOD === true || u.role === 'hod') return true;
  if (Array.isArray(u.roles) && u.roles.includes('hod')) return true;
  if (Array.isArray(u.specials) && u.specials.some(s => s && (s.option === 'isHod' || s.option === 'isHOD') && s.value !== false)) return true;
  return false;
}

function isUserTTC(u) {
  if (!u) return false;
  if (u.isTimeTableCoordinator === true || u.role === 'ttc') return true;
  if (Array.isArray(u.roles) && (u.roles.includes('ttCoordinator') || u.roles.includes('ttc'))) return true;
  if (Array.isArray(u.specials) && u.specials.some(s => s && s.option === 'isTimeTableCoordinator' && s.value !== false)) return true;
  return false;
}

function isUserSudoAdmin(u) {
  if (!u) return false;
  if (u.accessRole === 'superAdmin' || u.isSuperAdmin === true) {
    return Boolean(u.isSudoAdmin === true || u.role === 'sudo');
  }
  if (typeof isSudoAdmin === 'function' && isSudoAdmin(u)) return true;
  if (u.isSudoAdmin === true || u.accessRole === 'sudoAdmin' || u.role === 'sudo') return true;
  if (u.role === 'admin' && u.adminFlag !== 'subadmin') return true;
  return false;
}

function isUserAdminOrPrincipalReadOnly(u) {
  const user = u || state.user || (typeof getUser === 'function' ? getUser() : null);
  if (!user) return false;
  if (isUserSudoAdmin(user)) return true;
  if (user.isAdmin === true || user.isSuperAdmin === true || user.isSubAdmin === true || user.isPrincipal === true) return true;
  if (['admin', 'sudo', 'principal'].includes(user.role)) return true;
  if (['sudoAdmin', 'superAdmin', 'subAdmin', 'admin', 'principal'].includes(user.accessRole)) return true;
  if (Array.isArray(user.specials) && user.specials.some(s => s && (s.option === 'isAdmin' || s.option === 'isPrincipal') && s.value !== false && s.value !== 'false')) return true;
  return false;
}

function canAccessDev(u) {
  const user = u || (typeof getUser === 'function' ? getUser() : null);
  if (!user || user.role === 'student' || user.kind === 'student') return false;

  // Admins and Principals only have read-only access to timetables (ROLE-2)
  if (isUserAdminOrPrincipalReadOnly(user)) {
    return false;
  }

  // Server capability hint wins once loaded (covers submitted HOD view & sharees)
  if (state.workspaceCapabilities && typeof state.workspaceCapabilities.canAccessDev === 'boolean') {
    return state.workspaceCapabilities.canAccessDev;
  }

  if (Array.isArray(state.activeShares) && state.activeShares.length > 0) {
    return true;
  }

  // Standing TT Coordinators always have Dev access
  if (isUserTTC(user)) {
    return true;
  }

  return false;
}

function canViewUnmarkedAlerts(u) {
  let storedUser = {};
  try { storedUser = JSON.parse(sessionStorage.getItem('eams_user') || sessionStorage.getItem('user') || '{}') || {}; } catch (_) {}
  const user = u || (typeof getUser === 'function' ? getUser() : null) || storedUser;
  if (!user) return false;

  // TT Coordinators are strictly restricted from Unmarked-Attendance Alerts (reserved for Controller views)
  if (isUserTTC(user) && !isUserHod(user) && !isUserSudoAdmin(user) && user.role !== 'controller') {
    return false;
  }

  // Only accessible to Controller portal / Executive roles (Controller, HoD, Sudo Admin)
  if (user.role === 'controller' || user.isController === true || isUserHod(user) || isUserSudoAdmin(user)) {
    return true;
  }

  return false;
}

function canAccessApprovals(u) {
  let storedUser = {};
  try { storedUser = JSON.parse(sessionStorage.getItem('eams_user') || sessionStorage.getItem('user') || '{}') || {}; } catch (_) {}
  const user = u || state.user || (typeof getUser === 'function' ? getUser() : null) || storedUser;
  if (!user) return false;
  // Conflict & Approvals is strictly reserved for Timetable Coordinators and HoDs. Admins do not have access.
  if (isUserHod(user) || isUserTTC(user)) {
    return true;
  }
  return false;
}

function isAnyTabDirty() {
  const wsDirty = window.workspace && window.workspace.tabs && Array.from(window.workspace.tabs.values()).some(t => t.isDirty || t.dirty);
  const stateDirty = Object.values(state.tabData || {}).some(td => td && td.dirty);
  return Boolean(state.dirty || wsDirty || stateDirty);
}

const DEV_ONLY_VIEWS = ['autogen'];
const NON_APPLICABLE_ENV_VIEWS = ['approvals', 'attendance', 'presets', 'subjects', 'autogen'];

function getEnvToggleDisabledReason(view) {
  if (view === 'autogen') {
    return 'Auto Gen is only available in Development mode — environment switching is disabled here';
  }
  if (NON_APPLICABLE_ENV_VIEWS.includes(view)) {
    return 'Environment switching is not applicable for this view';
  }
  return '';
}

function updateToggleApplicability() {
  const disabledReason = getEnvToggleDisabledReason(state.view);
  const wrapper = document.getElementById('envToggleWrapper');
  const canDev = canAccessDev();
  if (!wrapper) return;
  const devBtn = wrapper.querySelector('[data-mode="development"]');
  const modeBtns = wrapper.querySelectorAll('.mode');
  if (disabledReason) {
    wrapper.classList.add('disabled');
    wrapper.classList.remove('prod-only');
    wrapper.title = disabledReason;
    wrapper.setAttribute('aria-label', disabledReason);
    modeBtns.forEach(btn => btn.setAttribute('aria-disabled', 'true'));
    if (devBtn) {
      devBtn.classList.remove('disabled-mode');
      devBtn.removeAttribute('title');
    }
  } else if (!canDev) {
    wrapper.classList.add('prod-only');
    wrapper.classList.remove('disabled');
    wrapper.removeAttribute('aria-label');
    wrapper.title = 'Sudo Admins have Production access only. Development drafts are managed by HODs and TT Coordinators.';
    modeBtns.forEach(btn => btn.removeAttribute('aria-disabled'));
    if (devBtn) {
      devBtn.classList.add('disabled-mode');
      devBtn.setAttribute('title', 'Development draft workspace is reserved for HODs and TT Coordinators');
    }
  } else {
    wrapper.classList.remove('disabled', 'prod-only');
    wrapper.removeAttribute('aria-label');
    wrapper.title = 'Switch workspace between Live Production and Development Drafts';
    modeBtns.forEach(btn => btn.removeAttribute('aria-disabled'));
    if (devBtn) {
      devBtn.classList.remove('disabled-mode');
      devBtn.removeAttribute('title');
    }
  }
}

function updateWorkspaceMode(mode) {
  if (mode === 'development' && !canAccessDev()) {
    mode = 'production';
  }
  state.env = mode;
  if (window.workspace && window.workspace.tabs) {
    window.workspace.tabs.forEach(tab => {
      if (tab && tab.viewType === 'section') tab.mode = mode;
    });
  }
  document.querySelectorAll('[data-tt-mode]').forEach(el => el.setAttribute('data-tt-mode', mode));
  document.querySelectorAll('.mode-toggle').forEach(toggle => {
    toggle.querySelectorAll('.mode').forEach(b => {
      const isAct = b.dataset.mode === mode;
      b.classList.toggle('active', isAct);
      b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
    });
  });
  const chipText = document.querySelector('#mode-status-chip .mode-status-text');
  if (chipText) {
    chipText.textContent = mode === 'development' ? 'Draft — unpublished' : 'Live — published';
  }
  const isProd = mode === 'production';
  ['#add-entry-btn', '#autogen-btn', '#clear-draft-btn', '#reset-draft', '#publish-draft', '#undo-btn', '#redo-btn', '#empty-add'].forEach(sel => {
    const el = document.querySelector(sel);
    if (!el) return;
    if (isProd) {
      el.disabled = true;
      el.title = 'View-only in Production — switch to Development to edit drafts';
    } else if (sel !== '#undo-btn' && sel !== '#redo-btn') {
      el.disabled = state.draftTemplateStatus === 'pending_approval';
    }
  });
  updateToggleApplicability();
}

async function switchEnv(targetEnv) {
  if (getEnvToggleDisabledReason(state.view)) {
    return; // Early return: non-applicable runtime view (Fix 2)
  }

  const nextEnv = targetEnv || (state.env === 'production' ? 'development' : 'production');
  if (nextEnv === state.env) return;

  if (nextEnv === 'development' && !canAccessDev()) {
    return notify('Development environment access is restricted to HODs and Timetable Coordinators. Sudo Admins have Production access only.', 'warn');
  }

  if (state.env === 'development' && nextEnv === 'production' && isAnyTabDirty()) {
    const confFn = window.showConfirm || showConfirm;
    const ok = typeof confFn === 'function'
      ? await confFn(
          'You have unsaved changes in your draft workspace. Switch to Live Production? Unsaved changes will remain preserved in Development drafts.',
          'Unsaved Draft Changes',
          null,
          null,
          { type: 'warn', confirmText: 'Switch to Live' }
        )
      : true;
    if (!ok) return;
  }

  updateWorkspaceMode(nextEnv);

  // If in history view, reload version history directly for the selected environment
  if (state.view === 'history') {
    state.historyTrack = nextEnv;
    setLiveSyncStatus('loading', 'Loading..');
    await loadVersions();
    render();
    updateLiveSyncFromCurrentState();
    return;
  }

  // If in analytical slot-source views (workload, faculty, rooms, overview, hall-roster)
  const isSlotSource = (state.view === 'faculty' || state.view === 'overview' || state.view === 'workload' || state.view === 'rooms' || state.view === 'hall-roster');
  if (isSlotSource) {
    setLiveSyncStatus('loading', 'Loading..');
    await loadSlotSource(true);
    render();
    updateLiveSyncFromCurrentState();
    return;
  }

  // If in dashboard cockpit view
  if (state.view === 'dashboard') {
    const now = Date.now();
    const cached = _cockpitCache && _cockpitCache[nextEnv];
    const isWarm = cached && (now - (_cockpitCache.timestamp[nextEnv] || 0) < 60000);
    if (isWarm) {
      state.dashboardData = cached;
      const fullPage = document.getElementById('tt-full-page-container');
      if (fullPage) {
        fullPage.innerHTML = timetableCockpitView();
        bindDashboardCockpit();
      }
      updateLiveSyncFromCurrentState();
      prefetchCockpit(nextEnv === 'production' ? 'development' : 'production');
      return;
    }
    setLiveSyncStatus('loading', 'Loading..');
    await loadDashboardCockpit(true);
    const fullPage = document.getElementById('tt-full-page-container');
    if (fullPage) {
      fullPage.innerHTML = timetableCockpitView();
      bindDashboardCockpit();
    }
    updateLiveSyncFromCurrentState();
    return;
  }

  // If in export center
  if (state.view === 'exports') {
    const cachedSlot = _slotSourceCache && _slotSourceCache[nextEnv];
    const isWarm = cachedSlot && !cachedSlot.wsKey && (Date.now() - cachedSlot.timestamp < 300000) && cachedSlot.data && cachedSlot.data.length;
    if (!isWarm) {
      loadSlotSource(true).then(() => {
        if (state.view === 'exports') render();
      });
    }
    render();
    updateLiveSyncFromCurrentState();
    return;
  }

  // Reload current active tab / view
  const isClassMatrix = (state.view === 'grid' || state.view === 'production' || state.view === 'editor');
  if (isClassMatrix && window.workspace) {
    const activeTab = window.workspace.getActiveTab();
    if (activeTab) {
      if (activeTab.id === 'main-matrix' || activeTab.viewType === 'matrix-launcher') {
        activeTab.mode = nextEnv;
        window.workspace.setTabMode(activeTab.id, nextEnv);
        window.workspace.refreshTab(activeTab.id);
        updateLiveSyncFromCurrentState();
        return;
      }

      if (activeTab.viewType === 'section') {
        const tabId = activeTab.id;
        const td = state.tabData ? state.tabData[tabId] : null;
        const classId = activeTab.viewParams?.classId || td?.classId || getSelectedClassId();

        activeTab.mode = nextEnv;
        window.workspace.setTabMode(tabId, nextEnv);

        // Fast In-Memory Check: Has the target environment data already been loaded?
        const isTargetDataLoaded = nextEnv === 'production'
          ? (td && td.prodLoaded && Array.isArray(td.production))
          : (td && td.devLoaded && Array.isArray(td.entries));

        if (!isTargetDataLoaded) {
          setLiveSyncStatus('loading', 'Loading..');
          if (nextEnv === 'development') {
            try {
              const devSection = await apiCall('GET', `/timetable/section/${classId}?env=development${linkWorkspaceParam(tabId)}`);
              const devEntries = flattenSlots(devSection.slots || {});
              if (!state.tabData[tabId]) {
                state.tabData[tabId] = { classId, env: nextEnv };
              }
              const tabEntry = state.tabData[tabId];
              tabEntry.entries = devEntries;
              tabEntry.draftTemplateId = devSection._templateId || null;
              tabEntry.draftTemplateStatus = devSection._templateStatus || null;
              tabEntry.devSource = devSection._source || 'development';
              applyDevDraftMeta(tabEntry, devSection);
              tabEntry.devLoaded = true;
              if (tabEntry.prodLoaded === undefined && tabEntry.production) {
                tabEntry.prodLoaded = true;
              }
            } catch (err) {
              if (typeof dbToast === 'function') dbToast('Loading the timetable didn’t work. Wait a few seconds and try again.', 'error');
            }
          } else {
            try {
              const section = await apiCall('GET', '/timetable/section/' + classId);
              const prodEntries = flattenSlots(section.slots || {});
              if (!state.tabData[tabId]) {
                state.tabData[tabId] = { classId, env: nextEnv };
              }
              const tabEntry = state.tabData[tabId];
              tabEntry.production = prodEntries;
              tabEntry.prodLoaded = true;
            } catch (err) {
              if (typeof dbToast === 'function') dbToast('Loading the timetable didn’t work. Wait a few seconds and try again.', 'error');
            }
          }
        }

        const activeTd = state.tabData ? state.tabData[tabId] : null;
        if (activeTd) {
          state.entries = activeTd.entries || [];
          state.production = activeTd.production || [];
          state.draftTemplateId = activeTd.draftTemplateId || null;
          state.devWorkspaceId = activeTd.devWorkspaceId || null;
          state.devRevision = activeTd.devRevision;
          state.devHasDraft = Boolean(activeTd.devHasDraft);
          state.devBaseGrid = activeTd.devBaseGrid || null;
          state.devSlotRevs = activeTd.devSlotRevs || {};
          state.draftTemplateStatus = activeTd.draftTemplateStatus || null;
          state.devSource = activeTd.devSource || (nextEnv === 'production' ? 'production' : 'development');
          state.dirty = activeTd.dirty || false;
        }

        activeTab.renderedEnv = nextEnv;
        window.workspace.refreshTab(tabId);
    updateLiveSyncFromCurrentState();
        return;
      }

      window.workspace.refreshTab(activeTab.id);
  updateLiveSyncFromCurrentState();
      return;
    }
  }

  // Classic non-workspace view handling
  if (state.env === 'production' && state.view === 'editor') {
    switchTab('production');
  } else if (state.env === 'development' && state.view === 'production') {
    switchTab('editor');
  } else {
    setLiveSyncStatus('loading', 'Loading..');
    await loadState();
    render();
updateLiveSyncFromCurrentState();
  }
}

// ── The address follows the open class (plan task 1.7, rulebook SHR-9) ──
// Opening a class puts ?tab=grid&env=dev&ws=<workspace name>&class=<class name> in the address
// (readable names, never database ids; see shared/ttAddress.shared.js), so a copied link opens the
// same class. Opening a class is a step the Back button can return to; closing it goes back.
// Access is still decided by the server.
let _addressClass = null;        // the class (as its address name) currently shown in the address
let _addressRestoring = false;   // true while the address is being applied, so it does not push again

function activeClassAddress() {
  const tab = window.workspace && window.workspace.getActiveTab ? window.workspace.getActiveTab() : null;
  if (!tab || tab.viewType !== 'section') return null;
  const className = (tab.viewParams && (tab.viewParams.sectionName || tab.viewParams.classId)) || tab.title || '';
  if (!window.TTAddress || !window.TTAddress.slugify(className)) return null;
  const tabCtx = state.tabData && state.tabData[tab.id];
  return {
    className,
    env: state.env,
    // Main drafts need no workspace in the address; a workspace draft names its workspace.
    wsName: state.env === 'production' || !(tab.viewParams && tab.viewParams.workspaceId) ? null : ((tabCtx && tabCtx.devWorkspaceName) || tab.viewParams.workspaceName || null)
  };
}

// URL plan 7h: this page still builds its old query (?tab=grid&env=dev&ws=<name>&class=<name>); these read the
// address in that form whichever form it is in, and write it as the new address
// (/timetable/grid/<workspace>/<class>?env=dev). Names, never ids, as before (ttAddress.shared.js).
function ttSearch() {
  return window.MusterRoute ? '?' + window.MusterRoute.legacyParams().toString() : window.location.search;
}
function ttUrlFor(search) {
  const q = search ? '?' + String(search).replace(/^\?/, '') : '';
  const to = window.MusterRoute && window.MusterRoute.fromLegacy('/timetable', q, '');
  return to || (window.location.pathname + q);
}

function syncAddress(viewName) {
  if (!window.history || !window.history.pushState || !window.TTAddress) return;
  const view = viewName || state.view || 'grid';
  const cls = (view === 'grid' || view === 'production' || view === 'editor') ? activeClassAddress() : null;
  const url = { search: ttSearch() };
  const search = window.TTAddress.buildSearch(url.search, {
    tab: view,
    ...(cls ? { env: cls.env, wsName: cls.wsName, className: cls.className, departments: _masterData && _masterData.departments } : {})
  });
  const classSlug = cls ? window.TTAddress.slugify(cls.className) : null;
  if (window.TTAddress.sameSearch(url.search, search)) {
    _addressClass = classSlug;
    return;
  }
  // Opening a class, or moving to another one, is a place to come back to; anything else only
  // updates the address.
  const opening = Boolean(cls) && classSlug !== _addressClass && !_addressRestoring;
  window.history[opening ? 'pushState' : 'replaceState']({ ttClass: classSlug }, '', ttUrlFor(search));
  _addressClass = classSlug;
}

function addressRefusal(detail) {
  notify(detail || 'You do not have access to this class, or it does not exist.', 'warn');
  if (window.history && window.TTAddress) {
    window.history.replaceState({}, '', ttUrlFor(window.TTAddress.buildSearch(ttSearch(), { tab: 'grid' })));
  }
  _addressClass = null;
}

// Opens the class a (copied) address names. The server decides access: a refusal is shown as a
// message and the class is not opened.
async function openClassFromAddress(want) {
  // The address holds names: find the class the user can see whose name reads the same.
  const cls = ((typeof _masterData !== 'undefined' && _masterData.classes) || []).find(c => window.TTAddress.slugify(c.name) === want.classSlug);
  if (!cls) { addressRefusal(); return false; }
  const env = want.env || state.env || 'development';
  if (env === 'development' && !canAccessDev()) {
    addressRefusal('Development drafts are only open to the department coordinator and HoD.');
    return false;
  }
  // The workspace named in the address, among the ones this user can see
  let wsDoc = null;
  if (env === 'development' && want.ws) {
    try {
      const [own, shared] = await Promise.all([
        apiCall('GET', '/timetable/workspaces?scope=dept').catch(() => null),
        apiCall('GET', '/timetable/workspaces?scope=shared').catch(() => null)
      ]);
      const depts = (typeof _masterData !== 'undefined' && _masterData.departments) || [];
      wsDoc = [...((own && own.workspaces) || []), ...((shared && shared.workspaces) || [])].find(w =>
        window.TTAddress.workspaceSlug(w.name, depts) === want.ws ||
        window.TTAddress.slugify(w.name) === want.ws ||
        w.slug === want.ws
      ) || null;
    } catch (_) { wsDoc = null; }
    if (!wsDoc) { addressRefusal('You do not have access to that workspace, or it does not exist.'); return false; }
  }
  try {
    if (env === 'development') {
      await apiCall('GET', `/timetable/section/${cls._id}?env=development${wsDoc ? '&workspaceId=' + encodeURIComponent(wsDoc._id) : ''}`, undefined, { timeout: 12000, retries: 1 });
    } else {
      await apiCall('GET', '/timetable/section/' + cls._id, undefined, { timeout: 12000, retries: 1 });
    }
  } catch (err) {
    addressRefusal(/access|denied|forbidden|not found/i.test(err.message || '') ? 'You do not have access to this class in that workspace.' : err.message);
    return false;
  }
  if (env !== state.env) await switchEnv(env);
  switchTab('grid');
  openOrActivateClassTab(cls.name, wsDoc ? { workspaceId: String(wsDoc._id), workspaceName: wsDoc.name } : {});
  return true;
}

// Back and Forward: apply whatever address the browser went to.
async function applyAddress() {
  if (!window.TTAddress) return;
  const want = window.TTAddress.parseSearch(ttSearch());
  _addressRestoring = true;
  try {
    if (want.classSlug) {
      await openClassFromAddress(want);
    } else if (window.workspace && window.workspace.tabs && window.workspace.tabs.has('main-matrix')) {
      window.workspace.activateTab('main-matrix');
      if (want.tab === 'hub') {
        switchTab('hub', { sync: true });
      } else {
        switchTab(want.tab && want.tab !== 'grid' ? want.tab : 'grid');
      }
    }
  } finally {
    _addressRestoring = false;
  }
}
window.addEventListener('popstate', () => { applyAddress(); });

function switchTab(viewName) {
  let opts = arguments.length > 1 ? arguments[1] : null;
  if (viewName === 'hub') {
    if (canAccessDev() && state.env !== 'development') {
      updateWorkspaceMode('development');
    }
    viewName = 'grid';
    opts = { ...(opts || {}), activateMainMatrix: true };
  }
  if (state.view === 'autogen' && viewName !== 'autogen' && window.TTAutogen && typeof window.TTAutogen.unmount === 'function') {
    window.TTAutogen.unmount();
  }
  if (state.view === 'notifications' && viewName !== 'notifications' && window.MusterNotifications && typeof window.MusterNotifications.unmount === 'function') {
    window.MusterNotifications.unmount();
  }
  if (viewName !== 'autogen' && window.TTAutogen && typeof window.TTAutogen.syncRunIdToUrl === 'function') {
    window.TTAutogen.syncRunIdToUrl('');
  }
  if (viewName === 'approvals' && !canAccessApprovals()) {
    notify('Access denied: Conflict & Approvals is restricted to Timetable Coordinators and Department HoDs only.', 'warn');
    return switchTab('grid', opts);
  }
  if (viewName === 'faculty') {
    viewName = 'workload';
    state.workloadTab = 'schedule';
  }
  const isClassMatrix = (viewName === 'grid' || viewName === 'production' || viewName === 'editor');
  state.view = isClassMatrix ? 'grid' : viewName;
  syncAddress(viewName);

  // Update sidebar selection & title synchronously first so sidebar.shared.js moves the pill
  // and starts the icon/hover transition immediately before any heavy DOM swaps happen.
  document.querySelectorAll('.sb-item[data-view]').forEach(x => {
    const wantAct = isClassMatrix ? (x.dataset.view === viewName || x.dataset.view === 'grid') : x.dataset.view === viewName;
    if (x.classList.contains('act') !== wantAct) {
      x.classList.toggle('act', wantAct);
    }
  });

  const viewTitles = {
    dashboard: 'Operations Dashboard & Command Center',
    grid: 'Timetable Matrix',
    production: 'Production Timetable',
    editor: 'Draft Editor',
    workload: 'Faculty Workload & Schedule',
    faculty: 'Faculty Workload & Schedule',
    rooms: 'Room Allocations',
    overview: 'Department Overview',
    exports: 'Export Center',
    approvals: 'Conflict & Approvals',
    presets: 'Layout Presets',
    history: 'Version History',
    attendance: 'Attendance Insights',
    subjects: 'Department Subjects Curriculum',
    'hall-roster': 'Combined Hall Roster',
    autogen: 'Auto-Generation Engine',
    notifications: 'Notifications'
  };
  const crumb = document.getElementById('crumb-current');
  if (crumb && viewTitles[viewName]) {
    crumb.textContent = viewTitles[viewName];
  }
  updateDocumentTitle();

  if (switchTab._raf && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(switchTab._raf);
    switchTab._raf = 0;
  }
  if (switchTab._timer) {
    clearTimeout(switchTab._timer);
    switchTab._timer = 0;
  }
  const switchSeq = (switchTab._seq = (switchTab._seq || 0) + 1);

  const runTabSwitch = () => {
    if (switchSeq !== switchTab._seq) return;
    const tabstripBar = document.getElementById('tt-tabstrip-bar');
    const viewportContainer = document.getElementById('viewport-container');
    let fullPage = document.getElementById('tt-full-page-container');

    if (isClassMatrix) {
      // ── Timetable Matrix Mode: Restore Tabstrip & Viewport Container with all opened tabs intact ──
      if (tabstripBar) tabstripBar.style.display = '';
      if (viewportContainer) viewportContainer.style.display = '';
      if (fullPage) {
        fullPage.style.display = 'none';
        fullPage.innerHTML = '';
      }

      state.view = 'grid';
      const targetMode = viewName === 'production' ? 'production' : (state.env || 'development');
      updateWorkspaceMode(targetMode);

      if (window.workspace) {
        ensureMainMatrixTab();

        if (opts && (opts.activateMainMatrix || opts.openHub)) {
          const wasActive = window.workspace.activeTabId === 'main-matrix';
          window.workspace.activateTab('main-matrix');
          const mainTab = window.workspace.getTab('main-matrix');
          if (wasActive || window.TTHubOpen || (mainTab && (!mainTab.paneEl || !mainTab.paneEl.children.length || mainTab.renderedEnv !== state.env))) {
            window.workspace.refreshTab('main-matrix');
          }
          return;
        }

        const activeTab = window.workspace.getActiveTab();
        if (activeTab) {
          if (activeTab.id === 'main-matrix' || activeTab.viewType === 'matrix-launcher') {
            window.workspace.activateTab('main-matrix');
            if (!activeTab.paneEl || !activeTab.paneEl.children.length) {
              window.workspace.refreshTab('main-matrix');
            }
            return;
          }
          if (activeTab.viewType === 'section' || String(activeTab.id).startsWith('section:')) {
            activeTab.mode = targetMode;
            window.workspace.setTabMode(activeTab.id, targetMode);
            window.workspace.activateTab(activeTab.id);
            return;
          }
        }

        const existingSec = Array.from(window.workspace.tabs.values()).find(t => t.viewType === 'section' || String(t.id).startsWith('section:'));
        if (existingSec) {
          existingSec.mode = targetMode;
          window.workspace.setTabMode(existingSec.id, targetMode);
          window.workspace.activateTab(existingSec.id);
          return;
        }

        window.workspace.activateTab('main-matrix');
        const mainTab = window.workspace.getTab('main-matrix');
        if (mainTab && (!mainTab.paneEl || !mainTab.paneEl.children.length)) {
          window.workspace.refreshTab('main-matrix');
        }
        return;
      }

      render();
      return;
    }

    // ── All other sidebar menus: Open Full Page Menu (Hide Tabstrip & Viewport Container) ──
    if (tabstripBar) tabstripBar.style.display = 'none';
    if (viewportContainer) viewportContainer.style.display = 'none';

    if (!fullPage) {
      const pageContent = document.getElementById('page-content');
      if (pageContent) {
        fullPage = document.createElement('div');
        fullPage.id = 'tt-full-page-container';
        fullPage.className = 'tt-full-page-container';
        pageContent.appendChild(fullPage);
      }
    }
    if (fullPage) {
      fullPage.style.display = 'block';
    }

    state.view = viewName;
    if (DEV_ONLY_VIEWS.includes(viewName) && canAccessDev() && state.env !== 'development') {
      updateWorkspaceMode('development');
    } else {
      updateToggleApplicability();
    }

    if (crumb) {
      crumb.textContent = viewTitles[viewName] || viewName;
    }

    // Hydrate warm cockpit cache before rendering so dashboard switches in one pass
    const currentEnv = state.env || 'development';
    const cachedCockpit = (viewName === 'dashboard' && typeof _cockpitCache !== 'undefined' && _cockpitCache)
      ? _cockpitCache[currentEnv]
      : null;
    const hasWarmCockpit = Boolean(
      viewName === 'dashboard' &&
      cachedCockpit &&
      (Date.now() - ((_cockpitCache.timestamp && _cockpitCache.timestamp[currentEnv]) || 0) < 60000)
    );
    if (hasWarmCockpit) {
      state.dashboardData = cachedCockpit;
      state.loadingDashboard = false;
    }

    // ── Render view cleanly after sidebar frame commits ──
    if (fullPage) {
      fullPage.innerHTML = viewHtml();
    }
    bindView();
    updateDocumentTitle();

    // ── Instant Client-Side Views (zero network requests, instantaneous 0ms switch) ──
    if (viewName === 'notifications') {
      window.scrollTo({ top: 0, behavior: 'instant' });
      if (fullPage) {
        fullPage.innerHTML = '<div class="pg active" id="pg-notifications" style="display:block;"></div>';
        const mountEl = document.getElementById('pg-notifications');
        if (mountEl && window.MusterNotifications && typeof window.MusterNotifications.mount === 'function') {
          window.MusterNotifications.mount({ el: mountEl, portal: 'timetable' });
        }
      }
      state.loading = false;
      updateLiveSyncFromCurrentState();
      return;
    }

    if (viewName === 'presets' || viewName === 'autogen') {
      state.loading = false;
      setLiveSyncStatus('saved', viewName === 'autogen' ? 'Auto-Gen Ready' : 'Saved');
      return;
    }

    if (hasWarmCockpit) {
      state.loading = false;
      setLiveSyncStatus('saved', 'Saved');
      if (typeof prefetchCockpit === 'function') {
        prefetchCockpit(currentEnv === 'production' ? 'development' : 'production');
      }
      return;
    }

    // ── Check memory cache for analytical views ──
    const isSlotSourceView = (viewName === 'faculty' || viewName === 'overview' || viewName === 'workload' || viewName === 'rooms' || viewName === 'hall-roster');
    const cachedSlot = (typeof _slotSourceCache !== 'undefined' && _slotSourceCache) ? _slotSourceCache[state.env] : null;
    const hasCachedSlotSource = cachedSlot && !cachedSlot.wsKey && (Date.now() - cachedSlot.timestamp < 300000) && cachedSlot.data && cachedSlot.data.length;

    if (isSlotSourceView && hasCachedSlotSource) {
      state.loading = false;
      setLiveSyncStatus('saved', 'Saved');
      prefetchSlotSource(state.env === 'production' ? 'development' : 'production');
      return;
    }

    // ── Loading state with live text indicator (Loading..) ──
    state.loading = true;
    setLiveSyncStatus('loading', 'Loading..');

    const asyncLoader = async () => {
      try {
        if (viewName === 'dashboard') {
          await loadDashboardCockpit();
        } else if (viewName === 'history') {
          await loadVersions();
        } else if (viewName === 'attendance') {
          await loadAttendanceInsights();
        } else if (viewName === 'approvals') {
          await loadCommitApprovals();
        } else if (viewName === 'subjects') {
          await loadSubjectsData();
        } else if (isSlotSourceView || viewName === 'exports') {
          await loadSlotSource();
        } else {
          await loadState();
        }

        // Re-render once data arrives if user has not navigated away
        if (switchSeq === switchTab._seq && state.view === viewName && fullPage) {
          fullPage.innerHTML = viewHtml();
          const crumbEl = document.getElementById('crumb-current');
          if (crumbEl) {
            crumbEl.textContent = viewTitles[viewName] || viewName;
          }
          bindView();
        }
      } catch (err) {
        console.error('[switchTab asyncLoader error]:', err);
      } finally {
        if (switchSeq === switchTab._seq && state.view === viewName) {
          state.loading = false;
          updateLiveSyncFromCurrentState();
          updateDocumentTitle();
        }
      }
    };

    asyncLoader();
  };

  // Defer heavy DOM teardown/build until after the sidebar pill & icon hover frame paints
  const canDefer = !(opts && opts.sync) && !state._restoringInitialTab &&
    typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function';
  if (canDefer) {
    switchTab._raf = window.requestAnimationFrame(() => {
      switchTab._raf = 0;
      switchTab._timer = setTimeout(() => {
        switchTab._timer = 0;
        runTabSwitch();
      }, 0);
    });
    return;
  }

  runTabSwitch();
}
window.switchTab = switchTab;
window.state = state;
window.getTimetableMasterData = () => _masterData;
window.getTimetablePublicSettings = () => _publicSettings;
function isBlendFeatureEnabled() {
  if (typeof _publicSettings === 'object' && _publicSettings && _publicSettings.models && typeof _publicSettings.models.modelBlendSubjects === 'boolean') {
    return _publicSettings.models.modelBlendSubjects;
  }
  return true;
}
window.isBlendFeatureEnabled = isBlendFeatureEnabled;


// ── Page Loader & Live Sync Controller ──
function setLiveSyncStatus(status, customText) {
  const badge = document.getElementById('tt-live-sync-status');
  if (!badge) return;
  const textEls = badge.querySelectorAll('.tt-sync-text');
  const byId = document.getElementById('tt-sync-text');

  badge.className = `tt-sync-badge status-${status}`;
  let label = customText;
  if (!label) {
    if (status === 'saved') label = 'Saved';
    else if (status === 'saving') label = 'Saving..';
    else if (status === 'loading') label = 'Loading..';
    else if (status === 'draft' || status === 'new-draft') label = 'New Draft';
    else if (status === 'error') label = 'Error';
    else if (status === 'unsaved') label = 'Unsaved changes';
    else if (status === 'offline') label = 'Offline';
    else if (status === 'reconnecting') label = 'Reconnecting..';
    else label = status;
  }
  textEls.forEach(el => el.textContent = label);
  if (byId) byId.textContent = label;

  if (status === 'saved') badge.title = 'All changes saved to database';
  else if (status === 'saving') badge.title = 'Saving changes to database…';
  else if (status === 'loading') badge.title = 'Fetching timetable workspace data…';
  else if (status === 'unsaved') badge.title = 'Unsaved changes in workspace (Ctrl+S to save, or hover to Force Save)';
  else if (status === 'draft' || status === 'new-draft') badge.title = 'New draft workspace initialized';
  else if (status === 'error') badge.title = 'Database sync error occurred (hover to Force Save)';
  else if (status === 'offline') badge.title = 'Offline — Trying to reconnect. Hover to Force Save.';
  else if (status === 'reconnecting') badge.title = 'Attempting reconnection. Hover to Force Save.';
}

function updateLiveSyncFromCurrentState() {
  if (window.TimetableNet && !window.TimetableNet.isOnline()) {
    const rec = window.TimetableNet.getReconnectState ? window.TimetableNet.getReconnectState() : null;
    const retryMsg = rec && rec.nextRetryIn > 0
      ? `Offline — Reconnecting in ${rec.nextRetryIn}s`
      : (rec && rec.reconnecting ? 'Offline — Reconnecting now…' : 'Offline');
    setLiveSyncStatus(rec && rec.reconnecting ? 'reconnecting' : 'offline', retryMsg);
    return;
  }
  if (state.view === 'autogen') return;
  if (state.loading) {
    setLiveSyncStatus('loading', 'Loading..');
    return;
  }
  if (state.saving) {
    setLiveSyncStatus('saving', 'Saving..');
    return;
  }
  const isGridView = state.view === 'grid' || state.view === 'editor' || !state.view;
  if (isGridView && state.env === 'development') {
    if (state.dirty) {
      setLiveSyncStatus('unsaved', 'Unsaved changes');
      return;
    }
    const isNewDraft = !state.devHasDraft;
    if (isNewDraft) {
      setLiveSyncStatus('draft', 'New Draft');
      return;
    }
    setLiveSyncStatus('saved', 'Saved');
    return;
  }
  setLiveSyncStatus('saved', 'Saved');
}

let _bootEtaInterval = null;
let _bootStartMs = 0;

function formatEta(ms) {
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec >= 60) return Math.floor(sec / 60) + 'm ' + (sec % 60) + 's';
  return sec + 's';
}

function stopBootLoaderEta() {
  if (_bootEtaInterval) {
    clearInterval(_bootEtaInterval);
    _bootEtaInterval = null;
  }
}

function startBootLoaderEta(label) {
  stopBootLoaderEta();
  _bootStartMs = Date.now();
  const renderEta = () => {
    const etaEl = document.getElementById('loader-eta');
    if (!etaEl) return;
    const elapsedSec = Math.floor((Date.now() - _bootStartMs) / 1000);
    etaEl.innerHTML = elapsedSec > 0
      ? `ETA: <span class="eta-time">${elapsedSec}s</span> — ${esc(label)}`
      : esc(label);
  };
  renderEta();
  _bootEtaInterval = setInterval(renderEta, 1000);
}

function setLoaderMsg(idx, text, subText) {
  const loaderMsgEl = document.getElementById('loader-msg');
  const etaEl = document.getElementById('loader-eta');
  const applyDots = () => {
    for (let s = 0; s < 5; s++) {
      const dot = document.getElementById('lstep-' + s);
      if (!dot) continue;
      dot.className = 'loader-step' + (s < idx ? ' done' : s === idx ? ' active' : '');
    }
  };
  if (loaderMsgEl) {
    loaderMsgEl.classList.add('msg-fade');
    setTimeout(() => {
      loaderMsgEl.textContent = text;
      loaderMsgEl.classList.remove('msg-fade');
      applyDots();
    }, 130);
  } else {
    applyDots();
  }
  if (etaEl && subText !== undefined) {
    etaEl.innerHTML = subText;
  }
}

// ── Auth & Initialization ──
async function initApp() {
  setLoaderMsg(0, 'Initializing Timetable Workspace…');
  startBootLoaderEta('loading workspace config');
  setLiveSyncStatus('loading', 'Loading..');

  const user = typeof getUser === 'function' ? getUser() : null;

  // Authorization check: Admin, TT Coordinator, HOD, or teacher with timetablePage / all right
  const canAccess = user && (
    user.isSudoAdmin === true ||
    user.isSuperAdmin === true ||
    user.isSubAdmin === true ||
    user.isAdmin === true ||
    (typeof isSudoAdmin === 'function' && isSudoAdmin(user)) ||
    (typeof isAdminUser === 'function' && isAdminUser(user)) ||
    ['sudoAdmin', 'superAdmin', 'subAdmin', 'admin'].includes(user.accessRole) ||
    user.role === 'admin' ||
    user.role === 'sudo' ||
    user.isTimeTableCoordinator === true ||
    user.isHod === true ||
    user.isPrincipal === true ||
    (user.pages && Boolean(user.pages.timetable)) ||
    (user.access && (user.access.level === 'full' || user.access.level === 'sudo' || (Array.isArray(user.access.pages) && user.access.pages.includes('timetable')) || (user.access.pages && user.access.pages.timetable))) ||
    (Array.isArray(user.pageRights) && user.pageRights.some(p => p && p.enabled !== false && (p.page === '*' || p.page === 'timetable'))) ||
    (Array.isArray(user.specials) && user.specials.some(s => s && (s.option === 'isAdmin' || s.option === 'isHod' || s.option === 'isTimeTableCoordinator'))) ||
    isUserHod(user) ||
    isUserTTC(user)
  );

  const urlParams = new URLSearchParams(ttSearch());
  const shareCodeParam = urlParams.get('shareCode') || urlParams.get('code');
  if (shareCodeParam && user && user.role !== 'student') {
    try {
      const claimRes = await apiCall('GET', `/timetable/workspaces/by-code/${encodeURIComponent(shareCodeParam.trim())}`, undefined, { timeout: 10000, retries: 0 });
      if (claimRes && claimRes.workspace?._id) {
        state.pendingSharedWorkspaceId = String(claimRes.workspace._id);
      }
      if (claimRes && claimRes.status === 'pending') {
        notify(claimRes.message || 'Editor access request submitted for coordinator approval.', 'info');
      }
    } catch (claimErr) {
      notify(claimErr.message || 'Invalid or expired share code.', 'warn');
    }
  }

  // Only block boot on /shares/shared-with-me if user lacks standing access (SHR-2 collaborators)
  state.activeShares = [];
  const hasStandingAccess = Boolean(canAccess);
  if (!hasStandingAccess && user && user.role !== 'student') {
    try {
      const sRes = await apiCall('GET', '/timetable/shares/shared-with-me', undefined, { timeout: 10000, retries: 0 });
      if (sRes && Array.isArray(sRes.shares)) {
        state.activeShares = sRes.shares;
      }
    } catch (_) {}
  }

  const hasShareAccess = Array.isArray(state.activeShares) && state.activeShares.length > 0;
  if (!user || user.role === 'student' || user.kind === 'student' || (!hasStandingAccess && !hasShareAccess)) {
    stopBootLoaderEta();
    showAccessDeniedGate();
    return;
  }

  // Scope sidebar for temporary sharees & non-coordinators (Rules SHR-2, ROLE-3)
  if (!hasStandingAccess && hasShareAccess) {
    const allowedViews = new Set(['grid', 'dashboard']);
    document.querySelectorAll('.sb-item[data-view]').forEach(btn => {
      if (!allowedViews.has(btn.dataset.view)) {
        btn.style.display = 'none';
      }
    });
  } else {
    const agBtn = document.getElementById('sb-nav-autogen');
    if (agBtn && !canRunAutoGenUi(user)) agBtn.style.display = 'none';
  }

  // Read ?tab= and ?env= parameter if present (default to dashboard)
  // What the address asked for, read before start-up can rewrite it (task 1.7)
  const requestedAddress = window.TTAddress ? window.TTAddress.parseSearch(ttSearch()) : null;
  const rawTab = (urlParams.get('tab') || urlParams.get('view') || '').toLowerCase().trim();
  const requestedHub = rawTab === 'hub';
  let initialTab = requestedHub ? 'grid' : (rawTab || 'dashboard');
  if (initialTab === 'approvals' && !canAccessApprovals(user)) {
    initialTab = 'dashboard';
  }
  state._bootOpenHub = requestedHub;

  // Preserve ?tab= in URL, clean up obsolete params like page/view, ensure ?tab=dashboard is set
  if (window.history && window.history.replaceState) {
    const params = new URLSearchParams(ttSearch());
    ['page', 'view'].forEach(p => params.delete(p));
    params.set('tab', initialTab);
    if (initialTab !== 'autogen') {
      params.delete('runId');
    }
    window.history.replaceState({}, '', ttUrlFor(params.toString()));
  }

  // Default view is dashboard unless a specific tab was requested
  state.view = initialTab;

  // Read ?env= parameter if present
  const envParam = (urlParams.get('env') || '').toLowerCase();
  if (envParam === 'development' || envParam === 'production') {
    if (envParam === 'development' && canAccessDev()) {
      state.env = 'development';
    } else {
      state.env = 'production';
    }
  } else {
    if (canAccessDev()) {
      state.env = 'development';
    } else {
      state.env = 'production';
    }
  }
  if ((requestedHub || DEV_ONLY_VIEWS.includes(initialTab)) && canAccessDev()) {
    state.env = 'development';
  }
  updateWorkspaceMode(state.env);

  // Populate user profile info in topbar and sidebar
  const initials = ((user.firstName || user.name || user.fullName || user.username || '?')[0] + ((user.lastName || '')[0] || '')).toUpperCase() || '?';
  const displayName = user.fullName || user.name || user.username || 'User';
  const isSudo = typeof isSudoAdmin === 'function' ? isSudoAdmin(user) : (['admin', 'sudo'].includes(user.role) && user.adminFlag !== 'subadmin');
  const isAdmin = typeof isAdminUser === 'function' ? isAdminUser(user) : (['admin', 'sudo'].includes(user.role) || Boolean(user.isAdmin));
  const roleLabel = user.isTimeTableCoordinator
    ? `TT Coordinator · ${user.TTdeptName || user.department || ''}`.trim()
    : (isSudo ? 'Sudo Administrator' : (isAdmin ? 'Administrator' : 'Faculty Member'));

  const el = id => document.getElementById(id);
  if (el('user-name')) el('user-name').textContent = displayName;
  if (el('user-role')) el('user-role').textContent = isSudo ? 'Sudo Admin' : (isAdmin ? 'Admin' : (user.isTimeTableCoordinator ? 'TT Coordinator' : 'Teacher'));
  if (el('user-avatar')) el('user-avatar').textContent = initials;
  if (el('topbar-avatar')) el('topbar-avatar').textContent = initials;
  if (el('topbar-name')) el('topbar-name').textContent = displayName;
  if (el('topbar-role')) el('topbar-role').textContent = isSudo ? 'Sudo Admin' : (isAdmin ? 'Admin' : (user.isTimeTableCoordinator ? 'Coordinator' : 'Faculty'));

  let loaderDismissed = false;
  const dismissBootLoader = () => {
    if (loaderDismissed) return;
    loaderDismissed = true;
    stopBootLoaderEta();
    const loader = document.getElementById('page-loader');
    if (loader) {
      loader.classList.add('loader-fade');
      setTimeout(() => { loader.style.display = 'none'; }, 350);
    }
    const shell = document.getElementById('app-shell');
    if (shell) shell.style.display = 'flex';
    if (typeof flushToastQueue === 'function') flushToastQueue();
  };
  // Hard ceiling so no slow/stalled request can trap the page loader for minutes
  const bootSafetyTimer = setTimeout(() => {
    dismissBootLoader();
  }, 12000);

  try {
    // Check client cache for instant SWR hydration
    const hasCache = hydrateFromCache();
    setLoaderMsg(1, hasCache ? 'Academic Structure Ready' : 'Loading Academic Structure & Subjects…');
    startBootLoaderEta(hasCache ? 'Syncing workspace updates' : 'Departments, Classes & Timing');

    // Reuse Guard's already-fetched public settings when available to avoid duplicate network roundtrip
    const existingPub = window._pubSettings || (window.Guard && window.Guard.publicSettings);
    const settingsPromise = existingPub
      ? Promise.resolve((_publicSettings = existingPub, window._publicSettings = existingPub))
      : apiCall('GET', '/settings/public', undefined, { timeout: 6000, retries: 0, background: true })
          .then(pRes => { _publicSettings = pRes?.data || pRes || {}; window._publicSettings = _publicSettings; })
          .catch(() => { _publicSettings = {}; window._publicSettings = _publicSettings; });

    if (hasCache) {
      loadMasterData({ background: true }).catch(() => {});
      await settingsPromise;
    } else {
      await Promise.all([settingsPromise, loadMasterData()]);
    }

    // Background-fetch collaborator shares after initial data for non-admin standing staff
    if (hasStandingAccess && !isUserAdminOrPrincipalReadOnly(user)) {
      setTimeout(() => {
        apiCall('GET', '/timetable/shares/shared-with-me', undefined, { timeout: 10000, retries: 0, background: true })
          .then(sRes => {
            if (sRes && Array.isArray(sRes.shares)) state.activeShares = sRes.shares;
          })
          .catch(() => {});
      }, 600);
    }

    setLoaderMsg(2, 'Syncing Timetable Matrix & Grid…');
    startBootLoaderEta('Readying coordinator workspace');

    state.loading = false;
    bindGlobal();
    updateDocumentTitle();

    // Initialize Tab Workspace (defer slow tab restoration when opening dashboard or deep class link)
    const isMatrixInitial = ['grid', 'production', 'editor'].includes(initialTab);
    const hasClassAddress = Boolean(requestedAddress && requestedAddress.classSlug);
    state._restoringInitialTab = !isMatrixInitial || hasClassAddress || Boolean(state._bootOpenHub);
    await initTabWorkspace({ isMatrixInitial, deferRestore: state._restoringInitialTab });
    state._restoringInitialTab = false;

    setLoaderMsg(3, 'Almost ready…');
    // A copied link with ?class= opens that class (task 1.7)
    if (hasClassAddress) {
      _addressRestoring = true;
      try { await openClassFromAddress(requestedAddress); } finally { _addressRestoring = false; }
    } else if (state._bootOpenHub) {
      state._bootOpenHub = false;
      switchTab('grid', { sync: true, activateMainMatrix: true });
    } else if (!isMatrixInitial) {
      const validFullTabs = ['dashboard', 'workload', 'faculty', 'rooms', 'overview', 'exports', 'approvals', 'presets', 'history', 'attendance', 'subjects', 'hall-roster', 'autogen', 'notifications'];
      if (initialTab === 'dashboard' || initialTab === 'dash' || initialTab === 'cockpit') {
        switchTab('dashboard', { sync: true });
      } else if (validFullTabs.includes(initialTab)) {
        switchTab(initialTab, { sync: true });
      }
    }

    stopBootLoaderEta();
    setLoaderMsg(4, 'Almost ready…', '<re-icon icon="check"></re-icon> All data loaded');

    // Subscribe to network connection state changes for live-sync status & retry tickers
    if (window.TimetableNet) {
      window.TimetableNet.onConnectionChange((net) => {
        if (!net.online) {
          const retryMsg = net.nextRetryIn > 0
            ? `Offline — Reconnecting in ${net.nextRetryIn}s`
            : (net.reconnecting ? 'Offline — Reconnecting now…' : 'Offline');
          setLiveSyncStatus(net.reconnecting ? 'reconnecting' : 'offline', retryMsg);
        } else {
          // Network reconnected!
          if (state.dirty) {
            setLiveSyncStatus('unsaved', 'Unsaved changes');
            persistState();
          } else {
            updateLiveSyncFromCurrentState();
          }
        }
      });
    }

    const topbarForceBtn = document.getElementById('tt-topbar-force-save-btn');
    if (topbarForceBtn) {
      topbarForceBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        forceSaveTimetable();
      });
    }

    updateLiveSyncFromCurrentState();
  } catch (err) {
    console.error('[Timetable:Init] Fatal error during timetable workspace initialization:', err);
    setLiveSyncStatus('error', 'Error');
  } finally {
    clearTimeout(bootSafetyTimer);
    dismissBootLoader();
    checkActiveForceEditConsole().catch(() => {});
  }
}

// ── Phase 11 Task 11.4: Force Edit Console (Rule PUB-21) ──
async function checkActiveForceEditConsole() {
  const mount = document.getElementById('tt-force-edit-banner-mount');
  if (!mount) return;

  try {
    const res = await fetch('/api/timetable/maintenance-windows/active', {
      headers: {
        ...(typeof getToken === 'function' && getToken() ? { 'Authorization': 'Bearer ' + getToken() } : {})
      }
    });
    if (!res.ok) {
      if (res.status >= 500 && typeof dbToast === 'function') {
        dbToast('The edit window wasn’t checked. Check your connection and try again.', 'error');
      }
      return;
    }
    const body = await res.json();
    const win = body?.data?.window || body?.window;
    if (!win || win.status !== 'active' || !win.hasOpenErrors) {
      mount.innerHTML = '';
      return;
    }

    const windowId = win.trackId || win._id;
    const errorsMsg = win.openErrors || 'Gate checks found conflicts during scheduled go-live.';
    const deadlineStr = win.forceEditAllowedUntil ? new Date(win.forceEditAllowedUntil).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '23:59';

    mount.innerHTML = `
      <div id="tt-force-edit-banner" style="background:#fef2f2;border:1px solid #f87171;border-radius:10px;padding:12px 18px;margin:10px 16px;box-shadow:0 3px 10px rgba(239,68,68,0.12);">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:10px;">
            <span style="display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:6px;background:#fee2e2;color:#dc2626;font-size:16px;">
              <re-icon icon="alert-triangle"></re-icon>
            </span>
            <div>
              <div style="font-weight:700;font-size:13.5px;color:#991b1b;">
                Go-Live Gate Checks Failed — Production Force Edit Active (Rule PUB-21)
              </div>
              <div style="font-size:12px;color:#b91c1c;margin-top:2px;">
                ${escapeHtml(errorsMsg)} &middot; <b>Direct edits allowed until ${deadlineStr} IST</b>
              </div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <button type="button" class="btn-pri" id="btn-force-edit-resolve" style="background:#dc2626;border-color:#b91c1c;font-weight:700;font-size:12px;padding:6px 14px;border-radius:6px;">
              <re-icon icon="check"></re-icon> Mark "No errors" & Go Live
            </button>
          </div>
        </div>
      </div>
    `;

    document.getElementById('btn-force-edit-resolve')?.addEventListener('click', async () => {
      const btn = document.getElementById('btn-force-edit-resolve');
      const resolveTask = async () => {
        const token = typeof getToken === 'function' ? getToken() : '';
        const rRes = await fetch(`/api/timetable/maintenance-windows/${encodeURIComponent(windowId)}/force-edit-resolve`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { 'Authorization': 'Bearer ' + token } : {})
          },
          body: JSON.stringify({})
        });
        const rData = await rRes.json();
        if (!rRes.ok) {
          throw new Error(rData.error || 'Failed to resolve force edit');
        }
        return rData;
      };
      const finishResolve = () => {
        mount.innerHTML = '';
        if (typeof render === 'function') render();
      };
      try {
        if (typeof withBtn === 'function') {
          await withBtn(btn, {
            busy: 'Verifying…',
            done: 'Verified',
            doneMs: 700,
            onDone: finishResolve
          }, resolveTask);
        } else {
          await resolveTask();
          finishResolve();
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('The edit window wasn’t checked. Check your connection and try again.', 'error');
      }
    });
  } catch (err) {
    console.warn('[checkActiveForceEditConsole] Error:', err.message);
    if (typeof dbToast === 'function') dbToast('The edit window wasn’t checked. Check your connection and try again.', 'error');
  }
}
window.checkActiveForceEditConsole = checkActiveForceEditConsole;

// ── SWR Master Data Client Cache ──
const TT_MASTER_CACHE_KEY = 'eams_tt_master_cache_v2';
const TT_CACHE_MAX_AGE_MS = 15 * 60 * 1000; // 15 minutes TTL

function saveToMasterCache(data) {
  try {
    if (!data || typeof data !== 'object') return;
    const toSave = {
      ts: Date.now(),
      classes: data.classes || [],
      subjects: data.subjects || [],
      teachers: data.teachers || [],
      rooms: data.rooms || [],
      timingSets: data.timingSets || TIMING_SETS || [],
      layoutPresets: data.layoutPresets || LAYOUT_PRESETS || [],
      workloadPolicies: data.workloadPolicies || [],
      workloadPolicyByDept: data.workloadPolicyByDept || {},
      semesterSets: data.semesterSets || []
    };
    sessionStorage.setItem(TT_MASTER_CACHE_KEY, JSON.stringify(toSave));
  } catch (err) {
    console.warn('[saveToMasterCache] sessionStorage write failed:', err.message);
  }
}

function hydrateFromCache() {
  try {
    const raw = sessionStorage.getItem(TT_MASTER_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.ts || !Array.isArray(parsed.classes)) return false;
    if (Date.now() - parsed.ts > TT_CACHE_MAX_AGE_MS) {
      sessionStorage.removeItem(TT_MASTER_CACHE_KEY);
      return false;
    }
    _masterData = parsed;
    window._masterData = _masterData;
    _masterData.assignmentsByClass = _masterData.assignmentsByClass || {};

    SUBJECTS = (parsed.subjects || []).map(s => s.name).filter(Boolean);
    TEACHERS = (parsed.teachers || []).map(t => t.fullName || t.name || t.username).filter(Boolean);
    ROOMS = (parsed.rooms || []).map(r => r.hallNo || r.name || ('Room ' + (r._id || '').slice(-4))).filter(Boolean);
    SECTIONS = (parsed.classes || []).map(c => c.name).filter(Boolean);
    window.SECTIONS = SECTIONS;

    if (SECTIONS.length && !state.filterSection) {
      state.filterSection = SECTIONS[0];
    }
    if (Array.isArray(parsed.timingSets) && parsed.timingSets.length) {
      TIMING_SETS = parsed.timingSets;
      if (typeof applyTimingSet === 'function') applyTimingSet(TIMING_SETS);
    }
    if (Array.isArray(parsed.layoutPresets) && parsed.layoutPresets.length) {
      LAYOUT_PRESETS = parsed.layoutPresets;
    }
    return true;
  } catch (err) {
    console.warn('[hydrateFromCache] Cache read error:', err.message);
    return false;
  }
}

window.invalidateTimetableClientCache = function() {
  try {
    sessionStorage.removeItem(TT_MASTER_CACHE_KEY);
  } catch (_) {}
};

let _auxMasterPromise = null;

function loadAuxMasterData({ needTiming = false, needLayout = false } = {}) {
  const bgOpts = { timeout: 10000, retries: 0, background: true };
  const auxFetches = [
    apiCall('GET', '/workload-policy', undefined, bgOpts).catch(() => []),
    apiCall('GET', '/semester-sets', undefined, bgOpts).catch(() => [])
  ];
  if (needTiming) {
    auxFetches.push(apiCall('GET', '/timetable/timing-sets', undefined, bgOpts).catch(() => []));
  }
  if (needLayout) {
    auxFetches.push(apiCall('GET', '/timetable/layout-presets', undefined, bgOpts).catch(() => []));
  }

  _auxMasterPromise = Promise.all(auxFetches).then(([policiesRes, semSetsRes, optTimingRes, optLayoutRes]) => {
    if (optTimingRes && Array.isArray(optTimingRes) && optTimingRes.length) {
      TIMING_SETS = optTimingRes;
      applyTimingSet(TIMING_SETS);
    }
    if (optLayoutRes && Array.isArray(optLayoutRes) && optLayoutRes.length) {
      LAYOUT_PRESETS = optLayoutRes;
    }

    const rawPolicies = Array.isArray(policiesRes?.data) ? policiesRes.data : (Array.isArray(policiesRes) ? policiesRes : []);
    _masterData.workloadPolicies = rawPolicies;
    _masterData.workloadPolicyByDept = {};
    rawPolicies.forEach(pol => {
      const dId = String(pol?.deptId?._id || pol?.deptId || '');
      if (!dId) return;
      const map = {};
      (pol.designationRules || []).forEach(r => {
        if (!r || !r.designation) return;
        const nMin = Number(r.minPerWeek);
        const nMax = Number(r.maxPerWeek);
        const nDay = Number(r.maxPerDay);
        const nRow = Number(r.maxInRow);
        const nFloor = Number(r.floorLoad);
        const entry = {
          designation: r.designation,
          minPerWeek: Number.isFinite(nMin) && nMin > 0 ? nMin : null,
          maxPerWeek: Number.isFinite(nMax) && nMax > 0 ? nMax : null,
          maxPerDay: Number.isFinite(nDay) && nDay > 0 ? nDay : null,
          maxInRow: Number.isFinite(nRow) && nRow > 0 ? nRow : null,
          floorLoad: Number.isFinite(nFloor) && nFloor >= 0 ? nFloor : 0,
          weeklyMin: Number.isFinite(nMin) && nMin > 0 ? nMin : null,
          weeklyMax: Number.isFinite(nMax) && nMax > 0 ? nMax : null,
          perDay: Number.isFinite(nDay) && nDay > 0 ? nDay : null,
          inARow: Number.isFinite(nRow) && nRow > 0 ? nRow : null,
          floor: Number.isFinite(nFloor) && nFloor >= 0 ? nFloor : 0
        };
        map[r.designation] = entry;
        map[String(r.designation).toLowerCase()] = entry;
      });
      _masterData.workloadPolicyByDept[dId] = map;
    });

    const semSetsRaw = Array.isArray(semSetsRes?.data) ? semSetsRes.data : (Array.isArray(semSetsRes) ? semSetsRes : []);
    _masterData.semesterSets = semSetsRaw;
    saveToMasterCache(_masterData);
    return _masterData;
  }).catch(() => _masterData);

  return _auxMasterPromise;
}

window.ensureAuxMasterDataLoaded = function () {
  return _auxMasterPromise || loadAuxMasterData();
};

// ── API Master Data Loading ──
async function loadMasterData(options = {}) {
  const isBg = Boolean(options && options.background);
  try {
    const data = await apiCall('GET', '/timetable/master-data', undefined, {
      timeout: 12000,
      retries: isBg ? 0 : 1,
      background: isBg
    });
    if (!data) return;
    _masterData = _masterData ? Object.assign(_masterData, data) : data;
    window._masterData = _masterData;
    _masterData.assignmentsByClass = _masterData.assignmentsByClass || {};

    // Extract live master data — NO HARDCODED FALLBACKS
    SUBJECTS = (data.subjects || []).map(s => s.name).filter(Boolean);
    TEACHERS = (data.teachers || []).map(t => t.fullName || t.name || t.username).filter(Boolean);
    ROOMS = (data.rooms || []).map(r => r.hallNo || r.name || ('Room ' + (r._id || '').slice(-4))).filter(Boolean);
    SECTIONS = (data.classes || []).map(c => c.name).filter(Boolean);
    window.SECTIONS = SECTIONS;

    if (SECTIONS.length && !state.filterSection) {
      state.filterSection = SECTIONS[0];
    }

    // Check if timingSets and layoutPresets were already bundled directly in /master-data
    const hasBundledTimingSets = Array.isArray(data.timingSets) && data.timingSets.length > 0;
    const hasBundledLayoutPresets = Array.isArray(data.layoutPresets) && data.layoutPresets.length > 0;

    if (hasBundledTimingSets) {
      TIMING_SETS = data.timingSets;
      applyTimingSet(TIMING_SETS);
    }
    if (hasBundledLayoutPresets) {
      LAYOUT_PRESETS = data.layoutPresets;
    }

    saveToMasterCache(_masterData);

    // Fetch auxiliary workload policies & semester sets non-blocking so initial render never stalls
    loadAuxMasterData({
      needTiming: !hasBundledTimingSets,
      needLayout: !hasBundledLayoutPresets
    });
  } catch (err) {
    console.error('Failed to load master data:', err);
    if (!isBg) setLiveSyncStatus('error', 'Error');
  }
}

async function ensureClassAssignmentsLoaded(classId) {
  if (!classId) return [];
  _masterData.assignmentsByClass = _masterData.assignmentsByClass || {};
  const key = String(classId);
  if (Array.isArray(_masterData.assignmentsByClass[key])) return _masterData.assignmentsByClass[key];
  try {
    const list = await apiCall('GET', `/assignments?classId=${encodeURIComponent(key)}`);
    _masterData.assignmentsByClass[key] = Array.isArray(list) ? list : (Array.isArray(list?.data) ? list.data : []);
  } catch (_) {
    _masterData.assignmentsByClass[key] = [];
  }
  return _masterData.assignmentsByClass[key];
}

function getWorkloadPolicyForDept(deptId) {
  const byDept = _masterData.workloadPolicyByDept || {};
  if (deptId) {
    return byDept[String(deptId)] || {};
  }
  const firstKey = Object.keys(byDept)[0];
  return firstKey ? byDept[firstKey] : {};
}

function resolveTimingSetForClass(classNameOrId, sets = TIMING_SETS) {
  if (!Array.isArray(sets) || !sets.length) return null;
  const target = String(classNameOrId || state.filterSection || '').trim();
  if (!target) return sets.find(s => s.isDefault) || sets[0] || null;

  // Direct class lookup from _masterData.classes
  let classDoc = null;
  if (_masterData && Array.isArray(_masterData.classes)) {
    classDoc = _masterData.classes.find(c =>
      String(c._id) === target || (c.name && String(c.name).toUpperCase() === target.toUpperCase())
    );
  }

  // TIM-1: the class's own timing set code, else the set for its year. This is the same function the rule engine
  // uses, so the column headers show the clock times the rules judge (it understands "II Year", not just "II").
  const picked = window.TTTime && typeof window.TTTime.selectTimingSet === 'function'
    ? window.TTTime.selectTimingSet(classDoc, sets)
    : null;
  if (picked) return picked;

  // Plan 2.1: Class timingSetCode or year is authoritative; drop name-pattern guessing
  return sets.find(s => s.isDefault) || sets[0] || null;
}

function applyTimingSet(sets, targetClassOrCode = null) {
  if (!Array.isArray(sets) || !sets.length) return;
  let activeSet = null;
  if (targetClassOrCode) {
    if (typeof targetClassOrCode === 'object' && targetClassOrCode.periods) {
      activeSet = targetClassOrCode;
    } else {
      activeSet = sets.find(s => s.code === targetClassOrCode || s.name === targetClassOrCode) ||
                  resolveTimingSetForClass(targetClassOrCode, sets);
    }
  }
  if (!activeSet) {
    activeSet = resolveTimingSetForClass(state.filterSection, sets);
  }
  if (!activeSet) {
    activeSet = sets.find(s => s.isDefault) || sets[0];
  }
  if (!activeSet || !Array.isArray(activeSet.periods)) return;

  const parsedPeriods = [];
  const breakKeys = new Set();

  activeSet.periods.forEach((p, idx) => {
    const num = p.periodNumber !== undefined ? p.periodNumber : (p.number !== undefined ? p.number : (idx + 1));
    const isBreak = p.isBreak === true || p.type === 'break' || p.type === 'lunch' || p.type === 'tea' || p.type === 'Interval' || num === 0;
    const code = `P${num}`;

    if (isBreak || num === 0) {
      breakKeys.add(code !== 'P0' ? code : `BREAK_${p.start}`);
    } else {
      parsedPeriods.push([
        code,
        p.start,
        p.end,
        p.label || `Period ${num}`,
        `${format12h(p.start)} – ${format12h(p.end)}`
      ]);
    }
  });

  if (parsedPeriods.length) {
    PERIODS = parsedPeriods;
    BREAK_PERIODS = breakKeys;
  }
}

// ── Slot Source Cache & Multi-Class Aggregator (Fix 4) ──
let _slotSourceCache = {
  production: { data: [], timestamp: 0 },
  development: { data: [], timestamp: 0 },
  get data() {
    const cur = state.env || 'development';
    return (this[cur] && this[cur].data) || [];
  },
  get env() {
    return state.env || 'development';
  },
  get timestamp() {
    const cur = state.env || 'development';
    return (this[cur] && this[cur].timestamp) || 0;
  }
};

let _cockpitCache = {
  production: null,
  development: null,
  timestamp: { production: 0, development: 0 }
};

function invalidateSlotSourceCache(targetEnv = null) {
  if (targetEnv && _slotSourceCache[targetEnv]) {
    _slotSourceCache[targetEnv] = { data: [], timestamp: 0 };
  } else {
    _slotSourceCache.production = { data: [], timestamp: 0 };
    _slotSourceCache.development = { data: [], timestamp: 0 };
  }
  if (targetEnv && _cockpitCache && _cockpitCache[targetEnv]) {
    _cockpitCache[targetEnv] = null;
    _cockpitCache.timestamp[targetEnv] = 0;
  } else if (_cockpitCache) {
    _cockpitCache.production = null;
    _cockpitCache.development = null;
    _cockpitCache.timestamp = { production: 0, development: 0 };
  }
}

let _prefetchSlotTimer = null;
let _prefetchCockpitTimer = null;

function prefetchSlotSource(targetEnv) {
  if (!targetEnv) return;
  if (targetEnv === 'development' && !canAccessDev()) return;
  const cached = _slotSourceCache && _slotSourceCache[targetEnv];
  const now = Date.now();
  if (cached && (now - cached.timestamp < 300000) && cached.data && cached.data.length) {
    return; // Already warm in memory
  }
  clearTimeout(_prefetchSlotTimer);
  _prefetchSlotTimer = setTimeout(() => {
    apiCall('GET', `/timetable/slot-source?env=${targetEnv}`, undefined, { timeout: 12000, retries: 0, background: true }).then(res => {
      if (res && res.data) {
        if (!_slotSourceCache[targetEnv]) _slotSourceCache[targetEnv] = { data: [], timestamp: 0 };
        _slotSourceCache[targetEnv] = { data: res.data, timestamp: Date.now() };
      }
    }).catch(() => {});
  }, 1500);
}

function prefetchCockpit(targetEnv) {
  if (!targetEnv) return;
  if (targetEnv === 'development' && !canAccessDev()) return;
  const now = Date.now();
  if (_cockpitCache && _cockpitCache[targetEnv] && (now - (_cockpitCache.timestamp[targetEnv] || 0) < 60000)) {
    return; // Already warm in memory
  }
  clearTimeout(_prefetchCockpitTimer);
  _prefetchCockpitTimer = setTimeout(() => {
    const qDate = state.dashboardDate || todayIST();
    const qDept = state.dashboardDeptFilter || 'all';
    apiCall('GET', `/timetable/dashboard-cockpit?date=${encodeURIComponent(qDate)}&deptId=${encodeURIComponent(qDept)}&env=${targetEnv}`, undefined, { timeout: 12000, retries: 0, background: true }).then(res => {
      if (res && res.ok && res.data) {
        if (!_cockpitCache) _cockpitCache = { production: null, development: null, timestamp: { production: 0, development: 0 } };
        _cockpitCache[targetEnv] = res.data;
        _cockpitCache.timestamp[targetEnv] = Date.now();
      }
    }).catch(() => {});
  }, 1500);
}

// Plan task 1.2: Development reads and saves go through one workspace draft. The server says which
// workspace answered (workspaceDbId), the draft revision and whether the class has a draft yet
// (_source 'development') or is still a copy of Production. Kept per tab and on `state`.
function applyDevDraftMeta(tabCtx, res) {
  const isSub = res?.draftState === 'submitted' || res?._templateStatus === 'pending_approval';
  const meta = {
    devWorkspaceId: res?.workspaceDbId || null,
    devWorkspaceName: res?.workspaceName || null,
    devIsDefault: Boolean(res?.isDefault),
    devDraftTrackId: res?.draftTrackId || null,
    devIsAutogenOnly: Boolean(res?.isAutogenOnly),
    devAutogenMeta: res?.autogenMeta || null,
    devDraftAllocations: Array.isArray(res?.draftAllocations) ? res.draftAllocations : [],
    devRevision: Number.isFinite(Number(res?.revision)) ? Number(res.revision) : undefined,
    devHasDraft: res?._source === 'development',
    draftState: res?.draftState || null,
    draftTemplateStatus: res?._templateStatus || (isSub ? 'pending_approval' : (res?.draftState === 'approved' ? 'approved' : null)),
    workspaceCapabilities: res?.capabilities || null
  };
  // Task 1.3: the grid the server has (what the next save is compared with) and the revision of
  // each slot (what each action is based on). Only a read carries them.
  if (res && res.slots) {
    meta.devBaseGrid = entriesToGrid(flattenSlots(res.slots));
    meta.devSlotRevs = { ...(res.slotRevs || {}) };
  }
  state.devWorkspaceId = meta.devWorkspaceId;
  state.devWorkspaceName = meta.devWorkspaceName;
  state.devIsDefault = meta.devIsDefault;
  state.devDraftTrackId = meta.devDraftTrackId;
  state.devIsAutogenOnly = meta.devIsAutogenOnly;
  state.devAutogenMeta = meta.devAutogenMeta;
  state.devDraftAllocations = meta.devDraftAllocations;
  state.devRevision = meta.devRevision;
  state.devHasDraft = meta.devHasDraft;
  state.draftState = meta.draftState;
  if (meta.draftTemplateStatus !== null || res?.draftState) {
    state.draftTemplateStatus = meta.draftTemplateStatus;
  }
  state.workspaceCapabilities = meta.workspaceCapabilities;
  if (meta.devBaseGrid) { state.devBaseGrid = meta.devBaseGrid; state.devSlotRevs = meta.devSlotRevs; }
  if (tabCtx) Object.assign(tabCtx, meta);
  return meta;
}

// Plan task 1.6: every Development publish or submit goes through the workspace Submit (the same
// route the Hub uses). Saved edits are flushed first. The server refuses a class with no draft, hard
// conflicts and stale classes, and answers with the reason, which the callers show as they did before.
async function submitDevelopmentClass({ classId, message, notes, goLiveAt, effectiveDate, btn = null, silentToast = false }) {
  const tabId = window.workspace?.activeTabId;
  const tabCtx = (tabId && state.tabData && state.tabData[tabId]) || null;
  const wsId = tabCtx?.devWorkspaceId || state.devWorkspaceId;
  if (!wsId) {
    if (!silentToast && typeof dbToast === 'function') {
      dbToast('Something went wrong while submitting the class. Please try again.', 'error');
    }
    throw new Error('Your department has no Development workspace yet. Create one in the Workspaces Hub first.');
  }
  const runSubmit = async () => {
    const inFlight = _tabPersistPromises.get(tabId || '_default');
    if (inFlight) await inFlight;
    if (state.dirty) {
      const saveRes = await persistState({ silentError: true });
      if (saveRes && saveRes.ok === false) throw new Error(saveRes.error || 'Could not save draft.');
    }
    const body = { classIds: [classId] };
    if (message) body.message = message;
    if (notes) body.notes = notes;
    if (effectiveDate) body.effectiveDate = effectiveDate;
    if (goLiveAt) body.goLiveAt = goLiveAt;
    return apiCall('POST', `/timetable/workspaces/${wsId}/submit`, body);
  };
  try {
    if (typeof withBtn === 'function') {
      return await withBtn(btn || null, { busy: 'Submitting…', done: 'Submitted' }, runSubmit);
    }
    return await runSubmit();
  } catch (err) {
    if (!silentToast && typeof dbToast === 'function') {
      dbToast('Something went wrong while submitting the class. Please try again.', 'error');
    }
    throw err;
  }
}

// Plan task 1.3: one choke point for every Development save. All edit paths (dialog, drag, swap,
// duplicate day, paste, ...) end in persistState, which hands the grid here. The change against the
// grid the server has is sent as logged actions (shared/ttOps.shared.js), not as a whole-grid save.
// With queueOffline the same actions go to the offline outbox and replay through the same route.
async function sendDevGridChange({ classId, grid, tabCtx, force = false, queueOffline = false }) {
  const wsId = tabCtx?.devWorkspaceId || state.devWorkspaceId;
  if (!wsId) return { noWorkspace: true };
  if (!window.TTOps) throw new Error('The timetable actions module did not load. Reload the page.');
  const ctx = tabCtx || state;
  const slotRevs = ctx.devSlotRevs || (ctx.devSlotRevs = {});
  const ops = window.TTOps.diffToOps(ctx.devBaseGrid || [], grid, { classId, slotRevs, force });

  if (queueOffline) {
    if (ops.length && window.TimetableOffline) {
      await window.TimetableOffline.enqueueOp(wsId, { ops, offline: true });
    }
  } else {
    for (const batch of window.TTOps.chunk(ops)) {
      const resp = await apiCall('POST', `/timetable/workspaces/${wsId}/ops`, { ops: batch });
      const r = window.TTOps.applyResults(slotRevs, batch, resp.results);
      if (r.conflicts.length) {
        const where = r.conflicts.map(c => c.slotKey).filter(Boolean).join(', ');
        const confErr = new Error(`Another editor updated ${where || 'this slot'} — reloading latest version.`);
        confErr.status = 409;
        confErr.code = 'REVISION_CONFLICT';
        throw confErr;
      }
    }
  }
  ctx.devBaseGrid = grid;
  ctx.devHasDraft = true;
  state.devHasDraft = true;
  if (tabCtx) { state.devBaseGrid = grid; state.devSlotRevs = slotRevs; }
  if (ops.length && !queueOffline) {
    // Phase 4.3 & 4.8: keep _slotSourceCache.development fresh right after saving draft ops
    if (_slotSourceCache && _slotSourceCache.development) {
      _slotSourceCache.development.timestamp = 0;
      if (Array.isArray(_slotSourceCache.development.data)) {
        const idx = _slotSourceCache.development.data.findIndex(x => String(x.classId || x._id) === String(classId));
        const slotsObj = {};
        (grid || []).forEach(b => {
          if (b && b.day && b.period) slotsObj[`${b.day}_${b.period}`] = b;
        });
        if (idx >= 0) {
          _slotSourceCache.development.data[idx] = {
            ..._slotSourceCache.development.data[idx],
            slots: slotsObj,
            _source: 'development'
          };
        }
      }
    }
    refreshDevHistory(classId, tabCtx); // a new step can be undone now
  }
  return { ok: true, sent: ops.length, wsId };
}

// The workspace of the open class tab; empty for the main drafts and for every view but the matrix.
function activeTabWorkspaceId() {
  if (state.view !== 'grid' && state.view !== 'editor') return '';
  const tab = window.workspace && window.workspace.getActiveTab ? window.workspace.getActiveTab() : null;
  return String((tab && tab.viewParams && tab.viewParams.workspaceId) || '');
}

async function loadSlotSource(force = false) {
  const currentEnv = state.env || 'development';
  const now = Date.now();
  const cached = _slotSourceCache[currentEnv];
  const wsKey = currentEnv === 'development' ? activeTabWorkspaceId() : '';
  if (!force && cached && (cached.wsKey || '') === wsKey && (now - cached.timestamp < 300000) && cached.data && cached.data.length) {
    prefetchSlotSource(currentEnv === 'production' ? 'development' : 'production');
    return cached.data;
  }
  try {
    const res = await apiCall('GET', `/timetable/slot-source?env=${currentEnv}${wsKey ? '&workspaceId=' + encodeURIComponent(wsKey) : ''}`, undefined, { timeout: 15000, retries: 1 });
    if (res && res.data) {
      _slotSourceCache[currentEnv] = { data: res.data, timestamp: now, wsKey };
      // Background prefetch opposite environment for instant 0ms toggle
      prefetchSlotSource(currentEnv === 'production' ? 'development' : 'production');
      return res.data;
    }
  } catch (err) {
    console.warn('Failed to load slot-source:', err.message);
  }
  return cached?.data || [];
}

function getAllClassesEntries() {
  const currentEnv = state.env || 'development';
  const cacheEntry = _slotSourceCache[currentEnv] || { data: [] };
  if (cacheEntry.data && cacheEntry.data.length) {
    const list = [];
    cacheEntry.data.forEach(st => {
      const stClassId = (st.classId && typeof st.classId === 'object') ? (st.classId._id || st.classId.id || '') : st.classId;
      const stClassName = st.className || (st.classId && typeof st.classId === 'object' ? st.classId.name : '') || '';
      const clsDoc = (_masterData.classes || []).find(c =>
        (stClassId && String(c._id || c.id) === String(stClassId)) ||
        (stClassName && c.name === stClassName)
      );
      const clsName = (clsDoc && clsDoc.name) || stClassName || 'General';
      const clsTimingSet = st.timingSetCode || (clsDoc ? timingSetForClassDoc(clsDoc) : 'SET_1');
      const slots = st.slots || {};
      Object.keys(slots).forEach(key => {
        const slot = slots[key];
        if (!slot) return;
        if (slot.isSpanContinuation || (Number(slot.spanIndex) > 0)) return;
        const pStr = String(slot.period !== undefined && slot.period !== null ? slot.period : '');
        const pCode = pStr ? (pStr.startsWith('P') ? pStr : `P${pStr}`) : (key.split('_')[1] ? (key.split('_')[1].startsWith('P') ? key.split('_')[1] : `P${key.split('_')[1]}`) : 'P1');
        list.push({
          id: slot._id || slot.id || uid(),
          day: slot.day || key.split('_')[0],
          period: pCode,
          duration: slot.span || slot.duration || 1,
          span: slot.span || slot.duration || 1,
          subject: slot.subject || '',
          subjectId: slot.subjectId || null,
          teacher: slot.teacher || '',
          teacherId: slot.teacherId || null,
          teacherTrackId: slot.teacherTrackId || '',
          room: slot.room || '',
          roomId: slot.roomId || null,
          section: clsName,
          className: clsName,
          classId: stClassId || st.classId,
          timingSetCode: slot.timingSetCode || clsTimingSet,
          combinedWith: Array.isArray(slot.combinedWith) ? slot.combinedWith : [],
          combinedGroupId: slot.combinedGroupId || null,
          kind: slot.kind || null,
          part: slot.part || null,
          isLab: Boolean(slot.isLab || slot.kind === 'lab' || slot.type === 'Lab'),
          activityId: slot.activityId || null,
          activityLabel: slot.activityLabel || '',
          type: (slot.kind === 'activity' || slot.type === 'activity' || slot.activityId) ? 'activity' : (slot.isLab ? 'Lab' : ((Array.isArray(slot.combinedWith) && slot.combinedWith.length) || slot.kind === 'combined' ? 'Combined' : 'Theory')),
          status: st._source === 'development' ? 'draft' : 'published',
          source: st._source || state.env
        });
      });
    });

    // In development mode, overlay active draft tabs (dirty or cleanly saved) so workload & hall views never use stale cache
    if (currentEnv === 'development' && state.tabData) {
      const devClassMap = new Map();
      Object.values(state.tabData).forEach(td => {
        if (td && (td.dirty || td.devLoaded) && Array.isArray(td.entries) && td.classId) {
          devClassMap.set(String(td.classId), td);
        }
      });
      if (devClassMap.size > 0) {
        const cleanList = list.filter(e => !devClassMap.has(String(e.classId)));
        devClassMap.forEach((td, cid) => {
          const clsDoc = (_masterData.classes || []).find(c => String(c._id || c.id) === String(cid) || (td.className && c.name === td.className) || (td.section && c.name === td.section));
          const clsName = (clsDoc && clsDoc.name) || td.className || td.section || 'General';
          const clsTimingSet = clsDoc ? timingSetForClassDoc(clsDoc) : 'SET_1';
          (td.entries || []).forEach(e => {
            cleanList.push({
              ...e,
              section: clsName,
              className: clsName,
              classId: cid,
              timingSetCode: e.timingSetCode || clsTimingSet,
              status: 'draft',
              source: 'development'
            });
          });
        });
        return cleanList;
      }
    }

    return list;
  }
  return activeEntries().map(e => {
    if (e.timingSetCode) return e;
    const clsDoc = (_masterData.classes || []).find(c => (e.classId && String(c._id || c.id) === String(e.classId)) || (e.section && c.name === e.section));
    return { ...e, timingSetCode: clsDoc ? timingSetForClassDoc(clsDoc) : 'SET_1' };
  });
}

// ── State Loading (Production & Draft Isolated Per-Tab) ──
// The workspace a class tab was opened from; empty for the main drafts.
function linkWorkspaceParam(tabId) {
  const tab = tabId && window.workspace ? window.workspace.getTab(tabId) : null;
  const ws = tab && tab.viewParams && tab.viewParams.workspaceId;
  return ws ? '&workspaceId=' + encodeURIComponent(ws) : '';
}

async function loadState(targetClassId, targetTabId, forceReload = false) {
  setLiveSyncStatus('loading', 'Loading..');
  try {
    const classId = targetClassId || getSelectedClassId();
    const tabId = targetTabId || (window.workspace && window.workspace.activeTabId);
    state.tabData = state.tabData || {};
    const existingTd = tabId && state.tabData ? state.tabData[tabId] : null;

    if (classId) {
      const secFetchOpts = { timeout: 15000, retries: 1 };
      if (state.env === 'production') {
        const section = await apiCall('GET', '/timetable/section/' + classId, undefined, secFetchOpts);
        const prodEntries = flattenSlots(section.slots || {});
        state.production = prodEntries;
        state.prodTrackId = section.prodTrackId || null;
        state.entries = existingTd?.entries || [];
        state.draftTemplateId = existingTd?.draftTemplateId || null;
        state.draftTemplateStatus = existingTd?.draftTemplateStatus || null;
        state.devSource = existingTd?.devSource || 'production';

        if (tabId) {
          state.tabData[tabId] = {
            classId,
            env: 'production',
            production: prodEntries,
            prodTrackId: section.prodTrackId || null,
            entries: existingTd?.entries || [],
            draftTemplateId: existingTd?.draftTemplateId || null,
            draftTemplateStatus: existingTd?.draftTemplateStatus || null,
            devSource: existingTd?.devSource || 'production',
            devWorkspaceId: existingTd?.devWorkspaceId || null,
            devRevision: existingTd?.devRevision,
            devHasDraft: Boolean(existingTd?.devHasDraft),
            devBaseGrid: existingTd?.devBaseGrid || null,
            devSlotRevs: existingTd?.devSlotRevs || {},
            dirty: existingTd?.dirty || false,
            prodLoaded: true,
            devLoaded: Boolean(existingTd?.devLoaded)
          };
        }
      } else {
        // Development environment: fetch dev template and prod fallback in parallel
        let devSection;
        let prodSection;
        if (!forceReload && existingTd?.prodLoaded && Array.isArray(existingTd?.production) && existingTd.production.length) {
          devSection = await apiCall('GET', `/timetable/section/${classId}?env=development${linkWorkspaceParam(tabId)}`, undefined, secFetchOpts);
          prodSection = { slots: {} };
        } else {
          [devSection, prodSection] = await Promise.all([
            apiCall('GET', `/timetable/section/${classId}?env=development${linkWorkspaceParam(tabId)}`, undefined, secFetchOpts),
            apiCall('GET', '/timetable/section/' + classId, undefined, secFetchOpts)
          ]);
        }
        const devEntries = flattenSlots(devSection.slots || {});
        const prodEntries = (!forceReload && existingTd?.prodLoaded && Array.isArray(existingTd?.production) && existingTd.production.length)
          ? existingTd.production
          : flattenSlots(prodSection.slots || {});

        state.entries = devEntries;
        state.production = prodEntries;
        state.draftTemplateId = devSection._templateId || null;
        state.draftTemplateStatus = devSection._templateStatus || null;
        state.devSource = devSection._source || 'development';
        applyDevDraftMeta(null, devSection);

        if (tabId) {
          state.tabData[tabId] = {
            classId,
            env: 'development',
            production: prodEntries,
            entries: devEntries,
            draftTemplateId: devSection._templateId || null,
            draftTemplateStatus: devSection._templateStatus || null,
            devSource: devSection._source,
            dirty: false,
            devLoaded: true,
            prodLoaded: true
          };
          applyDevDraftMeta(state.tabData[tabId], devSection);
        }
      }
    } else {
      state.production = [];
      state.entries = [];
      state.draftTemplateId = null;
      state.draftTemplateStatus = null;
      if (tabId) delete state.tabData[tabId];
    }
    state.dirty = false;
    state.loading = false;
updateLiveSyncFromCurrentState();
    if (state.env === 'development') {
      refreshDevHistory(classId, tabId ? state.tabData[tabId] : null);
      if (state.devWorkspaceId && window.TimetableShare) {
        if (window._ttPresenceWsId !== String(state.devWorkspaceId)) {
          window._ttPresenceWsId = String(state.devWorkspaceId);
          window.TimetableShare.initPresence({
            workspaceId: state.devWorkspaceId,
            draftId: state.devWorkspaceId,
            classId: classId || '',
            className: state.filterSection || ''
          });
        } else {
          window.TimetableShare.setActiveClass(classId || '', state.filterSection || '');
        }
      }
    }
    syncAddress(state.view);

    // Background asynchronous preload of secondary data (never blocks section render or sync status)
    Promise.all([
      loadSubstitutionsAndLeaves(),
      loadAcademicCalendar(),
      loadSlotSource(),
      classId ? ensureClassAssignmentsLoaded(classId).then(asgns => {
        if (asgns && asgns.length && document.getElementById('teaching-periods-coverage-section')) render();
      }) : Promise.resolve()
    ]).catch(err => console.warn('Background sync warning:', err.message));
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t load the timetable. Please try again in a moment.', 'error');
    state.entries = [];
    state.production = [];
    state.loading = false;
    setLiveSyncStatus('error', 'Error');
  }
}

async function loadAcademicCalendar() {
  try {
    state.loadingCalendar = true;
    const classId = getSelectedClassId();
    let url = '/timetable/academic-calendar-stats';
    if (classId) url += `?classId=${encodeURIComponent(classId)}`;
    const res = await apiCall('GET', url, undefined, { timeout: 12000, retries: 0, background: true });
    state.academicCalendar = res.stats || null;
  } catch (err) {
    console.warn('Academic calendar stats error:', err.message);
    state.academicCalendar = null;
  } finally {
    state.loadingCalendar = false;
  }
}

async function loadSubstitutionsAndLeaves() {
  try {
    state.loadingSubstitutions = true;
    const classId = getSelectedClassId();
    let url = `/timetable/substitutions-and-leaves?date=${todayIST()}`;
    if (classId) url += `&classId=${encodeURIComponent(classId)}`;
    if (state.filterSection) url += `&className=${encodeURIComponent(state.filterSection)}`;
    const res = await apiCall('GET', url, undefined, { timeout: 12000, retries: 0, background: true });
    state.substitutions = res.substitutions || [];
    state.activeLeaves = res.activeLeaves || [];
  } catch (err) {
    console.error('Failed to load substitutions/leaves:', err);
    state.substitutions = [];
    state.activeLeaves = [];
  } finally {
    state.loadingSubstitutions = false;
  }
}

// Collapse any stored shape (blocks, root+continuation cells, legacy mixes) to one entry per
// session before the editor sees it. Falls back to the raw data if the shared module is missing.
function collapseBlocks(input) {
  try {
    if (window.TTBlocks) return window.TTBlocks.blocksOf(input);
  } catch (e) { console.warn('TTBlocks collapse failed:', e.message); }
  return null;
}

function flattenSlots(slotsObj) {
  const entries = [];
  if (!slotsObj || typeof slotsObj !== 'object') return entries;
  const collapsed = collapseBlocks(slotsObj);
  if (collapsed) slotsObj = collapsed.reduce((m, b) => { m[`${b.day}_${b.period}`] = b; return m; }, {});
  Object.keys(slotsObj).forEach(key => {
    const slot = slotsObj[key];
    if (!slot) return;
    if (slot.isSpanContinuation || (typeof slot.spanIndex === 'number' && slot.spanIndex > 0)) return;
    const pStr = String(slot.period !== undefined && slot.period !== null ? slot.period : '');
    const pClean = pStr ? (pStr.startsWith('P') ? pStr : `P${pStr}`) : (key.split('_')[1] ? (key.split('_')[1].startsWith('P') ? key.split('_')[1] : `P${key.split('_')[1]}`) : 'P1');
    const combinedWith = Array.isArray(slot.combinedWith) ? slot.combinedWith.filter(Boolean) : (slot.combinedWith ? [slot.combinedWith] : []);
    const isLab = Boolean(slot.isLab || slot.type === 'Lab');
    const type = slot.type || (isLab ? 'Lab' : (combinedWith.length > 0 ? 'Combined' : 'Theory'));
    entries.push({
      id: slot._id || slot.id || uid(),
      day: slot.day || key.split('_')[0],
      period: pClean,
      duration: slot.span || slot.duration || 1,
      subject: slot.subject || '',
      subjectId: slot.subjectId || null,
      teacher: slot.teacher || '',
      teacherId: slot.teacherId || null,
      teacherTrackId: slot.teacherTrackId || '',
      room: slot.room || '',
      roomId: slot.roomId || null,
      section: slot.section || state.filterSection,
      type,
      combinedWith,
      combinedGroupId: slot.combinedGroupId || null,
      activityId: slot.activityId || null,
      activityLabel: slot.activityLabel || '',
      primaryClassId: slot.primaryClassId || null,
      primaryClassName: slot.primaryClassName || '',
      kind: slot.kind || null,
      pinned: Boolean(slot.pinned),
      part: slot.part || null,
      status: state.env === 'production' ? 'published' : 'draft',
      comment: slot.state || slot.comment || ''
    });
  });
  return entries;
}

function flattenGrid(gridArray) {
  if (!Array.isArray(gridArray)) return [];
  gridArray = collapseBlocks(gridArray) || gridArray;
  return gridArray
    .filter(slot => slot && !slot.isSpanContinuation && !(Number(slot.spanIndex) > 0))
    .map(slot => {
    const combinedWith = Array.isArray(slot.combinedWith) ? slot.combinedWith.filter(Boolean) : (slot.combinedWith ? [slot.combinedWith] : []);
    const isLab = Boolean(slot.isLab || slot.type === 'Lab');
    const type = slot.type || (isLab ? 'Lab' : (combinedWith.length > 0 ? 'Combined' : 'Theory'));
    return {
      id: slot._id || slot.id || uid(),
      day: slot.day || 'Monday',
      period: slot.period ? (String(slot.period).startsWith('P') ? String(slot.period) : `P${slot.period}`) : 'P1',
      duration: slot.span || slot.duration || 1,
      subject: slot.subject || '',
      subjectId: slot.subjectId || null,
      teacher: slot.teacher || '',
      teacherId: slot.teacherId || null,
      teacherTrackId: slot.teacherTrackId || '',
      room: slot.room || '',
      roomId: slot.roomId || null,
      section: slot.section || state.filterSection,
      type,
      combinedWith,
      combinedGroupId: slot.combinedGroupId || null,
      activityId: slot.activityId || null,
      activityLabel: slot.activityLabel || '',
      primaryClassId: slot.primaryClassId || null,
      primaryClassName: slot.primaryClassName || '',
      kind: slot.kind || null,
      pinned: Boolean(slot.pinned),
      part: slot.part || null,
      status: 'draft',
      comment: slot.state || slot.comment || ''
    };
  });
}

function entriesToGrid(entries) {
  return entries.map(e => {
    const combinedWith = Array.isArray(e.combinedWith) ? e.combinedWith.filter(Boolean) : (e.combinedWith ? [e.combinedWith] : []);
    const isLab = e.type === 'Lab' || e.kind === 'lab' || Boolean(e.isLab);
    const type = e.type || (e.kind === 'activity' ? 'activity' : (isLab ? 'Lab' : (combinedWith.length > 0 || e.kind === 'combined' ? 'Combined' : 'Theory')));
    return {
      day: e.day,
      period: parseInt(String(e.period || 'P1').replace(/\D/g, ''), 10) || 1,
      subject: e.subject,
      subjectId: e.subjectId || null,
      teacher: e.teacher,
      teacherId: e.teacherId || null,
      teacherTrackId: e.teacherTrackId || '',
      room: e.room,
      roomId: e.roomId || null,
      isLab,
      span: Math.max(1, Number(e.duration || e.span || 1)),
      spanRootPeriod: parseInt(String(e.period || 'P1').replace(/\D/g, ''), 10) || 1,
      spanIndex: 0,
      isSpanContinuation: false,
      type,
      combinedWith,
      combinedGroupId: e.combinedGroupId || null,
      activityId: e.activityId || null,
      activityLabel: e.activityLabel || '',
      primaryClassId: e.primaryClassId || undefined,
      primaryClassName: e.primaryClassName || undefined,
      kind: e.kind || null,
      pinned: Boolean(e.pinned),
      part: e.part || null,
      state: e.comment || e.state || ''
    };
  });
}

function getSelectedClassId(tabId) {
  let className = state.filterSection;
  if (tabId && window.workspace) {
    const tab = window.workspace.getTab(tabId);
    if (tab && tab.viewParams?.sectionName) {
      className = tab.viewParams.sectionName;
    } else if (tab && tab.viewParams?.classId) {
      const byId = _masterData.classes?.find(c => String(c._id) === String(tab.viewParams.classId));
      if (byId) return byId._id;
    }
  }
  if (!className || !_masterData.classes) return null;
  const cls = _masterData.classes.find(c => c.name === className);
  return cls ? cls._id : null;
}

// ── Server Persistence Queue & Concurrency Control ──
const _tabPersistPromises = new Map();
const _tabPendingPersists = new Set();

async function persistState(opts = {}) {
  if (isReadOnlyMode()) return { ok: false, error: 'Read-only mode' };
  const currentTabId = window.workspace?.activeTabId || '_default';

  if (_tabPersistPromises.has(currentTabId)) {
    _tabPendingPersists.add(currentTabId);
    return _tabPersistPromises.get(currentTabId);
  }

  const promise = (async () => {
    let result = { ok: true };
    while (true) {
      _tabPendingPersists.delete(currentTabId);
      state.saving = true;
      setLiveSyncStatus('saving', 'Saving..');
      try {
        const classId = getSelectedClassId(currentTabId !== '_default' ? currentTabId : null);
        if (!classId) {
          state.saving = false;
      updateLiveSyncFromCurrentState();
          notify('Select a class/section first', 'warn');
          return { ok: false, error: 'Select a class/section first' };
        }

        const isOnline = window.TimetableNet ? window.TimetableNet.isOnline() : navigator.onLine;
        const currentEntries = (currentTabId && state.tabData && state.tabData[currentTabId]?.entries)
          ? state.tabData[currentTabId].entries
          : state.entries;
        const grid = entriesToGrid(currentEntries);

        if (!isOnline) {
          const offlineTab = (currentTabId && state.tabData && state.tabData[currentTabId]) || null;
          const queued = await sendDevGridChange({ classId, grid, tabCtx: offlineTab, queueOffline: true });
          if (queued.noWorkspace) {
            notify('Your department has no Development workspace yet. Create one in the Workspaces Hub first.', 'warn');
            state.saving = false;
            return { ok: false, error: 'No Development workspace' };
          }
          state.saving = false;
          const rec = window.TimetableNet?.getReconnectState ? window.TimetableNet.getReconnectState() : null;
          const retryMsg = rec && rec.nextRetryIn > 0
            ? `Offline — Reconnecting in ${rec.nextRetryIn}s`
            : (rec && rec.reconnecting ? 'Offline — Reconnecting now…' : 'Offline');
          setLiveSyncStatus(rec && rec.reconnecting ? 'reconnecting' : 'offline', retryMsg);
          return { ok: true, offline: true };
        }

        // Development saves go to the workspace class draft, the same place loadState reads from
        // (plan task 1.2). The server forks the draft from Production on a class's first save.
        const tabCtx = (currentTabId && state.tabData && state.tabData[currentTabId]) || null;
        const sent = await sendDevGridChange({ classId, grid, tabCtx, force: Boolean(opts?.force) });
        if (sent.noWorkspace) {
          state.saving = false;
          updateLiveSyncFromCurrentState();
          notify('Your department has no Development workspace yet. Create one in the Workspaces Hub first.', 'warn');
          return { ok: false, error: 'No Development workspace' };
        }

        // If another drop/mutation happened while this save was in flight, re-run loop
        if (_tabPendingPersists.has(currentTabId)) {
          continue;
        }

        if (currentTabId && state.tabData && state.tabData[currentTabId]) {
          state.tabData[currentTabId].dirty = false;
          state.tabData[currentTabId].draftTemplateId = state.draftTemplateId;
          state.tabData[currentTabId].devSource = 'development';
        }
        if (window.workspace?.markDirty && currentTabId !== '_default') {
          window.workspace.markDirty(currentTabId, false);
        }
        if (!window.workspace?.activeTabId || window.workspace.activeTabId === currentTabId) {
          state.dirty = false;
          state.saving = false;
      updateLiveSyncFromCurrentState();
        }
        state._hubNeedsRefresh = true;
        result = { ok: true };
        break;
      } catch (err) {
        state.saving = false;
        setLiveSyncStatus('error', 'Error');
        const isLocked = err && err.status === 409 && err.data && err.data.code === 'SCR-6';
        const isConflict = err && (err.status === 409 || err.code === 'REVISION_CONFLICT' || err.code === 'REVISION_MISMATCH');
        if (isLocked) {
          notify(err.data.error || 'Draft is locked after submission for HoD approval.', 'warn');
          try {
            await loadState(getSelectedClassId(currentTabId !== '_default' ? currentTabId : null), currentTabId !== '_default' ? currentTabId : undefined, true);
            render();
          } catch (_) {}
          result = { ok: false, error: err.message, status: 409 };
          break;
        }
        if (isConflict) {
          notify('Concurrent edit detected (409): reloaded latest draft from server. Re-apply your change if needed.', 'warn');
          try {
            await loadState(getSelectedClassId(currentTabId !== '_default' ? currentTabId : null), currentTabId !== '_default' ? currentTabId : undefined, true);
            render();
          } catch (_) {}
          result = { ok: false, error: err.message, status: 409 };
          break;
        }
        if (!opts?.silentError && typeof dbToast === 'function') {
          dbToast('Couldn’t save your changes. Please try again.', 'error');
        }
        // A 400 with a rule finding means the server refused the change. Its answer stands: show the
        // class as the server holds it, so the block goes back where it was.
        if (err && err.status === 400 && err.data && (err.data.code || err.data.findings)) {
          try {
            await loadState(getSelectedClassId(currentTabId !== '_default' ? currentTabId : null), currentTabId !== '_default' ? currentTabId : undefined, true);
            render();
          } catch (_) { /* the error toast above already told the user */ }
        }
        result = { ok: false, error: err.message, status: err?.status };
        break;
      }
    }
    return result;
  })().finally(() => {
    _tabPersistPromises.delete(currentTabId);
  });

  _tabPersistPromises.set(currentTabId, promise);
  return promise;
}

// ── Emergency Direct Force Push to DB ──
async function forceSaveTimetable() {
  if (isReadOnlyMode()) return notify('Workspace is in read-only mode.', 'warn');

  // Immediately abort & stop all other background tasks as force means force pushing to DB
  window.TimetableNet?.stopBackgroundProcesses();
  window.TimetableOffline?.stopBackgroundSync();
  _tabPendingPersists.clear();
  _tabPersistPromises.clear();

  const currentTabId = window.workspace?.activeTabId || '_default';
  const classId = getSelectedClassId(currentTabId !== '_default' ? currentTabId : null);
  if (!classId) {
    if (window.TimetableNet?.resumeHeartbeat) window.TimetableNet.resumeHeartbeat();
    return notify('Select a class/section first before force saving.', 'warn');
  }

  const currentEntries = (currentTabId && state.tabData && state.tabData[currentTabId]?.entries)
    ? state.tabData[currentTabId].entries
    : state.entries;
  const grid = entriesToGrid(currentEntries);
  const tabCtx = (currentTabId && state.tabData && state.tabData[currentTabId]) || null;
  const wsId = tabCtx?.devWorkspaceId || state.devWorkspaceId;
  if (!wsId) {
    if (window.TimetableNet?.resumeHeartbeat) window.TimetableNet.resumeHeartbeat();
    return notify('Your department has no Development workspace yet. Create one in the Workspaces Hub first.', 'warn');
  }

  state.saving = true;
  setLiveSyncStatus('saving', '⚡ Force Pushing to DB..');

  const token = (typeof getToken === 'function' ? getToken() : null)
    || (window.sessionStorage ? (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token')) : null)
    || (window.localStorage ? (localStorage.getItem('eams_token') || localStorage.getItem('token')) : null)
    || '';
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`
  };

  try {
    // Unconditional fetch directly pushing to DB, bypassing client-side online checks. The change
    // goes to the workspace draft as logged actions (task 1.3); force skips the slot revision check.
    if (!window.TTOps) throw new Error('The timetable actions module did not load. Reload the page.');
    const ctx = tabCtx || state;
    const slotRevs = ctx.devSlotRevs || (ctx.devSlotRevs = {});
    const forcedOps = window.TTOps.diffToOps(ctx.devBaseGrid || [], grid, { classId, slotRevs, force: true });
    for (const batch of window.TTOps.chunk(forcedOps)) {
      const res = await fetch(`/api/timetable/workspaces/${wsId}/ops`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ops: batch })
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `Server returned HTTP ${res.status}`);
      }
      const data = await res.json().catch(() => ({}));
      window.TTOps.applyResults(slotRevs, batch, data.results);
    }
    ctx.devBaseGrid = grid;
    ctx.devHasDraft = true;
    state.devHasDraft = true;
    if (tabCtx) { state.devBaseGrid = grid; state.devSlotRevs = slotRevs; }
    // A Force Save also makes a named version at once (task 1.5)
    try {
      const stamp = new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
      await fetch(`/api/timetable/workspaces/${wsId}/versions/save-named`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: `Force Save · ${stamp}` })
      });
    } catch (verErr) {
      console.warn('[forceSaveTimetable named version warning]:', verErr);
    }

    // Server is reachable, restore online state
    if (window.TimetableNet?.setOnline) {
      window.TimetableNet.setOnline(true);
    }

    // Clear outbox to prevent stale replay conflicts
    if (window.TimetableOffline?.clearOfflineData) {
      await window.TimetableOffline.clearOfflineData();
    }

    // Mark current tab and state clean
    state.dirty = false;
    state.saving = false;
    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      state.tabData[currentTabId].dirty = false;
      state.tabData[currentTabId].devSource = 'development';
    }
    if (window.workspace?.markDirty && currentTabId !== '_default') {
      window.workspace.markDirty(currentTabId, false);
    }

    setLiveSyncStatus('saved', 'Force Push Saved ✓');
    notify('⚡ Draft successfully force-pushed to database!', 'success');
  } catch (err) {
    console.error('[forceSaveTimetable error]:', err);
    state.saving = false;
    setLiveSyncStatus('error', 'Force Push Failed');
    if (typeof dbToast === 'function') dbToast('Force save failed. Please try again.', 'error');
  } finally {
    state.saving = false;
    if (window.TimetableNet?.resumeHeartbeat) {
      window.TimetableNet.resumeHeartbeat();
    }
  }
}
window.forceSaveTimetable = forceSaveTimetable;

// ── Entry Conflict Detection Engine ──
function activeEntries(tabId) {
  const source = getRawActiveEntries(tabId);
  return source.filter(entry =>
    (!state.filterSection || entry.section === state.filterSection || (Array.isArray(entry.combinedWith) && entry.combinedWith.includes(state.filterSection))) &&
    (!state.search || [entry.subject, entry.teacher, entry.room, entry.section, ...(Array.isArray(entry.combinedWith) ? entry.combinedWith : [])].some(v =>
      String(v).toLowerCase().includes(state.search.toLowerCase())
    ))
  );
}

function resolveSlotEntry(entryId, day = null, period = null, section = null) {
  const currentTabId = window.workspace?.activeTabId;
  const tabData = currentTabId && state.tabData ? state.tabData[currentTabId] : null;
  const pool = [
    ...(typeof activeEntries === 'function' ? activeEntries() : []),
    ...(state.entries || []),
    ...(tabData?.entries || []),
    ...(state.production || []),
    ...(tabData?.production || [])
  ];

  // Match by ID (resilient string equality on id or _id)
  if (entryId && entryId !== 'undefined' && entryId !== 'null') {
    const sId = String(entryId).trim();
    const byId = pool.find(x => x && (String(x.id || '').trim() === sId || String(x._id || '').trim() === sId));
    if (byId) return byId;
  }

  // Match by Day + Period (+ Section if available)
  if (day && period) {
    const sec = section || state.filterSection;
    const byDayPeriodSec = pool.find(x => x && x.day === day && x.period === period && (!sec || x.section === sec));
    if (byDayPeriodSec) return byDayPeriodSec;

    const byDayPeriod = pool.find(x => x && x.day === day && x.period === period);
    if (byDayPeriod) return byDayPeriod;
  }

  return null;
}
window.resolveSlotEntry = resolveSlotEntry;

function selectSlot(slotNode, entry) {
  if (!entry) return;
  const id = String(entry.id || entry._id || slotNode?.dataset?.entryId || '');
  state.selectedId = id;

  // Clear previous slot selection visuals
  document.querySelectorAll('.slot.selected').forEach(el => el.classList.remove('selected'));

  // Mark clicked slot as visually selected
  if (slotNode && slotNode.classList) {
    slotNode.classList.add('selected');
  } else if (id) {
    document.querySelectorAll(`.slot[data-entry-id="${id}"]`).forEach(el => el.classList.add('selected'));
  }

  // Update Workspace Scratchpad focused cell
  if (window.TimetableScratchpad && typeof window.TimetableScratchpad.setFocusedCell === 'function') {
    window.TimetableScratchpad.setFocusedCell(entry.day, entry.period, entry.section || state.filterSection);
  }
}
window.selectSlot = selectSlot;

function handleSlotClick(slotNode, event) {
  if (event) {
    if (event.target.closest('.slot-resize-handle, .slot-change-btn')) return;
    event.preventDefault();
    event.stopPropagation();
  }
  if (!slotNode) return;
  const entryId = slotNode.dataset?.entryId;
  const day = slotNode.dataset?.day;
  const period = slotNode.dataset?.period;
  const entry = resolveSlotEntry(entryId, day, period);

  if (!entry) return;

  // Single Click: Select the slot
  selectSlot(slotNode, entry);
}
window.handleSlotClick = handleSlotClick;

function handleSlotDblClick(slotNode, event) {
  if (event) {
    if (event.target.closest('.slot-resize-handle, .slot-change-btn')) return;
    event.preventDefault();
    event.stopPropagation();
  }
  if (!slotNode) return;
  const entryId = slotNode.dataset?.entryId;
  const day = slotNode.dataset?.day;
  const period = slotNode.dataset?.period;
  const entry = resolveSlotEntry(entryId, day, period);

  if (!entry) return;

  // Double Click: Ensure selected & open details popup window
  selectSlot(slotNode, entry);
  openSubjectCoverageSlotModal(entry);
}
window.handleSlotDblClick = handleSlotDblClick;

function slotCoversPeriod(entry, pCode) {
  if (!entry || !pCode) return false;
  const pNum = parseInt(String(pCode).replace(/\D/g, ''), 10);
  const startNum = parseInt(String(entry.period).replace(/\D/g, ''), 10);
  const span = Number(entry.duration || entry.span || 1);
  return pNum >= startNum && pNum < startNum + span;
}

function resolveMasterSubject(entryOrName) {
  const subjects = (_masterData && Array.isArray(_masterData.subjects)) ? _masterData.subjects : [];
  if (!entryOrName) return null;
  if (typeof entryOrName === 'object') {
    const sid = entryOrName.subjectId ? String(entryOrName.subjectId) : '';
    const sName = String(entryOrName.subject || entryOrName.name || '').trim().toLowerCase();
    return subjects.find(s =>
      (sid && (String(s._id || s.id) === sid || String(s.code || '').toLowerCase() === sid.toLowerCase()))
      || (sName && (
        String(s.name || '').toLowerCase() === sName
        || String(s.code || '').toLowerCase() === sName
        || String(s.shortName || '').toLowerCase() === sName
        || `${s.code || ''} ${s.shortName || ''}`.trim().toLowerCase() === sName
      ))
    ) || null;
  }
  const needle = String(entryOrName).trim().toLowerCase();
  if (!needle) return null;
  return subjects.find(s =>
    String(s._id || s.id) === String(entryOrName).trim()
    || String(s.name || '').toLowerCase() === needle
    || String(s.code || '').toLowerCase() === needle
    || String(s.shortName || '').toLowerCase() === needle
    || `${s.code || ''} ${s.shortName || ''}`.trim().toLowerCase() === needle
  ) || null;
}

function resolveMasterTeacher(entryOrName) {
  const teachers = (_masterData && Array.isArray(_masterData.teachers)) ? _masterData.teachers : [];
  if (!entryOrName) return null;
  if (typeof entryOrName === 'object') {
    const tid = entryOrName.teacherId ? String(entryOrName.teacherId) : '';
    const tName = String(entryOrName.teacher || entryOrName.teacherName || entryOrName.fullName || '').trim().toLowerCase();
    return teachers.find(t =>
      (tid && String(t._id || t.id) === tid)
      || (tName && (String(t.fullName || '').toLowerCase() === tName || String(t.name || '').toLowerCase() === tName || String(t.username || '').toLowerCase() === tName))
    ) || null;
  }
  const needle = String(entryOrName).trim().toLowerCase();
  if (!needle) return null;
  return teachers.find(t =>
    String(t._id || t.id) === String(entryOrName).trim()
    || String(t.fullName || '').toLowerCase() === needle
    || String(t.name || '').toLowerCase() === needle
    || String(t.username || '').toLowerCase() === needle
  ) || null;
}

function resolveMasterRoom(entryOrName) {
  const rooms = (_masterData && Array.isArray(_masterData.rooms)) ? _masterData.rooms : [];
  if (!entryOrName) return null;
  if (typeof entryOrName === 'object') {
    const rid = (entryOrName.roomId || entryOrName.hallId) ? String(entryOrName.roomId || entryOrName.hallId) : '';
    const rName = String(entryOrName.room || entryOrName.hallNo || entryOrName.name || '').trim().toLowerCase();
    return rooms.find(r =>
      (rid && String(r._id || r.id) === rid)
      || (rName && (String(r.hallNo || '').toLowerCase() === rName || String(r.name || '').toLowerCase() === rName))
    ) || null;
  }
  const needle = String(entryOrName).trim().toLowerCase();
  if (!needle) return null;
  return rooms.find(r =>
    String(r._id || r.id) === String(entryOrName).trim()
    || String(r.hallNo || '').toLowerCase() === needle
    || String(r.name || '').toLowerCase() === needle
  ) || null;
}

function deriveClientStaffLinks(allSlots, subjects) {
  const subjectMap = new Map();
  (subjects || []).forEach(s => {
    const id = String(s._id || s.id || '');
    if (id) subjectMap.set(id, s);
  });
  const seen = new Set();
  const links = [];
  for (const s of (allSlots || [])) {
    if (!s || s.isSpanContinuation || (typeof s.spanIndex === 'number' && s.spanIndex > 0)) continue;
    if (s.kind === 'activity' || s.type === 'activity' || s.activityId || s.activityLabel) continue;
    const cId = String(s.classId || '');
    const subId = String(s.subjectId || s.subject || '');
    const tId = String(s.teacherId || s.teacher || '');
    if (!cId || !subId || !tId) continue;
    const sDoc = subjectMap.get(subId);
    const isLab = s.kind === 'lab' || s.isLab || s.type === 'Lab' || Number(s.span || s.duration) === 3;
    const part = s.part || (isLab ? 'lab' : (sDoc && sDoc.isBlend ? 'theory' : 'single'));
    const uniq = `${cId}|${subId}|${tId}|${part}`;
    if (seen.has(uniq)) continue;
    seen.add(uniq);
    links.push({ classId: cId, subjectId: subId, teacherId: tId, part });
  }
  return links;
}

function buildClientRuleContext(entries = null) {
  const currentEntries = entries || (typeof activeEntries === 'function' ? activeEntries() : state.entries || []);
  const ref = (typeof _masterData !== 'undefined' && _masterData) || {};
  const rawClasses = ref.classes || [];
  const classDocs = rawClasses.map(c => ({
    ...c,
    id: String(c._id || c.id),
    strength: Number(c.strength || c.studentCount || 60),
    roomId: c.roomId ? String(c.roomId._id || c.roomId) : (c.homeRoomId ? String(c.homeRoomId) : null),
    advisorTeacherId: c.advisorTeacherId ? String(c.advisorTeacherId._id || c.advisorTeacherId) : null,
    deptId: c.deptId ? String(c.deptId._id || c.deptId) : null
  }));
  const subjects = (ref.subjects || []).map(s => ({
    ...s,
    id: String(s._id || s.id),
    deptId: s.deptId ? String(s.deptId._id || s.deptId) : null
  }));
  const halls = (ref.rooms || []).map(r => ({
    ...r,
    id: String(r._id || r.id),
    name: r.hallNo || r.name,
    type: r.type || (r.category === 'lab' || /lab/i.test(r.type || '') ? 'Lab' : 'Lecture Hall'),
    status: r.status || 'Available'
  }));
  const teachers = (ref.teachers || []).map(t => {
    const tid = String(t._id || t.id);
    const advised = classDocs.find(c => c.advisorTeacherId === tid);
    return {
      ...t,
      id: tid,
      name: t.fullName || t.name,
      deptId: t.deptId ? String(t.deptId._id || t.deptId) : null,
      isAdvisorOf: advised ? advised.id : (t.isAdvisorOf || null)
    };
  });

  const selectedClassId = typeof getSelectedClassId === 'function' ? getSelectedClassId() : null;
  const targetSection = state.filterSection;
  const currentClassDoc = classDocs.find(c => c.name === targetSection || c.id === String(selectedClassId || targetSection));
  const classTimingSet = timingSetForClassDoc(currentClassDoc);

  const classId = currentClassDoc?.id || (selectedClassId ? String(selectedClassId) : (targetSection || 'default-class'));

  const normalizeEntryToSlot = (x, fallbackClassId, fallbackTimingSet) => {
    const sDoc = resolveMasterSubject(x);
    const tDoc = resolveMasterTeacher(x);
    const rDoc = resolveMasterRoom(x);
    const span = Number(x.duration || x.span || 1);
    const kind = x.kind || (x.activityId || x.type === 'activity' ? 'activity' : (x.type === 'Combined' || (Array.isArray(x.combinedWith) && x.combinedWith.length) ? 'combined' : (window.TTRules && typeof window.TTRules.deriveKind === 'function' ? window.TTRules.deriveKind(x, span) : (x.type === 'Lab' || x.isLab ? 'lab' : (span === 2 ? 'double' : 'single')))));
    return {
      id: x.id || x._id,
      classId: String(x.classId || fallbackClassId),
      day: x.day,
      period: parseInt(String(x.period).replace(/\D/g, ''), 10) || 1,
      span,
      kind,
      type: x.type,
      isLab: Boolean(x.isLab || kind === 'lab' || x.type === 'Lab'),
      part: x.part || ((kind === 'lab' || x.isLab || x.type === 'Lab') ? 'lab' : (sDoc && sDoc.isBlend ? 'theory' : 'single')),
      subjectId: sDoc ? sDoc.id : (x.subjectId ? String(x.subjectId) : x.subject),
      teacherId: tDoc ? tDoc.id : (x.teacherId ? String(x.teacherId) : x.teacher),
      roomId: rDoc ? rDoc.id : (x.roomId || x.hallId ? String(x.roomId || x.hallId) : x.room),
      timingSetCode: x.timingSetCode || fallbackTimingSet,
      combinedWith: Array.isArray(x.combinedWith) ? x.combinedWith.map(String) : [],
      combinedGroupId: x.combinedGroupId ? String(x.combinedGroupId) : null,
      activityId: x.activityId ? String(x.activityId) : null,
      activityLabel: x.activityLabel || '',
      isPinned: Boolean(x.isPinned || x.pinned),
      pinned: Boolean(x.isPinned || x.pinned)
    };
  };

  const mappedSlots = currentEntries.map(x => {
    const entryClassDoc = x.classId ? classDocs.find(c => c.id === String(x.classId)) : currentClassDoc;
    const cId = entryClassDoc?.id || classId;
    const tSet = entryClassDoc ? timingSetForClassDoc(entryClassDoc) : classTimingSet;
    return normalizeEntryToSlot(x, cId, tSet);
  });

  const excludedClassIds = new Set(mappedSlots.map(s => String(s.classId)));
  const productionSlots = [];
  const draftSlots = [];

  // Overlay any open workspace section tabs in development mode so unsaved cross-class edits count
  const liveTabByClassId = new Map();
  if (state.env === 'development' && state.tabData && window.workspace?.tabs) {
    window.workspace.tabs.forEach((tab, tabId) => {
      if (tab && tab.viewType === 'section' && String(tab.viewParams?.workspaceId || '') === activeTabWorkspaceId() && state.tabData[tabId] && Array.isArray(state.tabData[tabId].entries)) {
        const td = state.tabData[tabId];
        const tc = classDocs.find(c => c.id === String(td.classId || '') || c.name === tab.classId);
        if (tc) liveTabByClassId.set(tc.id, { classDoc: tc, entries: td.entries });
      }
    });
  }

  liveTabByClassId.forEach(({ classDoc: lc, entries: tabEntries }, lcId) => {
    if (excludedClassIds.has(lcId)) return;
    excludedClassIds.add(lcId);
    const lcSet = timingSetForClassDoc(lc);
    tabEntries.forEach(e => {
      productionSlots.push(normalizeEntryToSlot(e, lcId, lcSet));
    });
  });

  const envKey = state.env || 'development';
  const sourceList = (_slotSourceCache && _slotSourceCache[envKey] && Array.isArray(_slotSourceCache[envKey].data))
    ? _slotSourceCache[envKey].data
    : ((_slotSourceCache && _slotSourceCache.data) || []);
  if (Array.isArray(sourceList)) {
    sourceList.forEach(st => {
      const clsName = st.className || 'General';
      const stClassDoc = classDocs.find(c => c.id === String(st.classId || st._id || '') || c.name === clsName);
      const cId = stClassDoc ? stClassDoc.id : String(st.classId || st._id || clsName);
      if (excludedClassIds.has(cId)) return;
      if (clsName === targetSection && !st.classId) return;

      const stTimingSet = st.timingSetCode || (stClassDoc ? timingSetForClassDoc(stClassDoc) : null)
        || (window.TTTime && st.year ? window.TTTime.timingSetForYear(st.year) : null)
        || 'SET_1';

      const blocks = (window.TTBlocks && typeof window.TTBlocks.blocksOf === 'function')
        ? window.TTBlocks.blocksOf(st.slots || {})
        : [];

      for (const b of blocks) {
        productionSlots.push(normalizeEntryToSlot({ ...b, classId: cId, className: clsName }, cId, stTimingSet));
      }
    });
  }

  const allEvalSlots = [...mappedSlots, ...productionSlots];
  const deptId = currentClassDoc?.deptId || state.deptId || null;

  return {
    classes: classDocs.length ? classDocs : [{ id: classId, name: targetSection || 'Class', timingSetCode: classTimingSet, roomId: currentClassDoc?.roomId, strength: 60 }],
    subjects,
    halls,
    teachers,
    slots: mappedSlots,
    productionSlots,
    draftSlots,
    workloadSlots: allEvalSlots,
    staffLinks: deriveClientStaffLinks(allEvalSlots, subjects),
    workloadPolicy: getWorkloadPolicyForDept(deptId),
    leaves: Array.isArray(state.activeLeaves) ? state.activeLeaves : [],
    classId
  };
}

function genObjectIdHex() {
  const ts = Math.floor(Date.now() / 1000).toString(16).padStart(8, '0');
  let rest = '';
  for (let i = 0; i < 16; i++) rest += Math.floor(Math.random() * 16).toString(16);
  return (ts + rest).slice(0, 24);
}

function getCurrentUserSafe() {
  return (typeof getUser === 'function' ? getUser() : null) || (typeof state !== 'undefined' ? state.user : null) || {};
}

function getCurrentUserDeptIds() {
  const u = getCurrentUserSafe();
  if (!u) return [];
  const ids = [];
  [u.deptId, u.TTdeptId, u.departmentId].forEach(d => {
    if (!d) return;
    ids.push(String(d._id || d.id || d));
  });
  if (Array.isArray(u.specials)) {
    u.specials.forEach(s => {
      if (s && s.deptId) ids.push(String(s.deptId._id || s.deptId));
    });
  }
  const depts = (typeof _masterData !== 'undefined' && _masterData && Array.isArray(_masterData.departments)) ? _masterData.departments : [];
  if (depts.length) {
    const nameCandidates = [u.TTdeptName, u.dept, u.department, u.deptName, u.deptCode]
      .filter(v => typeof v === 'string' && v.trim())
      .map(v => v.trim().toLowerCase());
    if (Array.isArray(u.specials)) {
      u.specials.forEach(s => {
        if (!s || s.option !== 'isTimeTableCoordinator' || s.value === false) return;
        if (typeof s.value === 'string' && s.value.trim() && s.value !== 'true') {
          nameCandidates.push(s.value.trim().toLowerCase());
        }
        if (typeof s.key === 'string' && s.key.trim() && !s.key.startsWith('isTimeTableCoordinator') && s.key !== 'true') {
          nameCandidates.push(s.key.trim().toLowerCase());
        }
      });
    }
    if (nameCandidates.length) {
      depts.forEach(d => {
        if (!d || !d._id) return;
        const fields = [d.code, d.name, d.shortName].filter(Boolean).map(x => String(x).trim().toLowerCase());
        if (fields.some(f => nameCandidates.includes(f))) {
          ids.push(String(d._id));
        }
      });
    }
  }
  return [...new Set(ids.filter(Boolean))];
}

function canCurrentUserEditCombinedSubject(subjectOrEntry) {
  if (!subjectOrEntry) return { allowed: true };
  const sDoc = resolveMasterSubject(subjectOrEntry);
  if (!sDoc || !sDoc.deptId) return { allowed: true };
  const subjDeptId = String(sDoc.deptId._id || sDoc.deptId);
  const u = getCurrentUserSafe();
  const isCoord = isUserTTC(u);
  const myDepts = getCurrentUserDeptIds();
  if (isCoord && myDepts.includes(subjDeptId)) return { allowed: true };
  const dObj = (_masterData.departments || []).find(d => String(d._id) === subjDeptId);
  const deptLabel = dObj ? (dObj.code || dObj.name) : 'the subject department';
  return {
    allowed: false,
    code: 'PER-14',
    message: `Only ${deptLabel}'s Timetable Coordinator may edit combined sessions for ${sDoc.code || sDoc.name} (Rule PER-14).`
  };
}

function isCurrentUserClassCoordinator(classDoc = null) {
  const u = getCurrentUserSafe();
  if (!isUserTTC(u)) return false;
  if (!classDoc) {
    const sec = state.filterSection;
    classDoc = (_masterData.classes || []).find(c => c.name === sec || String(c._id) === String(sec)) || null;
  }
  const cDeptId = classDoc?.deptId ? String(classDoc.deptId._id || classDoc.deptId) : '';
  if (!cDeptId) return true;
  const myDepts = getCurrentUserDeptIds();
  return myDepts.length === 0 || myDepts.includes(cDeptId);
}

function renderCombinedStrip(mountEl, currentClass, selectedSections, day, period, span, roomVal) {
  if (!mountEl) return;
  const members = [currentClass?.name || state.filterSection, ...(selectedSections || [])].filter(Boolean);
  if (!members.length) { mountEl.innerHTML = ''; return; }
  const allEntries = typeof getAllClassesEntries === 'function' ? getAllClassesEntries() : (state.entries || []);
  const pNum = parseInt(String(period || 'P1').replace(/\D/g, ''), 10) || 1;
  let totalStrength = 0;

  const cards = members.map((secName, idx) => {
    const cDoc = (_masterData.classes || []).find(c => c.name === secName || String(c._id) === String(secName));
    const tSet = timingSetForClassDoc(cDoc);
    const strength = Number(cDoc?.strength || cDoc?.studentCount || 60);
    totalStrength += strength;
    const conflict = allEntries.find(e =>
      e && (e.section === secName || (cDoc && String(e.classId) === String(cDoc._id)))
      && String(e.day || '').toLowerCase() === String(day || '').toLowerCase()
      && (() => {
        const s0 = parseInt(String(e.period).replace(/\D/g, ''), 10) || 1;
        const s1 = s0 + Number(e.duration || e.span || 1) - 1;
        return s0 <= (pNum + span - 1) && pNum <= s1;
      })()
      && (!state.selectedId || String(e.id || e._id) !== String(state.selectedId))
    );
    const busyPill = conflict
      ? `<span class="pill red" style="font-size:10px;padding:1px 6px;">${esc(conflict.subject || 'Busy')} (${esc(conflict.period)})</span>`
      : `<span class="pill" style="font-size:10px;padding:1px 6px;background:#dcfce7;color:#166534;">Free at ${esc(day)} P${pNum}</span>`;
    return `<div style="flex:1 1 150px;min-width:140px;background:#fff;border:1px solid var(--br);border-radius:8px;padding:7px 9px;font-size:11.5px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:3px;">
        <b style="color:var(--td);">${esc(secName)}${idx === 0 ? ' (Host)' : ''}</b>
        <span style="font-size:10px;color:var(--tmu);">${esc(tSet)} · ${strength}</span>
      </div>
      <div>${busyPill}</div>
    </div>`;
  }).join('');

  const rObj = resolveMasterRoom(roomVal);
  const capWarn = (rObj && typeof rObj.capacity === 'number' && totalStrength > rObj.capacity)
    ? `<span style="color:#b91c1c;font-weight:700;">Room cap ${rObj.capacity} &lt; ${totalStrength} (HALL-4)</span>`
    : `<span style="color:var(--gD,#1b5e20);font-weight:600;">Total strength: ${totalStrength}${rObj?.capacity ? ` / Room Cap ${rObj.capacity}` : ''}</span>`;

  mountEl.innerHTML = `<div style="background:var(--gP,#f4f7f4);border:1px solid var(--br);border-radius:10px;padding:9px 11px;margin-bottom:8px;">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;font-size:11.5px;flex-wrap:wrap;">
      <span style="font-weight:700;color:var(--td);"><re-icon icon="layers" size="13"></re-icon> Combined Schedule Strip (${members.length} Sections)</span>
      ${capWarn}
    </div>
    <div style="display:flex;gap:8px;overflow-x:auto;padding-bottom:2px;">${cards}</div>
  </div>`;
}

function syncCombinedMemberTabs(savedEntry, prevEntry = null) {
  if (state.env !== 'development') return;
  const gId = savedEntry?.combinedGroupId || prevEntry?.combinedGroupId;
  const targetSecs = new Set([
    ...(Array.isArray(savedEntry?.combinedWith) ? savedEntry.combinedWith : []),
    ...(Array.isArray(prevEntry?.combinedWith) ? prevEntry.combinedWith : [])
  ].filter(Boolean));
  if (!targetSecs.size && !gId) return;

  if (state.tabData && window.workspace?.tabs) {
    window.workspace.tabs.forEach((tab, tabId) => {
      if (!tab || tab.viewType !== 'section' || !state.tabData[tabId]) return;
      if (tabId === window.workspace.activeTabId) return;
      if (String(tab.viewParams?.workspaceId || '') !== activeTabWorkspaceId()) return; // a draft of another workspace
      const td = state.tabData[tabId];
      const secName = tab.classId || td.className || td.section;
      const entries = Array.isArray(td.entries) ? td.entries.slice() : [];
      const filtered = entries.filter(e => !(gId && e.combinedGroupId && String(e.combinedGroupId) === String(gId)));
      if (savedEntry && savedEntry.kind === 'combined' && targetSecs.has(secName)) {
        const peerCombined = [state.filterSection, ...(savedEntry.combinedWith || [])].filter(s => s && s !== secName);
        filtered.push({
          ...savedEntry,
          id: uid(),
          section: secName,
          classId: td.classId || null,
          combinedWith: peerCombined
        });
      }
      td.entries = filtered;
    });
  }
  if (_slotSourceCache && _slotSourceCache.development) {
    _slotSourceCache.development.timestamp = 0;
  }
}

function checkStructuralSlot(candidate) {
  const issues = [];
  const duration = Number(candidate?.duration || candidate?.span || 1);
  if (!candidate || !DAYS.includes(candidate.day)) {
    issues.push({ message: 'Choose a valid teaching day (Monday–Saturday).' });
  }
  const periodNum = parseInt(String(candidate?.period || '').replace(/\D/g, ''), 10);
  if (!candidate || !PERIODS.some(x => x[0] === candidate.period) || !Number.isInteger(periodNum) || periodNum < 1) {
    issues.push({ message: 'Choose a valid period.' });
  }
  const maxTeachingPeriod = PERIODS.reduce((acc, p) => {
    const n = parseInt(String(p[0] || '').replace(/\D/g, ''), 10);
    return Number.isInteger(n) && n > acc ? n : acc;
  }, 9);
  if (Number.isInteger(periodNum) && (!Number.isInteger(duration) || duration < 1 || (periodNum + duration - 1) > maxTeachingPeriod)) {
    issues.push({ message: `Session starting at P${periodNum} with span ${duration} exceeds P${maxTeachingPeriod}.` });
  }
  if (candidate && BREAK_PERIODS.has(candidate.period)) {
    issues.push({ message: `${candidate.period} is a break period.` });
  }
  return issues;
}

// ── UI Helpers & KPI Cards ──
function button(text, cls = 'btn-out', id = '') {
  const content = (typeof text === 'string' && text.includes('<')) ? text : esc(text);
  return `<button type="button" class="${cls}"${id ? ` id="${id}"` : ''}>${content}</button>`;
}

function renderEnvWatermarkBadge() {
  const isDev = state.env === 'development';
  return `<span class="pill ${isDev ? 'warn' : 'pri'}" style="font-weight:700;font-size:11px;padding:3px 9px;vertical-align:middle;margin-left:8px;display:inline-flex;align-items:center;gap:4px;" title="Workspace Environment: ${isDev ? 'Development Drafts' : 'Live Production'}">
    <span style="width:6px;height:6px;border-radius:50%;background:${isDev ? '#d97706' : '#16a34a'};display:inline-block;"></span>
    ${isDev ? 'DRAFT' : 'LIVE'}
  </span>`;
}

function heading(kicker, title, sub, actions = '', showEnv = true) {
  const isNonApplicable = Boolean(getEnvToggleDisabledReason(state.view));
  const envBadgeHtml = (showEnv && !isNonApplicable) ? renderEnvWatermarkBadge() : '';
  return `<div class="page-heading" style="margin-bottom:20px;width:100%;">
    <div class="page-heading-main" style="width:100%;">
      ${kicker ? `<div class="eyebrow" style="font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:var(--gM,#388e3c);margin-bottom:3px;">${esc(kicker)}</div>` : ''}
      <div class="page-heading-row" style="display:flex;align-items:center;justify-content:space-between;gap:16px;width:100%;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <h1 class="page-heading-title" style="margin:0;font-size:23px;font-weight:800;color:var(--td,#1a2e1a);letter-spacing:-0.3px;line-height:1.25;">${esc(title)}</h1>
          ${envBadgeHtml}
        </div>
        ${actions ? `<div class="heading-actions" style="display:flex;align-items:center;gap:10px;margin-left:auto;flex-shrink:0;">${actions}</div>` : ''}
      </div>
      ${sub ? `<p class="subtitle" style="margin-top:5px;margin-bottom:0;font-size:12.5px;color:var(--tmu,#5a7a5a);line-height:1.45;">${esc(sub)}</p>` : ''}
    </div>
  </div>`;
}

function subjectTone(subject, gridColorMap) {
  const key = String(subject || '').trim().toLowerCase();
  if (gridColorMap && gridColorMap.has(key)) {
    return `subject-color-${gridColorMap.get(key) % 12}`;
  }
  const index = SUBJECTS.indexOf(subject);
  if (index >= 0) return `subject-color-${index % 12}`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `subject-color-${(h >>> 0) % 12}`;
}

function statusPill() {
  return state.env === 'production'
    ? '<span class="pill"><re-icon icon="check"></re-icon> Live Schedule</span>'
    : '<span class="pill pri"><re-icon icon="edit"></re-icon> Draft Matrix</span>';
}

// ── Academic Calendar & Syllabus Horizon Integration (Item 12) ──

function renderAcademicCalendarBar() {
  const cal = state.academicCalendar;
  if (!cal) return '';

  const workingDays = cal.workingDaysCount || 0;
  const weeksRemaining = cal.teachingWeeksRemaining || Math.max(1, Math.round(workingDays / 5));
  const holidays = cal.holidaysCount || 0;
  const satCount = cal.workingSaturdaysCount || 0;
  const subjects = cal.subjects || [];
  const upcomingHols = cal.upcomingHolidays || [];

  return `
    <div class="academic-strip">
      <div class="academic-strip-meta">
        <span style="font-weight:700;color:var(--td);display:inline-flex;align-items:center;gap:4px">
          <re-icon icon="graduation-cap"></re-icon> Term Horizon:
        </span>
        <span class="academic-stat-badge" title="Estimated Instructional Working Days Remaining">
          <re-icon icon="calendar"></re-icon> <b>${workingDays}</b> Working Days (~<b>${weeksRemaining}</b> Weeks)
        </span>
        <span class="academic-stat-badge holiday" title="Institutional Holidays in Current Planning Window">
          <re-icon icon="tree"></re-icon> <b>${holidays}</b> Holidays
        </span>
        ${satCount > 0 ? `
          <span class="academic-stat-badge saturday" title="Instructional Working Saturdays Scheduled">
            <re-icon icon="package"></re-icon> <b>${satCount}</b> Working Saturdays
          </span>
        ` : ''}
        ${upcomingHols.length ? `
          <span style="font-size:11.5px;color:var(--tmu)">
            Next Holiday: <b>${esc(upcomingHols[0].name)}</b> (${esc(upcomingHols[0].date)})
          </span>
        ` : ''}
      </div>
      <div>
        <button type="button" class="academic-stat-badge coverage-btn" id="open-syllabus-coverage-btn">
          <re-icon icon="book-open"></re-icon> Subject Coverage &amp; Teaching Periods (${subjects.length}) <re-icon icon="arrow-right"></re-icon>
        </button>
      </div>
    </div>
  `;
}

function openSyllabusCoverageModal() {
  const cal = state.academicCalendar;
  if (!cal) return notify('Academic calendar metrics not loaded.', 'info');

  const subjects = cal.subjects || [];
  const workingDays = cal.workingDaysCount || 0;
  const weeks = cal.teachingWeeksRemaining || 1;
  const hols = cal.upcomingHolidays || [];
  const sats = cal.workingSaturdays || [];

  const totalPeriods = subjects.reduce((sum, s) => sum + (s.actualTeachingPeriodsRemaining || 0), 0);
  const totalHours = Math.round(subjects.reduce((sum, s) => sum + (s.estimatedSyllabusHours || 0), 0) * 10) / 10;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-bg open';
  backdrop.id = 'syllabus-coverage-modal';

  backdrop.innerHTML = `
    <div class="modal modal-lg" style="max-width:760px">
      <div class="modal-hd">
        <div>
          <div class="modal-eyebrow" style="color:var(--gM,#388e3c)">ACADEMIC CALENDAR PLANNING HORIZON</div>
          <h2 class="modal-title"><re-icon icon="book-open"></re-icon> Teaching Periods &amp; Syllabus Coverage</h2>
          <div class="modal-sub">
            Class: <b>${esc(state.filterSection || 'Current Section')}</b> · <b>${workingDays}</b> Instructional Days Remaining (~<b>${weeks}</b> Teaching Weeks)
          </div>
        </div>
        <button type="button" class="modal-close" id="close-coverage-modal">×</button>
      </div>

      <div class="modal-body" style="padding:10px 0 16px">
        <!-- KPI summary -->
        <div style="display:grid;grid-template-columns:repeat(4, 1fr);gap:10px;margin-bottom:14px">
          <div class="publish-impact-card">
            <div class="publish-impact-val">${workingDays}</div>
            <div class="publish-impact-lbl">Working Days</div>
          </div>
          <div class="publish-impact-card">
            <div class="publish-impact-val">~${weeks}</div>
            <div class="publish-impact-lbl">Weeks Remaining</div>
          </div>
          <div class="publish-impact-card green">
            <div class="publish-impact-val" style="color:#16a34a">${totalPeriods}</div>
            <div class="publish-impact-lbl">Total Periods</div>
          </div>
          <div class="publish-impact-card amber">
            <div class="publish-impact-val" style="color:#d97706">${totalHours}h</div>
            <div class="publish-impact-lbl">Instruction Hours</div>
          </div>
        </div>

        <!-- Subject breakdown table -->
        <div style="border:1px solid var(--br);border-radius:10px;overflow:hidden;margin-bottom:14px">
          <table class="table" style="font-size:12px;margin:0">
            <thead>
              <tr>
                <th>Subject Name</th>
                <th>Periods / Wk</th>
                <th>Est. Syllabus Hours</th>
                <th>Faculty Assigned</th>
              </tr>
            </thead>
            <tbody>
              ${subjects.length ? subjects.map(s => `<tr>
                <td>
                  <b>${esc(s.subject)}</b>
                  <span class="pill ${isLabSubject(s) ? 'warn' : ''}" style="margin-left:6px;font-size:10px">${isLabSubject(s) ? 'Lab' : 'Theory'}</span>
                </td>
                <td><span style="font-family:'DM Mono',monospace;font-weight:700">${s.periodsPerWeek} / wk</span></td>
                <td><span style="font-family:'DM Mono',monospace;font-weight:600;color:var(--td)">${s.estimatedSyllabusHours} hrs</span></td>
                <td style="color:var(--tmu);font-size:11.5px"><re-icon icon="user"></re-icon> ${esc(s.teacher || 'Unassigned')}</td>
              </tr>`).join('') : `<tr><td colspan="4" style="text-align:center;padding:24px;color:var(--tmu)">No subjects allocated in current schedule.</td></tr>`}
            </tbody>
          </table>
        </div>

        <!-- Upcoming Holidays & Working Saturdays -->
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
          <div style="padding:10px 14px;background:var(--gP);border:1px solid var(--br);border-radius:10px">
            <div style="font-size:11.5px;font-weight:700;color:#b91c1c;text-transform:uppercase;margin-bottom:6px">
              <re-icon icon="tree"></re-icon> Upcoming Holidays (${hols.length})
            </div>
            <div style="display:flex;flex-direction:column;gap:4px;max-height:100px;overflow-y:auto">
              ${hols.length ? hols.map(h => `
                <div style="font-size:11.5px;color:var(--td);display:flex;justify-content:space-between">
                  <span>${esc(h.name)}</span>
                  <span style="font-family:'DM Mono',monospace;color:var(--tmu)">${esc(h.date)}</span>
                </div>
              `).join('') : '<span style="font-size:11px;color:var(--tmu)">No holidays in current window.</span>'}
            </div>
          </div>

          <div style="padding:10px 14px;background:var(--gP);border:1px solid var(--br);border-radius:10px">
            <div style="font-size:11.5px;font-weight:700;color:#b45309;text-transform:uppercase;margin-bottom:6px">
              <re-icon icon="package"></re-icon> Instructional Saturdays (${sats.length})
            </div>
            <div style="display:flex;flex-direction:column;gap:4px;max-height:100px;overflow-y:auto">
              ${sats.length ? sats.map(s => `
                <div style="font-size:11.5px;color:var(--td);display:flex;justify-content:space-between">
                  <span>${esc(s.note)}</span>
                  <span style="font-family:'DM Mono',monospace;color:var(--tmu)">${esc(s.date)}</span>
                </div>
              `).join('') : '<span style="font-size:11px;color:var(--tmu)">No working Saturdays scheduled.</span>'}
            </div>
          </div>
        </div>
      </div>

      <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px">
        <button type="button" class="btn-pri" id="dismiss-coverage-modal">Close</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const closeModal = () => {
    backdrop.classList.remove('open');
    setTimeout(() => backdrop.remove(), 150);
  };

  backdrop.querySelector('#close-coverage-modal')?.addEventListener('click', closeModal);
  backdrop.querySelector('#dismiss-coverage-modal')?.addEventListener('click', closeModal);
}

// ── Teaching Periods & Syllabus Coverage (Inline Down to Timetable Matrix) ──

function renderTeachingPeriodsCoverage(entries = null, readOnly = false) {
  const currentSection = state.filterSection || '';
  const pool = entries || (typeof activeEntries === 'function' ? activeEntries() : getRawActiveEntries());
  const currentEntries = pool.filter(e => !currentSection || e.section === currentSection);

  const currentClass = (_masterData.classes || []).find(c => c.name === currentSection || String(c._id) === String(getSelectedClassId()));
  const classIdStr = currentClass ? String(currentClass._id) : String(getSelectedClassId() || '');
  if (classIdStr && !Array.isArray(_masterData.assignmentsByClass?.[classIdStr])) {
    ensureClassAssignmentsLoaded(classIdStr).then(asgns => {
      if (asgns && asgns.length && document.getElementById('teaching-periods-coverage-section')) render();
    }).catch(() => {});
  }
  const classAssignments = (classIdStr && _masterData.assignmentsByClass?.[classIdStr]) || [];
  const homeRoomObj = currentClass?.roomId ? resolveMasterRoom({ roomId: currentClass.roomId }) : null;
  const homeRoomName = homeRoomObj ? (homeRoomObj.hallNo || homeRoomObj.name || '') : '';
  const firstAvailLabRoom = (_masterData.rooms || []).find(r => (!r.status || r.status === 'Available') && (r.type === 'Lab' || /lab/i.test(r.name || '')));
  const defaultLabRoomName = firstAvailLabRoom ? (firstAvailLabRoom.hallNo || firstAvailLabRoom.name || '') : '';

  const cal = state.academicCalendar;
  const workingDays = cal?.workingDaysCount || 0;
  const weeks = cal?.teachingWeeksRemaining || (workingDays ? Math.max(1, Math.round(workingDays / 5)) : 16);
  const displayWorkingDays = workingDays || (weeks * 5);

  // Merge curriculum subjects: SemesterSubjectSet + class Assignments + placed grid slots + academicCalendar fallback
  const map = new Map();
  const ensureCurriculumRec = (subjRef, extra = {}) => {
    const sDoc = resolveMasterSubject(subjRef);
    const subjLabel = sDoc ? formatSubjectDisplay(sDoc.name || sDoc.code) : String(subjRef?.subject || subjRef?.name || subjRef?.code || '').trim();
    if (!subjLabel) return null;
    const key = sDoc ? String(sDoc._id) : subjLabel.toLowerCase();
    if (!map.has(key)) {
      const blendEnabled = typeof isBlendFeatureEnabled === 'function' ? isBlendFeatureEnabled() : true;
      const entryIsLab = Boolean(sDoc ? (sDoc.type === 'Lab' || sDoc.component === 'lab' || isLabSubject(sDoc)) : isLabSubject(subjRef));
      const isSeparateLabDoc = Boolean(sDoc && (sDoc.type === 'Lab' || sDoc.component === 'lab'));
      const isBlend = blendEnabled && Boolean(sDoc?.isBlend) && !isSeparateLabDoc;
      map.set(key, {
        key,
        subject: sDoc ? (sDoc.name || subjLabel) : subjLabel,
        displayLabel: subjLabel,
        subjectId: sDoc ? String(sDoc._id) : (subjRef?.subjectId ? String(subjRef.subjectId) : ''),
        sDoc: sDoc || null,
        isLab: !isBlend && entryIsLab,
        isBlend,
        teacher: extra.teacher || '',
        teacherId: extra.teacherId || '',
        blendTheoryTeacher: extra.blendTheoryTeacher || '',
        blendTheoryTeacherId: extra.blendTheoryTeacherId || '',
        blendLabTeacher: extra.blendLabTeacher || '',
        blendLabTeacherId: extra.blendLabTeacherId || '',
        room: extra.room || '',
        periodsPerWeek: 0,
        theoryPlaced: 0,
        labPlaced: 0,
        hasDouble: false,
        setMin: extra.setMin,
        setTarget: extra.setTarget,
        setMax: extra.setMax,
        slots: []
      });
    }
    return map.get(key);
  };

  // 1) Curriculum from active SemesterSubjectSet for this class
  const matchingSemSets = (_masterData.semesterSets || []).filter(set => {
    const cIds = Array.isArray(set.classIds) ? set.classIds.map(c => String(c._id || c)) : [];
    if (classIdStr && cIds.includes(classIdStr)) return true;
    const setDept = String(set.deptId?._id || set.deptId || '');
    const clsDept = String(currentClass?.deptId?._id || currentClass?.deptId || '');
    return clsDept && setDept === clsDept && currentClass?.year && String(set.year) === String(currentClass.year);
  });
  matchingSemSets.forEach(set => {
    const overrides = (set.perClassOverrides || []).filter(o => String(o.classId?._id || o.classId) === classIdStr);
    (set.subjects || []).forEach(ss => {
      if (!ss || !ss.subjectId) return;
      const ov = overrides.find(o => String(o.subjectId?._id || o.subjectId) === String(ss.subjectId._id || ss.subjectId));
      const rec = ensureCurriculumRec(ss.subjectId, {
        setMin: ov?.minPerWeek ?? ss.minPerWeek,
        setTarget: ov?.targetPerWeek ?? ss.targetPerWeek,
        setMax: ov?.maxPerWeek ?? ss.maxPerWeek
      });
      if (rec) {
        if (rec.setMin === undefined && ss.minPerWeek !== undefined) rec.setMin = ss.minPerWeek;
        if (rec.setTarget === undefined && ss.targetPerWeek !== undefined) rec.setTarget = ss.targetPerWeek;
        if (rec.setMax === undefined && ss.maxPerWeek !== undefined) rec.setMax = ss.maxPerWeek;
      }
    });
  });

  // 2) Class Assignments (gives default theory/lab teachers and halls)
  classAssignments.forEach(asgn => {
    if (!asgn || (!asgn.subjectId && !asgn.subjectName)) return;
    const rec = ensureCurriculumRec({ subjectId: asgn.subjectId, subject: asgn.subjectName });
    if (!rec) return;
    const isLabPart = /lab/i.test(asgn.part || '');
    if (rec.isBlend) {
      if (isLabPart && !rec.blendLabTeacher) {
        rec.blendLabTeacher = asgn.teacherName || '';
        rec.blendLabTeacherId = asgn.teacherId ? String(asgn.teacherId) : '';
      } else if (!isLabPart && !rec.blendTheoryTeacher) {
        rec.blendTheoryTeacher = asgn.teacherName || '';
        rec.blendTheoryTeacherId = asgn.teacherId ? String(asgn.teacherId) : '';
      }
    }
    if (!rec.teacher && asgn.teacherName) {
      rec.teacher = asgn.teacherName;
      rec.teacherId = asgn.teacherId ? String(asgn.teacherId) : '';
    }
    if (!rec.room && asgn.hallNo) rec.room = asgn.hallNo;
  });

  // 2b) GEN-8 Workspace draftAllocations fallback/overlay (e.g. AutoGen sandbox or re-staffed drafts)
  (state.devDraftAllocations || []).forEach(alloc => {
    if (!alloc || (alloc.classId && classIdStr && String(alloc.classId) !== classIdStr)) return;
    if (!alloc.subjectId && !alloc.subject) return;
    const rec = ensureCurriculumRec({ subjectId: alloc.subjectId, subject: alloc.subject });
    if (!rec) return;
    const isLabPart = String(alloc.part || '').toLowerCase() === 'lab';
    const tDoc = alloc.teacherId ? resolveMasterTeacher({ teacherId: alloc.teacherId }) : null;
    const rDoc = alloc.roomId ? resolveMasterRoom({ roomId: alloc.roomId }) : null;
    const tName = alloc.teacherName || tDoc?.fullName || tDoc?.name || '';
    const rName = alloc.room || rDoc?.hallNo || rDoc?.name || '';
    if (rec.isBlend) {
      if (isLabPart && tName && !rec.blendLabTeacher) {
        rec.blendLabTeacher = tName;
        rec.blendLabTeacherId = alloc.teacherId ? String(alloc.teacherId) : '';
      } else if (!isLabPart && tName && !rec.blendTheoryTeacher) {
        rec.blendTheoryTeacher = tName;
        rec.blendTheoryTeacherId = alloc.teacherId ? String(alloc.teacherId) : '';
      }
    } else if (tName && !rec.teacher) {
      rec.teacher = tName;
      rec.teacherId = alloc.teacherId ? String(alloc.teacherId) : '';
    }
    if (rName && !rec.room) rec.room = rName;
  });

  // 3) Placed entries in current class schedule (weekday slots count toward quota per TIM-8 / SAT-4)
  currentEntries.forEach(entry => {
    if (!entry || !entry.subject) return;
    if (entry.kind === 'activity' || entry.type === 'activity' || entry.activityId) return;
    const rec = ensureCurriculumRec(entry);
    if (!rec) return;
    const span = Number(entry.span || entry.duration || 1);
    const entryIsLab = entry.part === 'lab' || entry.kind === 'lab' || entry.type === 'Lab' || Boolean(entry.isLab);
    const isSat = String(entry.day || '').toLowerCase() === 'saturday';
    if (!isSat) {
      rec.periodsPerWeek += span;
      if (entryIsLab) rec.labPlaced += span;
      else rec.theoryPlaced += span;
    }
    if (!entryIsLab && (entry.kind === 'double' || span === 2)) rec.hasDouble = true;
    rec.slots.push(entry);
    if (entry.teacher) {
      if (rec.isBlend) {
        if (entryIsLab && !rec.blendLabTeacher) {
          rec.blendLabTeacher = entry.teacher;
          rec.blendLabTeacherId = entry.teacherId ? String(entry.teacherId) : '';
        } else if (!entryIsLab && !rec.blendTheoryTeacher) {
          rec.blendTheoryTeacher = entry.teacher;
          rec.blendTheoryTeacherId = entry.teacherId ? String(entry.teacherId) : '';
        }
      }
      if (!rec.teacher) {
        rec.teacher = entry.teacher;
        rec.teacherId = entry.teacherId ? String(entry.teacherId) : '';
      }
    }
    if (!rec.room && entry.room) rec.room = entry.room;
  });

  // 4) Academic calendar curriculum fallback if still missing
  if (state.academicCalendar?.subjects?.length) {
    state.academicCalendar.subjects.forEach(cs => {
      if (!cs.subject) return;
      const rec = ensureCurriculumRec(cs);
      if (rec) {
        if (cs.teacher && !rec.teacher) rec.teacher = cs.teacher;
        if (cs.room && !rec.room) rec.room = cs.room;
        if (cs.actualTeachingPeriodsRemaining !== undefined) rec.actualTeachingPeriodsRemaining = cs.actualTeachingPeriodsRemaining;
        if (cs.estimatedSyllabusHours !== undefined) rec.estimatedSyllabusHours = cs.estimatedSyllabusHours;
      }
    });
  }

  const rows = Array.from(map.values()).map(item => {
    const sDoc = item.sDoc;
    const min = typeof item.setMin === 'number' ? item.setMin : (typeof sDoc?.slotsMin === 'number' ? sDoc.slotsMin : (item.isLab ? 3 : 3));
    const target = typeof item.setTarget === 'number' ? item.setTarget : (typeof sDoc?.slotsTarget === 'number' ? sDoc.slotsTarget : (item.isBlend ? ((sDoc?.blendTheorySlots ?? 3) + (sDoc?.blendLabSlots ?? 3)) : (item.isLab ? 3 : 4)));
    const max = typeof item.setMax === 'number' ? item.setMax : (typeof sDoc?.slotsMax === 'number' ? sDoc.slotsMax : Math.max(target, item.isLab ? 3 : 6));
    const actualTeachingPeriodsRemaining = item.actualTeachingPeriodsRemaining !== undefined
      ? item.actualTeachingPeriodsRemaining
      : (item.periodsPerWeek * weeks);
    const estimatedSyllabusHours = item.estimatedSyllabusHours !== undefined
      ? item.estimatedSyllabusHours
      : Math.round(item.periodsPerWeek * weeks * 0.75 * 10) / 10;
    return {
      ...item,
      min,
      target,
      max,
      room: item.room || (item.isLab ? defaultLabRoomName : homeRoomName),
      actualTeachingPeriodsRemaining,
      estimatedSyllabusHours
    };
  });

  rows.sort((a, b) => {
    if (a.isLab !== b.isLab) return a.isLab ? 1 : -1;
    if (a.isBlend !== b.isBlend) return a.isBlend ? 1 : -1;
    return a.displayLabel.localeCompare(b.displayLabel);
  });

  const totalPeriods = rows.reduce((sum, r) => sum + (r.actualTeachingPeriodsRemaining || 0), 0);
  const totalHours = Math.round(rows.reduce((sum, r) => sum + (r.estimatedSyllabusHours || 0), 0) * 10) / 10;
  const totalWeekly = rows.reduce((sum, r) => sum + (r.periodsPerWeek || 0), 0);

  return `
    <div class="panel tt-coverage-panel" id="teaching-periods-coverage-section">
      <div class="panel-head">
        <div>
          <h2 style="display:flex;align-items:center;gap:8px;">
            <re-icon icon="book-open"></re-icon> Teaching Periods &amp; Curriculum Subject Tray
          </h2>
          <p>
            Curriculum quota &amp; allocation for <b>${esc(currentSection || 'Current Class')}</b>
            ${readOnly ? '<span class="pill" style="margin-left:8px;font-size:11px;">Read-Only Mode</span>' : '<span class="pill pri" style="margin-left:8px;font-size:11px;">Drag subjects onto grid to place · Swapping active</span>'}
          </p>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="pill pri" title="Total Weekly Periods Placed"><b>${totalWeekly}</b> Periods / Wk</span>
          <span class="pill" style="background:#e0f2fe;color:#0369a1;border-color:#bae6fd;" title="Syllabus Instructional Hours"><b>${totalHours}</b> Hours</span>
        </div>
      </div>

      <div class="panel-body">
        <div class="publish-impact-grid" style="grid-template-columns:repeat(4, 1fr);margin-bottom:16px;">
          <div class="publish-impact-card">
            <div class="publish-impact-val">${displayWorkingDays}</div>
            <div class="publish-impact-lbl">Working Days Remaining</div>
          </div>
          <div class="publish-impact-card">
            <div class="publish-impact-val">~${weeks}</div>
            <div class="publish-impact-lbl">Instructional Weeks</div>
          </div>
          <div class="publish-impact-card green">
            <div class="publish-impact-val" style="color:#16a34a">${totalPeriods}</div>
            <div class="publish-impact-lbl">Total Periods Remaining</div>
          </div>
          <div class="publish-impact-card amber">
            <div class="publish-impact-val" style="color:#d97706">${totalHours}h</div>
            <div class="publish-impact-lbl">Estimated Syllabus Hours</div>
          </div>
        </div>

        <div class="tt-coverage-table-wrap">
          <table class="table tt-coverage-table">
            <thead>
              <tr>
                <th>Curriculum Subject</th>
                <th>Assigned Faculty</th>
                <th>Weekly Coverage (Placed / Target)</th>
                <th>Est. Syllabus Hours</th>
                ${!readOnly ? '<th style="text-align:right;">Quick Drag / Swaps</th>' : ''}
              </tr>
            </thead>
            <tbody>
              ${rows.length ? rows.map(r => {
                const { target, periodsPerWeek: placed, isBlend, sDoc } = r;
                const defaultKind = r.isLab ? 'lab' : 'single';
                const defaultTeacher = isBlend ? (r.blendTheoryTeacher || r.teacher || '') : (r.teacher || '');
                const defaultTeacherId = isBlend ? (r.blendTheoryTeacherId || r.teacherId || '') : (r.teacherId || '');
                const canRowDrag = !readOnly;
                const bTheoryTarget = Number(sDoc?.blendTheorySlots ?? 3);
                const bLabTarget = Number(sDoc?.blendLabSlots ?? 3);

                const renderTrayRow = ({ label, part, dragKind, isLabRow, teacherName, teacherId, roomName, placedCount, targetCount, pillHtml }) => {
                  const rowHours = isBlend ? (Math.round(placedCount * weeks * 0.75 * 10) / 10) : r.estimatedSyllabusHours;
                  return `
                <tr class="tt-tray-subj-row"
                    draggable="${canRowDrag ? 'true' : 'false'}"
                    data-subject="${esc(label)}"
                    data-subject-id="${esc(r.subjectId)}"
                    data-teacher="${esc(teacherName || '')}"
                    data-teacher-id="${esc(teacherId || '')}"
                    data-room="${esc(roomName || '')}"
                    data-drag-kind="${esc(dragKind)}"
                    data-part="${esc(part)}"
                    data-placed="${placed}"
                    style="${canRowDrag ? 'cursor:grab;' : ''}"
                    title="${readOnly ? '' : `Drag to place ${isLabRow ? '3-period lab' : 'period'} on grid`}">
                  <td>
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <b>${esc(label)}</b>
                      ${pillHtml}
                    </div>
                  </td>
                  <td>
                    <span style="display:inline-flex;align-items:center;gap:5px;font-weight:500;color:var(--td);">
                      <re-icon icon="user" style="color:var(--tmu);"></re-icon>
                      ${esc(teacherName || 'Unassigned')}
                    </span>
                  </td>
                  <td>
                    <div style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <span class="subj-tray-counter">
                        ${placedCount} / ${targetCount}
                      </span>
                    </div>
                  </td>
                  <td>
                    <span style="font-family:'DM Mono',monospace;font-weight:700;color:var(--td);">${rowHours} hrs</span>
                  </td>
                  ${!readOnly ? `
                    <td style="text-align:right;">
                      <div style="display:inline-flex;align-items:center;gap:6px;justify-content:flex-end;flex-wrap:wrap;">
                        ${!isLabRow ? `
                          <span class="pill tt-tray-drag-chip" draggable="true"
                            data-subject="${esc(label)}" data-subject-id="${esc(r.subjectId)}"
                            data-teacher="${esc(teacherName || '')}" data-teacher-id="${esc(teacherId || '')}"
                            data-room="${esc(homeRoomName || roomName || '')}" data-drag-kind="double" data-part="${esc(part)}"
                            data-placed="${placed}"
                            style="cursor:grab;font-size:10.5px;" title="Drag 2-period Double onto grid">
                            +2P Double
                          </span>
                        ` : ''}
                        <button type="button" class="btn-out btn-sm btn-swap-subject"
                          data-subject="${esc(r.subject)}" data-teacher="${esc(teacherName || r.teacher || '')}"
                          title="Subject Swap: Keep ${esc(teacherName || r.teacher || 'staff')}, change subject">
                          <re-icon icon="refresh"></re-icon> Swap Subject
                        </button>
                        <button type="button" class="btn-out btn-sm btn-swap-teacher"
                          data-subject="${esc(r.subject)}" data-teacher="${esc(teacherName || r.teacher || '')}"
                          title="Teacher Swap: Keep ${esc(r.subject)}, change teacher">
                          <re-icon icon="user"></re-icon> Swap Teacher
                        </button>
                      </div>
                    </td>
                  ` : ''}
                </tr>`;
                };

                if (isBlend) {
                  const sCode = String(sDoc?.courseCode || sDoc?.code || '').toUpperCase();
                  const labId = sDoc?.labComponentId ? String(sDoc.labComponentId._id || sDoc.labComponentId) : '';
                  const hasSeparateLabInTray = rows.some(other => {
                    if (!other || other === r) return false;
                    if (!other.isLab && other.sDoc?.type !== 'Lab') return false;
                    if (labId && String(other.subjectId) === labId) return true;
                    const oCode = String(other.sDoc?.courseCode || other.sDoc?.code || '').toUpperCase();
                    return Boolean(sCode && oCode === sCode);
                  });

                  const theoryRowHtml = renderTrayRow({
                    label: r.displayLabel,
                    part: 'theory',
                    dragKind: 'single',
                    isLabRow: false,
                    teacherName: r.blendTheoryTeacher || r.teacher || '',
                    teacherId: r.blendTheoryTeacherId || r.teacherId || '',
                    roomName: homeRoomName || r.room || '',
                    placedCount: r.theoryPlaced,
                    targetCount: bTheoryTarget,
                    pillHtml: '<span class="pill" style="font-size:10px;padding:1px 5px;">Theory</span><span class="pill" style="font-size:10px;padding:1px 5px;background:#f3e8ff;color:#7e22ce;">Blend</span>'
                  });
                  if (hasSeparateLabInTray) return theoryRowHtml;

                  const labLabel = r.displayLabel.toLowerCase().includes('lab') ? r.displayLabel : `${r.displayLabel} Lab`;
                  const labRowHtml = renderTrayRow({
                    label: labLabel,
                    part: 'lab',
                    dragKind: 'lab',
                    isLabRow: true,
                    teacherName: r.blendLabTeacher || '',
                    teacherId: r.blendLabTeacherId || '',
                    roomName: defaultLabRoomName || r.room || '',
                    placedCount: r.labPlaced,
                    targetCount: bLabTarget,
                    pillHtml: '<span class="pill warn" style="font-size:10px;padding:1px 5px;">Lab (3P)</span><span class="pill" style="font-size:10px;padding:1px 5px;background:#f3e8ff;color:#7e22ce;">Blend</span>'
                  });
                  return theoryRowHtml + labRowHtml;
                }

                return renderTrayRow({
                  label: r.displayLabel,
                  part: r.isLab ? 'lab' : 'single',
                  dragKind: defaultKind,
                  isLabRow: r.isLab,
                  teacherName: defaultTeacher,
                  teacherId: defaultTeacherId,
                  roomName: r.room || '',
                  placedCount: placed,
                  targetCount: target,
                  pillHtml: `<span class="pill ${r.isLab ? 'warn' : ''}" style="font-size:10px;padding:1px 5px;">${r.isLab ? 'Lab' : 'Theory'}</span>`
                });
              }).join('') : `
                <tr>
                  <td colspan="${readOnly ? 4 : 5}" style="text-align:center;padding:28px 16px;color:var(--tmu);">
                    <div style="display:flex;flex-direction:column;align-items:center;gap:6px;">
                      <span style="font-size:24px"><re-icon icon="book-open"></re-icon></span>
                      <b style="color:var(--td);font-size:13px;">No curriculum subjects configured for ${esc(currentSection || 'this class')}.</b>
                      <span style="font-size:12px;">${readOnly ? 'No published teaching allocations found.' : 'Add subjects in the Semester Set / Assignments or add slots directly.'}</span>
                    </div>
                  </td>
                </tr>
              `}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

// ── Slot Click Subject Coverage & Teaching Periods Popup Module ──

function openSubjectCoverageSlotModal(entry) {
  if (!entry || !entry.subject) return;

  const currentSection = entry.section || state.filterSection || '';
  const subjectName = String(entry.subject).trim();
  const teacherName = String(entry.teacher || '').trim();
  const formattedSubject = formatSubjectDisplay(subjectName);
  const masterSubj = resolveMasterSubject(entry);

  // Pool active entries for this section
  const pool = (typeof getRawActiveEntries === 'function' ? getRawActiveEntries() : (state.entries || [])).filter(e =>
    !currentSection || e.section === currentSection
  );
  const sameSubjectSlots = pool.filter(e => {
    if (entry.subjectId && e.subjectId && String(e.subjectId) === String(entry.subjectId)) return true;
    return String(e.subject || '').trim() === subjectName;
  });
  const clickedIsLab = isSlotLabPart(entry);
  const blendOn = typeof isBlendFeatureEnabled === 'function' ? isBlendFeatureEnabled() : true;
  const hasSplitParts = blendOn && (Boolean(masterSubj?.isBlend) || (
    sameSubjectSlots.some(s => isSlotLabPart(s)) && sameSubjectSlots.some(s => !isSlotLabPart(s))
  ));

  let subjectSlots = hasSplitParts
    ? sameSubjectSlots.filter(s => isSlotLabPart(s) === clickedIsLab)
    : sameSubjectSlots;
  if (!subjectSlots.length) subjectSlots = [entry];

  const dayOrder = { Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6, Sunday: 7 };
  subjectSlots.sort((a, b) => {
    const da = dayOrder[a.day] || 99;
    const db = dayOrder[b.day] || 99;
    if (da !== db) return da - db;
    const pa = parseInt(String(a.period || '').replace(/\D/g, ''), 10) || 0;
    const pb = parseInt(String(b.period || '').replace(/\D/g, ''), 10) || 0;
    return pa - pb;
  });

  const isLab = hasSplitParts
    ? clickedIsLab
    : (clickedIsLab || isLabSubject(entry, subjectName) || subjectSlots.some(s => isLabSubject(s)));
  const partFilter = hasSplitParts ? (isLab ? 'lab' : 'theory') : null;
  const partBadgeText = hasSplitParts
    ? (isLab ? 'Laboratory / Practical · Blend Lab Part' : 'Theory Course · Blend Theory Part')
    : (isLab ? 'Laboratory / Practical' : 'Theory Course');
  const partHeadingSuffix = hasSplitParts ? (isLab ? ' (Lab Part)' : ' (Theory Part)') : '';

  const allTeachers = Array.from(new Set(subjectSlots.map(s => s.teacher).filter(Boolean)));
  const displayTeacher = allTeachers.length ? allTeachers.join(', ') : (teacherName || 'Unassigned');

  const weeklyLoad = subjectSlots.reduce((sum, s) => sum + Number(s.span || s.duration || 1), 0);
  const cal = state.academicCalendar;
  const workingDays = cal?.workingDaysCount || 0;
  const weeks = cal?.teachingWeeksRemaining || (workingDays ? Math.max(1, Math.round(workingDays / 5)) : 16);
  const displayWorkingDays = workingDays || (weeks * 5);
  const totalSyllabusHours = Math.round(weeklyLoad * weeks * 0.75 * 10) / 10;
  const weeklyHours = Math.round(weeklyLoad * 0.75 * 10) / 10;

  const isDev = state.env === 'development' && state.draftTemplateStatus !== 'pending_approval';

  let currentSelectedSlot = entry;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-bg open';
  backdrop.id = 'subject-coverage-slot-modal';

  backdrop.innerHTML = `
    <div class="modal modal-lg" style="max-width:680px;">
      <div class="modal-hd">
        <div>
          <div class="modal-eyebrow" style="color:var(--gM,#388e3c);font-weight:700;font-size:11px;letter-spacing:0.5px;display:flex;align-items:center;gap:6px;font-family:'Poppins',sans-serif;">
            <span>TEACHING ALLOCATION &amp; SYLLABUS COVERAGE</span>
            ${isDev ? '<span class="pill pri" style="font-size:10px;padding:1px 6px;">Development Mode</span>' : '<span class="pill" style="font-size:10px;padding:1px 6px;background:#e0f2fe;color:#0369a1;border-color:#bae6fd;">Live Production</span>'}
          </div>
          <h2 class="modal-title" style="display:flex;align-items:center;gap:8px;font-size:18px;margin-top:2px;font-family:'Poppins',sans-serif;">
            <re-icon icon="book-open"></re-icon> <span>${esc(formattedSubject)}</span>
            <span class="pill ${isLab ? 'warn' : ''}" style="font-size:10.5px;padding:2px 7px;font-family:'Poppins',sans-serif;">${esc(partBadgeText)}</span>
          </h2>
          <div class="modal-sub" style="font-size:12.5px;color:var(--tmu);margin-top:2px;">
            Class: <b>${esc(currentSection || 'Current Class')}</b> · Faculty: <b style="color:var(--td);">${esc(displayTeacher)}</b>
          </div>
        </div>
        <button type="button" class="modal-close" id="close-subj-coverage-slot-modal">×</button>
      </div>

      <div class="modal-body" style="padding:14px 0 16px;">
        <!-- KPI Cards -->
        <div class="publish-impact-grid" style="grid-template-columns:repeat(4, 1fr);margin-bottom:14px;">
          <div class="publish-impact-card">
            <div class="publish-impact-val">${weeklyLoad} / wk</div>
            <div class="publish-impact-lbl">Weekly Load</div>
          </div>
          <div class="publish-impact-card amber">
            <div class="publish-impact-val" style="color:#d97706">${totalSyllabusHours}h</div>
            <div class="publish-impact-lbl">Est. Syllabus Hours</div>
          </div>
          <div class="publish-impact-card">
            <div class="publish-impact-val">~${weeks}</div>
            <div class="publish-impact-lbl">Teaching Weeks</div>
          </div>
          <div class="publish-impact-card green">
            <div class="publish-impact-val" style="color:#16a34a">${displayWorkingDays}</div>
            <div class="publish-impact-lbl">Working Days</div>
          </div>
        </div>

        <!-- Scheduled Weekly Slots for this subject -->
        <div style="border:1px solid var(--br);border-radius:10px;overflow:hidden;background:var(--surface,#fff);">
          <div style="background:var(--gP,#f4f7f4);padding:8px 14px;border-bottom:1px solid var(--br);display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:700;color:var(--td);">
            <span style="display:flex;align-items:center;gap:6px;">
              <re-icon icon="calendar"></re-icon> Scheduled Class Slots for ${esc(formattedSubject)}${esc(partHeadingSuffix)} (${subjectSlots.length})
            </span>
            <span style="font-size:11px;font-weight:600;color:var(--tmu);font-family:'DM Mono',monospace;">${weeklyLoad} periods (${weeklyHours} hrs/wk)</span>
          </div>
          <div style="padding:10px;display:grid;grid-template-columns:1fr 1fr;gap:8px;max-height:170px;overflow-y:auto;" id="scheduled-slots-list-grid">
            ${subjectSlots.map((s, idx) => {
              const isSelected = String(s.id || s._id) === String(entry.id || entry._id) || (s.day === entry.day && s.period === entry.period);
              return `
                <div class="subj-coverage-slot-card ${isSelected ? 'selected' : ''}" data-slot-idx="${idx}"
                  style="display:flex;align-items:center;gap:8px;padding:8px 12px;border:1.5px solid ${isSelected ? 'var(--gM,#388e3c)' : 'var(--br)'};background:${isSelected ? 'rgba(46,125,50,0.06)' : 'var(--surface,#fff)'};border-radius:8px;font-size:12px;cursor:pointer;user-select:none;transition:border-color 0.15s, background-color 0.15s;">
                  <div style="flex:1;min-width:0;">
                    <div style="font-weight:700;color:var(--gD,#1b5e20);display:flex;align-items:center;gap:6px;">
                      ${esc(s.day)} <span class="pill pri" style="font-size:10px;padding:1px 5px;">${esc(s.period)}</span>
                      <span class="pill selected-slot-tag" style="font-size:9.5px;padding:1px 5px;background:var(--gM,#2e7d32);color:#fff;border:none;${isSelected ? '' : 'display:none;'}">Selected Slot</span>
                    </div>
                    <div style="font-size:11px;color:var(--tmu);margin-top:2px;">
                      ${esc(timeFor(s.period))} · Room: <b>${esc(s.room || 'TBD')}</b>
                    </div>
                  </div>
                  ${isDev ? `
                    <button type="button" class="btn-out btn-slot-card-edit" data-slot-idx="${idx}"
                      title="Edit this slot (${esc(s.day)} ${esc(s.period)})" style="padding:4px 8px;font-size:11px;font-weight:600;display:flex;align-items:center;gap:4px;flex-shrink:0;">
                      <re-icon icon="edit" size="12"></re-icon> Edit
                    </button>
                  ` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>

        ${isDev ? `
          <!-- Development Mode: Interactive Swap Controls -->
          <div style="background:#f8faf8;border:1.5px solid var(--br);border-radius:10px;padding:12px 14px;margin-top:14px;">
            <div style="font-size:12px;font-weight:700;color:var(--td);margin-bottom:8px;display:flex;align-items:center;gap:6px;">
              <re-icon icon="refresh" style="color:var(--gM,#2e7d32);"></re-icon> Interactive Swap Options (Development Mode):
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn-out btn-swap-subject" id="slot-modal-swap-subj-btn"
                data-subject="${esc(entry.subject)}" data-teacher="${esc(entry.teacher || '')}"
                title="Keep ${esc(displayTeacher)}, change subject" style="padding:7px 14px;font-size:12px;font-weight:700;">
                <re-icon icon="refresh"></re-icon> Swap Subject
              </button>
              <button type="button" class="btn-out btn-swap-teacher" id="slot-modal-swap-teacher-btn"
                data-subject="${esc(entry.subject)}" data-teacher="${esc(entry.teacher || '')}"
                title="Keep ${esc(formattedSubject)}, change teacher" style="padding:7px 14px;font-size:12px;font-weight:700;">
                <re-icon icon="user"></re-icon> Swap Teacher
              </button>
              <button type="button" class="btn-out" id="slot-modal-edit-entry-btn"
                title="Open detailed slot edit form" style="margin-left:auto;padding:7px 14px;font-size:12px;font-weight:600;">
                <re-icon icon="edit"></re-icon> <span id="slot-modal-edit-entry-label">Edit Slot Directly</span>
              </button>
            </div>
          </div>
        ` : `
          <!-- Production Mode: Hours Information Banner -->
          <div style="background:var(--gP,#f4f7f4);border:1px solid var(--br);border-radius:10px;padding:12px 14px;margin-top:14px;font-size:12px;color:var(--td);display:flex;align-items:center;gap:8px;">
            <re-icon icon="info-circle" style="color:var(--gM,#388e3c);font-size:16px;flex-shrink:0;"></re-icon>
            <span><b>Production Schedule (Read-Only):</b> Estimated <b>${totalSyllabusHours} total syllabus hours</b> (${weeklyHours} hrs/week) allocated for <b>${esc(formattedSubject)}</b>. Production timetable is read-only.</span>
          </div>
        `}
      </div>

      <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px;border-top:1px solid var(--br);padding-top:14px;">
        <button type="button" class="btn-pri" id="dismiss-subj-coverage-slot-modal" style="padding:7px 18px;">Close</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const closeModal = () => {
    backdrop.classList.remove('open');
    setTimeout(() => backdrop.remove(), 150);
  };

  const executeEditSlot = (targetSlot) => {
    const slotToEdit = targetSlot || currentSelectedSlot || entry;
    // Immediately remove subject coverage popup to avoid DOM overlay obstruction
    backdrop.classList.remove('open');
    backdrop.remove();
    // Open the standard EAMS slot entry modal pre-populated with slot's data
    openEntryModal(slotToEdit);
  };

  backdrop.querySelector('#close-subj-coverage-slot-modal')?.addEventListener('click', closeModal);
  backdrop.querySelector('#dismiss-subj-coverage-slot-modal')?.addEventListener('click', closeModal);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) closeModal(); });

  // Interactive slot selection & edit triggers in development mode
  if (isDev) {
    backdrop.querySelectorAll('.subj-coverage-slot-card').forEach(card => {
      card.addEventListener('click', (e) => {
        const idx = parseInt(card.dataset.slotIdx, 10);
        if (!isNaN(idx) && subjectSlots[idx]) {
          currentSelectedSlot = subjectSlots[idx];
          // If clicked directly on the card's edit button
          if (e.target.closest('.btn-slot-card-edit')) {
            e.preventDefault();
            e.stopPropagation();
            executeEditSlot(currentSelectedSlot);
            return;
          }
          // Update selected visual highlight
          backdrop.querySelectorAll('.subj-coverage-slot-card').forEach(c => {
            c.classList.remove('selected');
            c.style.borderColor = 'var(--br)';
            c.style.background = 'var(--surface,#fff)';
            const tag = c.querySelector('.selected-slot-tag');
            if (tag) tag.style.display = 'none';
          });
          card.classList.add('selected');
          card.style.borderColor = 'var(--gM,#388e3c)';
          card.style.background = 'rgba(46,125,50,0.06)';
          const activeTag = card.querySelector('.selected-slot-tag');
          if (activeTag) activeTag.style.display = 'inline-block';

          // Update bottom button label
          const editLbl = backdrop.querySelector('#slot-modal-edit-entry-label');
          if (editLbl) {
            editLbl.textContent = `Edit Slot Directly (${currentSelectedSlot.day} ${currentSelectedSlot.period})`;
          }
        }
      });

      card.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const idx = parseInt(card.dataset.slotIdx, 10);
        if (!isNaN(idx) && subjectSlots[idx]) {
          executeEditSlot(subjectSlots[idx]);
        }
      });
    });

    backdrop.querySelector('#slot-modal-swap-subj-btn')?.addEventListener('click', () => {
      closeModal();
      openSubjectOnlySwapModal(currentSelectedSlot.subject, currentSelectedSlot.teacher, partFilter);
    });

    backdrop.querySelector('#slot-modal-swap-teacher-btn')?.addEventListener('click', () => {
      closeModal();
      openTeacherOnlySwapModal(currentSelectedSlot.subject, currentSelectedSlot.teacher, partFilter);
    });

    backdrop.querySelector('#slot-modal-edit-entry-btn')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      executeEditSlot(currentSelectedSlot);
    });
  }
}
window.openSubjectCoverageSlotModal = openSubjectCoverageSlotModal;

// ── Development Mode Swap Controllers ──

function openSubjectOnlySwapModal(currentSubject, currentTeacher, partFilter = null) {
  if (isReadOnlyMode()) {
    return notify('Subject swapping is only available in Development mode.', 'info');
  }

  const currentSection = state.filterSection;
  const slots = (state.entries || []).filter(e =>
    (!currentSection || e.section === currentSection) &&
    e.subject === currentSubject &&
    (!currentTeacher || e.teacher === currentTeacher) &&
    (!partFilter || (partFilter === 'lab' ? isSlotLabPart(e) : !isSlotLabPart(e)))
  );

  if (!slots.length) {
    return notify(`No active draft slots found for "${currentSubject}" in ${currentSection || 'current section'}.`, 'warn');
  }

  // Get available subjects for class/department
  const currentClass = (_masterData.classes || []).find(c => c.name === currentSection || String(c._id) === String(currentSection));
  const cDept = currentClass && currentClass.deptId ? String(currentClass.deptId?._id || currentClass.deptId) : '';
  const allSubjs = _masterData.subjects || [];
  let availableSubjects = [];
  if (cDept) {
    const deptMatches = allSubjs.filter(s => String(s.deptId?._id || s.deptId) === cDept);
    const otherMatches = allSubjs.filter(s => String(s.deptId?._id || s.deptId) !== cDept);
    availableSubjects = deptMatches.concat(otherMatches);
  } else {
    availableSubjects = allSubjs.slice();
  }
  if (!availableSubjects.length && SUBJECTS.length) {
    availableSubjects = SUBJECTS.map(name => ({ name }));
  }

  // Also include academic calendar subjects if any
  const knownNames = new Set(availableSubjects.map(s => s.name));
  (state.academicCalendar?.subjects || []).forEach(cs => {
    if (cs.subject && !knownNames.has(cs.subject)) {
      availableSubjects.push({ name: cs.subject, isLab: cs.isLab });
      knownNames.add(cs.subject);
    }
  });

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-bg open';
  backdrop.id = 'subject-swap-modal';

  backdrop.innerHTML = `
    <div class="modal modal-lg" style="max-width:780px;width:95%;">
      <div class="modal-hd">
        <div>
          <div class="modal-eyebrow" style="color:var(--gD,#1b5e20);font-weight:700;font-size:11px;letter-spacing:0.5px;">DEVELOPMENT · SUBJECT-ONLY SWAP</div>
          <h2 class="modal-title" style="display:flex;align-items:center;gap:8px;font-size:18px;color:var(--td,#1a2e1a);">
            <re-icon icon="refresh" style="color:var(--gM,#2e7d32);"></re-icon> Swap Subject (Same Staff)
          </h2>
          <div class="modal-sub" style="font-size:12.5px;color:var(--tmu);margin-top:2px;">
            Class: <b>${esc(currentSection || 'Current Class')}</b> · Faculty: <b style="color:var(--td);">${esc(currentTeacher || 'Assigned Staff')}</b>
          </div>
        </div>
        <button type="button" class="modal-close" id="close-subj-swap-modal">×</button>
      </div>

      <div class="modal-body" style="padding:14px 0 16px;">
        <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:12px 14px;margin-bottom:14px;font-size:12.5px;color:#166534;line-height:1.5;">
          <b><re-icon icon="info-circle" style="color:#16a34a;"></re-icon> Subject-Only Swap Rule:</b> The faculty member (<b>${esc(currentTeacher || 'Faculty')}</b>) remains assigned to the scheduled time slots. Only the subject curriculum mapping will be changed.
        </div>

        <div style="margin-bottom:14px;">
          <label style="display:block;font-size:12px;font-weight:700;color:var(--td);margin-bottom:6px;">
            Select New Subject <span style="color:#dc2626;">*</span>
          </label>
          <select id="swap-new-subject-select" style="display:none;">
            <option value="">-- Choose replacement subject --</option>
            ${availableSubjects.map(s => {
              const sName = s.name || s;
              const isCurr = sName === currentSubject;
              const label = `${s.code ? s.code + ' — ' : ''}${sName}${s.isLab ? ' (Lab)' : ''}${isCurr ? ' (Current)' : ''}`;
              return `<option value="${esc(sName)}" ${isCurr ? 'disabled' : ''}>${esc(label)}</option>`;
            }).join('')}
          </select>

          <!-- Searchable Filter Dropdown Component -->
          <div class="dropdown-filter" id="swap-subject-dropdown-wrap" style="width:100% !important;min-width:100% !important;max-width:100% !important;">
            <button type="button" class="dropdown-filter-trigger tt-dropdown-trigger" id="swap-subject-dropdown-trigger" aria-haspopup="listbox" aria-expanded="false" title="Click to search and choose replacement subject" style="width:100% !important;max-width:100% !important;">
              <div class="dropdown-filter-trigger-left tt-dropdown-trigger-left">
                <span class="dropdown-filter-trigger-icon tt-dropdown-trigger-icon"><re-icon icon="book-open"></re-icon></span>
                <span class="dropdown-filter-trigger-text tt-dropdown-trigger-text" id="swap-subject-selected-label">-- Choose replacement subject --</span>
              </div>
              <div class="dropdown-filter-trigger-right tt-dropdown-trigger-right">
                <span class="dropdown-filter-trigger-badge tt-dropdown-trigger-badge" id="swap-subject-selected-badge" style="display:none;"></span>
                <span class="dropdown-filter-trigger-arrow tt-dropdown-trigger-arrow">▾</span>
              </div>
            </button>

            <div class="dropdown-filter-menu tt-dropdown-menu" id="swap-subject-dropdown-menu" style="display:none;width:100% !important;min-width:100% !important;max-width:100% !important;" role="listbox">
              <div class="dropdown-filter-search-box tt-dropdown-search-box">
                <span class="dropdown-filter-search-icon tt-dropdown-search-icon"><re-icon icon="search"></re-icon></span>
                <input type="text" class="dropdown-filter-search-input tt-dropdown-search-input" id="swap-subject-search-input" placeholder="Search subject by name, code…" autocomplete="off" spellcheck="false">
                <button type="button" class="dropdown-filter-search-clear tt-dropdown-search-clear" id="swap-subject-search-clear" style="display:none;" title="Clear search">✕</button>
              </div>

              <div class="dropdown-filter-header tt-dropdown-menu-header">
                <span id="swap-subject-count-text">Available Subjects (${availableSubjects.length})</span>
                <span class="dropdown-filter-header-hint tt-dropdown-menu-header-hint">Type to filter · Click to select</span>
              </div>

              <div class="dropdown-filter-list tt-dropdown-list" id="swap-subject-options-list">
                ${availableSubjects.map(s => {
                  const sName = s.name || s;
                  const isCurr = sName === currentSubject;
                  const code = s.code || '';
                  const isLab = Boolean(s.isLab || s.type === 'Lab');
                  const searchStr = `${code} ${sName} ${isLab ? 'lab' : 'theory'}`.toLowerCase();
                  return `
                    <div class="dropdown-filter-item tt-dropdown-item ${isCurr ? 'disabled' : ''}" data-value="${esc(sName)}" data-code="${esc(code)}" data-search="${esc(searchStr)}" role="option" aria-disabled="${isCurr ? 'true' : 'false'}" style="${isCurr ? 'opacity:0.55;cursor:not-allowed;' : ''}">
                      <div class="dropdown-filter-item-left tt-dropdown-item-left">
                        <span class="dropdown-filter-item-dot tt-dropdown-item-dot"></span>
                        <span style="color:var(--gM,#2e7d32);font-size:13px;flex-shrink:0;"><re-icon icon="book-open"></re-icon></span>
                        <span class="dropdown-filter-item-text tt-dropdown-item-text">${esc(sName)}</span>
                      </div>
                      <div class="dropdown-filter-item-right tt-dropdown-item-right">
                        ${code ? `<span class="dropdown-filter-badge tt-dropdown-item-badge">${esc(code)}</span>` : ''}
                        ${isLab ? `<span style="font-size:9.5px;color:#92400e;background:#fef3c7;border:1px solid #fde68a;font-weight:700;padding:1px 5px;border-radius:4px;">Lab</span>` : ''}
                        ${isCurr ? `<span style="font-size:10px;color:var(--tmu);font-weight:600;background:#f1f5f9;padding:2px 6px;border-radius:4px;">Current</span>` : ''}
                        <span class="dropdown-filter-check tt-dropdown-item-check" style="display:none;"><re-icon icon="check"></re-icon></span>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>

              <div class="dropdown-filter-empty tt-dropdown-empty" id="swap-subject-dropdown-empty" style="display:none;">
                <span class="dropdown-filter-empty-icon tt-dropdown-empty-icon"><re-icon icon="search"></re-icon></span>
                <div style="font-weight:700;color:var(--td);">No matching subjects found</div>
                <div style="font-size:11px;color:var(--tmu);">Try a different keyword or code</div>
              </div>
            </div>
          </div>
        </div>

        <div id="subj-swap-exchange-container" style="display:none;margin-bottom:14px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:12px 14px;">
          <div id="subj-swap-exchange-msg" style="font-size:12px;color:#166534;margin-bottom:8px;"></div>
          <div style="display:flex;flex-direction:column;gap:6px;font-size:12px;color:#14532d;">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="radio" name="subj-swap-mode" value="reassign" checked style="accent-color:var(--gD,#1b5e20);cursor:pointer;" />
              <span><b>Reassign selected slots only:</b> Keep existing faculty on other slots.</span>
            </label>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
              <input type="radio" name="subj-swap-mode" value="exchange" style="accent-color:var(--gD,#1b5e20);cursor:pointer;" />
              <span><b>Reciprocal Swap:</b> Exchange subjects between both faculty members.</span>
            </label>
          </div>
        </div>

        <div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
            <label style="font-size:12px;font-weight:700;color:var(--td);">
              Scheduled Slots to Update (${slots.length})
            </label>
            <button type="button" id="toggle-all-subj-slots" style="background:none;border:none;color:var(--gM,#388e3c);font-weight:700;font-size:11.5px;cursor:pointer;text-decoration:underline;">
              Deselect All
            </button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;max-height:180px;overflow-y:auto;padding:2px;">
            ${slots.map(s => {
              const sId = String(s.id || s._id);
              return `
                <label class="swap-slot-item" style="display:flex;align-items:center;gap:8px;padding:8px 12px;border:1.5px solid var(--br, rgba(27,94,32,0.18));border-radius:8px;background:var(--surface,#fff);cursor:pointer;font-size:12px;">
                  <input type="checkbox" class="swap-subj-slot-cb" value="${esc(sId)}" checked style="accent-color:var(--gD,#1b5e20);cursor:pointer;" />
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:700;color:var(--gD,#1b5e20);display:flex;align-items:center;gap:6px;">
                      ${esc(s.day)} <span class="pill" style="font-size:10px;padding:1px 6px;background:#e8f5e9;color:#1b5e20;border:1px solid #a5d6a7;border-radius:4px;font-weight:700;">${esc(s.period)}</span>
                    </div>
                    <div style="font-size:11px;color:var(--tmu);margin-top:2px;">
                      ${esc(timeFor(s.period))} · Room: ${esc(s.room || 'TBD')}
                    </div>
                  </div>
                </label>
              `;
            }).join('')}
          </div>
        </div>
      </div>

      <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px;border-top:1px solid var(--br);padding-top:14px;">
        <button type="button" class="btn-out" id="cancel-subj-swap-btn" style="padding:7px 16px;">Cancel</button>
        <button type="button" class="btn-pri" id="apply-subj-swap-btn" style="padding:7px 20px;font-weight:700;background:var(--gD,#1b5e20);border-color:var(--gD,#1b5e20);color:#ffffff;">
          <re-icon icon="check"></re-icon> Apply Subject Swap
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const closeModal = () => {
    backdrop.classList.remove('open');
    setTimeout(() => backdrop.remove(), 150);
  };

  backdrop.querySelector('#close-subj-swap-modal')?.addEventListener('click', closeModal);
  backdrop.querySelector('#cancel-subj-swap-btn')?.addEventListener('click', closeModal);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) closeModal(); });

  const selectEl = backdrop.querySelector('#swap-new-subject-select');
  const exchangeContainer = backdrop.querySelector('#subj-swap-exchange-container');
  const exchangeMsg = backdrop.querySelector('#subj-swap-exchange-msg');

  // Searchable filter dropdown controller for subjects
  const sddWrap = backdrop.querySelector('#swap-subject-dropdown-wrap');
  const sddTrigger = backdrop.querySelector('#swap-subject-dropdown-trigger');
  const sddMenu = backdrop.querySelector('#swap-subject-dropdown-menu');
  const sddSearchInput = backdrop.querySelector('#swap-subject-search-input');
  const sddSearchClear = backdrop.querySelector('#swap-subject-search-clear');
  const sddCountText = backdrop.querySelector('#swap-subject-count-text');
  const sddList = backdrop.querySelector('#swap-subject-options-list');
  const sddEmpty = backdrop.querySelector('#swap-subject-dropdown-empty');
  const sddLabel = backdrop.querySelector('#swap-subject-selected-label');
  const sddBadge = backdrop.querySelector('#swap-subject-selected-badge');

  const openSubjectDropdown = () => {
    if (!sddMenu || !sddWrap) return;
    sddWrap.classList.add('is-open');
    sddMenu.style.display = 'block';
    sddTrigger?.setAttribute('aria-expanded', 'true');
    setTimeout(() => sddSearchInput?.focus(), 50);
  };

  const closeSubjectDropdown = () => {
    if (!sddMenu || !sddWrap) return;
    sddWrap.classList.remove('is-open');
    sddMenu.style.display = 'none';
    sddTrigger?.setAttribute('aria-expanded', 'false');
  };

  sddTrigger?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (sddWrap.classList.contains('is-open')) {
      closeSubjectDropdown();
    } else {
      openSubjectDropdown();
    }
  });

  const filterSubjectDropdown = (query) => {
    const q = (query || '').toLowerCase().trim();
    if (sddSearchClear) sddSearchClear.style.display = q ? 'flex' : 'none';
    const items = sddList ? sddList.querySelectorAll('.dropdown-filter-item') : [];
    let matchCount = 0;
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

    items.forEach(item => {
      const searchData = (item.dataset.search || '').toLowerCase();
      const val = (item.dataset.value || '').toLowerCase();
      const code = (item.dataset.code || '').toLowerCase();
      const text = (item.textContent || '').toLowerCase();
      const isMatch = tokens.length === 0 || tokens.every(tok =>
        searchData.includes(tok) || val.includes(tok) || code.includes(tok) || text.includes(tok)
      );
      item.style.display = isMatch ? 'flex' : 'none';
      if (isMatch) matchCount++;
    });

    if (sddCountText) {
      sddCountText.textContent = q ? `${matchCount} matching subjects` : `Available Subjects (${items.length})`;
    }
    if (sddEmpty) {
      sddEmpty.style.display = matchCount === 0 ? 'flex' : 'none';
    }
  };

  sddSearchInput?.addEventListener('input', (e) => {
    filterSubjectDropdown(e.target.value);
  });

  sddSearchClear?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (sddSearchInput) {
      sddSearchInput.value = '';
      filterSubjectDropdown('');
      sddSearchInput.focus();
    }
  });

  sddList?.querySelectorAll('.dropdown-filter-item').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (item.classList.contains('disabled')) return;
      const val = item.dataset.value;
      const code = item.dataset.code;

      selectEl.value = val;
      selectEl.dispatchEvent(new Event('change'));

      if (sddLabel) sddLabel.textContent = val;
      if (sddBadge) {
        if (code) {
          sddBadge.textContent = code;
          sddBadge.style.display = 'inline-block';
        } else {
          sddBadge.style.display = 'none';
        }
      }

      sddList.querySelectorAll('.dropdown-filter-item').forEach(it => {
        const isThis = it.dataset.value === val;
        it.classList.toggle('selected', isThis);
        it.classList.toggle('is-selected', isThis);
        const check = it.querySelector('.dropdown-filter-check');
        if (check) check.style.display = isThis ? 'inline-flex' : 'none';
      });

      closeSubjectDropdown();
    });
  });

  backdrop.addEventListener('click', (e) => {
    if (!e.target.closest('#swap-subject-dropdown-wrap')) {
      closeSubjectDropdown();
    }
  });

  selectEl?.addEventListener('change', () => {
    const chosen = selectEl.value;
    if (!chosen) {
      exchangeContainer.style.display = 'none';
      return;
    }
    // Check if another teacher in this section already teaches the chosen subject
    const otherFacultySlots = (state.entries || []).filter(e =>
      (!currentSection || e.section === currentSection) &&
      e.subject === chosen &&
      e.teacher && e.teacher !== currentTeacher
    );
    if (otherFacultySlots.length > 0) {
      const otherTeacher = otherFacultySlots[0].teacher;
      exchangeMsg.innerHTML = `<re-icon icon="info-circle"></re-icon> <b>${esc(chosen)}</b> is currently taught by <b>${esc(otherTeacher)}</b> in this section (${otherFacultySlots.length} slots).`;
      exchangeContainer.style.display = 'block';
    } else {
      exchangeContainer.style.display = 'none';
    }
  });

  // Toggle all checkboxes
  const toggleBtn = backdrop.querySelector('#toggle-all-subj-slots');
  toggleBtn?.addEventListener('click', () => {
    const cbs = backdrop.querySelectorAll('.swap-subj-slot-cb');
    const anyUnchecked = Array.from(cbs).some(cb => !cb.checked);
    cbs.forEach(cb => { cb.checked = anyUnchecked; });
    toggleBtn.textContent = anyUnchecked ? 'Deselect All' : 'Select All';
  });

  // Apply button
  backdrop.querySelector('#apply-subj-swap-btn')?.addEventListener('click', () => {
    const newSubjectName = selectEl.value;
    if (!newSubjectName) {
      return notify('Please select a new subject to swap into.', 'warn');
    }

    const mode = backdrop.querySelector('input[name="subj-swap-mode"]:checked')?.value || 'reassign';
    const checkedIds = Array.from(backdrop.querySelectorAll('.swap-subj-slot-cb:checked')).map(cb => cb.value);
    if (!checkedIds.length) {
      return notify('Please select at least one slot to update.', 'warn');
    }

    const subjObj = resolveMasterSubject(newSubjectName) || availableSubjects.find(s => s.name === newSubjectName);
    const oldSubj = resolveMasterSubject(currentSubject) || availableSubjects.find(s => s.name === currentSubject);

    const applySubjectMeta = (slotCopy, targetName, targetObj) => {
      const targetIsLab = isLabSubject(targetObj || targetName);
      const targetId = targetObj ? String(targetObj._id || targetObj.id) : null;
      slotCopy.subject = targetName;
      if (targetId) slotCopy.subjectId = targetId;
      if (targetIsLab) {
        slotCopy.isLab = true;
        slotCopy.type = 'Lab';
        slotCopy.kind = 'lab';
        slotCopy.part = 'lab';
      } else {
        slotCopy.isLab = false;
        if (slotCopy.type === 'Lab') slotCopy.type = 'Theory';
        if (slotCopy.kind === 'lab') slotCopy.kind = 'single';
        slotCopy.part = targetObj?.isBlend ? 'theory' : 'single';
      }
    };

    // Permission checks (PER-12 pinned / PER-14 combined) covering every slot that will change
    const touchedEntries = (state.entries || []).filter(entry => checkedIds.includes(String(entry.id || entry._id)));
    const reciprocalEntries = mode === 'exchange'
      ? (state.entries || []).filter(entry =>
          (!currentSection || entry.section === currentSection) &&
          entry.subject === newSubjectName &&
          entry.teacher !== currentTeacher &&
          !entry.pinned &&
          !checkedIds.includes(String(entry.id || entry._id))
        )
      : [];
    const allChangedEntries = touchedEntries.concat(reciprocalEntries);
    if (allChangedEntries.some(e => e.pinned) && !isCurrentUserClassCoordinator()) {
      return notify('Cannot swap pinned slot(s): only the department coordinator may modify pinned slots (Rule PER-12).', 'error');
    }
    const isCombinedEntry = e => e && (e.kind === 'combined' || e.type === 'Combined' || e.combinedGroupId);
    for (const entry of allChangedEntries) {
      if (isCombinedEntry(entry)) {
        const entrySubj = resolveMasterSubject(entry.subject) || availableSubjects.find(s => s.name === entry.subject);
        const combPerm = canCurrentUserEditCombinedSubject(entrySubj || entry);
        if (!combPerm.allowed) return notify(combPerm.message, 'error');
      }
    }
    if (touchedEntries.some(isCombinedEntry) && subjObj) {
      const targetPerm = canCurrentUserEditCombinedSubject(subjObj);
      if (!targetPerm.allowed) return notify(targetPerm.message, 'error');
    }

    const proposedEntries = (state.entries || []).map(entry => {
      const copy = { ...entry };
      const idStr = String(copy.id || copy._id);
      if (mode === 'exchange' && (!currentSection || copy.section === currentSection) && copy.subject === newSubjectName && copy.teacher !== currentTeacher && !copy.pinned) {
        applySubjectMeta(copy, currentSubject, oldSubj);
      }
      if (checkedIds.includes(idStr)) {
        applySubjectMeta(copy, newSubjectName, subjObj);
      }
      return copy;
    });

    recordHistory(`Subject Swap: ${currentSubject} -> ${newSubjectName} for ${currentTeacher || 'staff'}`);
    state.entries = proposedEntries;

    const currentTabId = window.workspace && window.workspace.activeTabId;
    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      state.tabData[currentTabId].entries = JSON.parse(JSON.stringify(state.entries));
    }

    markCurrentTabDirty();
    persistState();
    closeModal();
    render();
    notify(`Subject swapped to "${newSubjectName}" for ${currentTeacher || 'faculty'}.`, 'success');
  });
}

function openTeacherOnlySwapModal(currentSubject, currentTeacher, partFilter = null) {
  if (isReadOnlyMode()) {
    return notify('Teacher swapping is only available in Development mode.', 'info');
  }

  const currentSection = state.filterSection;
  const slots = (state.entries || []).filter(e =>
    (!currentSection || e.section === currentSection) &&
    e.subject === currentSubject &&
    (!currentTeacher || e.teacher === currentTeacher) &&
    (!partFilter || (partFilter === 'lab' ? isSlotLabPart(e) : !isSlotLabPart(e)))
  );

  if (!slots.length) {
    return notify(`No active draft slots found for "${currentSubject}" in ${currentSection || 'current section'}.`, 'warn');
  }

  // Get available teachers - Filtered to CSE faculty only per user requirement
  const isCseTeacher = (t) => {
    const rawDept = String(t.department || t.deptName || t.dept || '').toLowerCase();
    const deptCode = String(t.deptCode || (typeof getTeacherDeptCode === 'function' ? getTeacherDeptCode(t.fullName || t.name || t.username) : '')).toUpperCase();
    if (deptCode === 'CSE' || deptCode.includes('CSE')) return true;
    if (rawDept.includes('cse') || rawDept.includes('computer')) return true;
    if (t.deptId && _masterData && Array.isArray(_masterData.departments)) {
      const dId = typeof t.deptId === 'object' && t.deptId._id ? t.deptId._id : t.deptId;
      const matchedDept = _masterData.departments.find(dep => String(dep._id) === String(dId) || String(dep.id) === String(dId));
      if (matchedDept) {
        const mCode = String(matchedDept.code || '').toUpperCase();
        const mName = String(matchedDept.name || '').toLowerCase();
        if (mCode === 'CSE' || mCode.includes('CSE') || mName.includes('computer') || mName.includes('cse')) return true;
      }
    }
    return false;
  };

  const rawTeachers = (_masterData && _masterData.teachers && _masterData.teachers.length)
    ? _masterData.teachers
    : ((typeof window !== 'undefined' && window._masterData && window._masterData.teachers && window._masterData.teachers.length)
      ? window._masterData.teachers
      : ((state && state.teachersList && state.teachersList.length)
        ? state.teachersList
        : (TEACHERS && TEACHERS.length ? TEACHERS.map(name => ({ fullName: name, name, department: 'CSE' })) : [])));

  let cseTeachers = rawTeachers.filter(isCseTeacher);
  if (!cseTeachers.length) {
    cseTeachers = rawTeachers; // Graceful fallback if no dept metadata is tagged
  }

  let teachersList = cseTeachers.map(t => {
    const name = (t.fullName || t.name || t.username || '').trim();
    return {
      name,
      dept: 'CSE', // User instruction: "use cse only" -> badge must clearly say "CSE"
      designation: t.designation || ''
    };
  });
  teachersList.sort((a, b) => a.name.localeCompare(b.name));

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-bg open';
  backdrop.id = 'teacher-swap-modal';

  backdrop.innerHTML = `
    <div class="modal modal-lg" style="max-width:780px;width:95%;">
      <div class="modal-hd">
        <div>
          <div class="modal-eyebrow" style="color:var(--gD,#1b5e20);font-weight:700;font-size:11px;letter-spacing:0.5px;">DEVELOPMENT · TEACHER-ONLY SWAP</div>
          <h2 class="modal-title" style="display:flex;align-items:center;gap:8px;font-size:18px;color:var(--td,#1a2e1a);">
            <re-icon icon="users" style="color:var(--gM,#2e7d32);"></re-icon> Swap Faculty (Same Subject)
          </h2>
          <div class="modal-sub" style="font-size:12.5px;color:var(--tmu);margin-top:2px;">
            Class: <b>${esc(currentSection || 'Current Class')}</b> · Subject: <b style="color:var(--td);">${esc(currentSubject)}</b>
          </div>
        </div>
        <button type="button" class="modal-close" id="close-teacher-swap-modal">×</button>
      </div>

      <div class="modal-body" style="padding:14px 0 16px;">
        <div class="teacher-swap-rule-box" style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:12px 14px;margin-bottom:14px;font-size:12.5px;color:#166534;line-height:1.5;">
          <b><re-icon icon="info-circle" style="color:#16a34a;"></re-icon> Teacher-Only Swap Rule:</b> The subject (<b>${esc(currentSubject)}</b>) remains assigned to the scheduled time slots. Only the assigned faculty member will be replaced.
        </div>

        <div style="margin-bottom:14px;">
          <label style="display:block;font-size:12px;font-weight:700;color:var(--td);margin-bottom:6px;">
            Select New Faculty Member <span style="color:#dc2626;">*</span>
          </label>
          <select id="swap-new-teacher-select" style="display:none;">
            <option value="">-- Choose replacement faculty --</option>
            ${teachersList.map(t => {
              const isCurr = t.name === currentTeacher;
              const label = `${t.name} (CSE)${isCurr ? ' (Current)' : ''}`;
              return `<option value="${esc(t.name)}" ${isCurr ? 'disabled' : ''}>${esc(label)}</option>`;
            }).join('')}
          </select>

          <!-- Searchable Filter Dropdown Component -->
          <div class="dropdown-filter" id="swap-teacher-dropdown-wrap" style="width:100% !important;min-width:100% !important;max-width:100% !important;">
            <button type="button" class="dropdown-filter-trigger tt-dropdown-trigger" id="swap-teacher-dropdown-trigger" aria-haspopup="listbox" aria-expanded="false" title="Click to search and choose replacement CSE faculty" style="width:100% !important;max-width:100% !important;">
              <div class="dropdown-filter-trigger-left tt-dropdown-trigger-left">
                <span class="dropdown-filter-trigger-icon tt-dropdown-trigger-icon"><re-icon icon="user"></re-icon></span>
                <span class="dropdown-filter-trigger-text tt-dropdown-trigger-text" id="swap-teacher-selected-label">-- Choose replacement faculty --</span>
              </div>
              <div class="dropdown-filter-trigger-right tt-dropdown-trigger-right">
                <span class="dropdown-filter-trigger-badge tt-dropdown-trigger-badge" id="swap-teacher-selected-badge" style="display:none;"></span>
                <span class="dropdown-filter-trigger-arrow tt-dropdown-trigger-arrow">▾</span>
              </div>
            </button>

            <div class="dropdown-filter-menu tt-dropdown-menu" id="swap-teacher-dropdown-menu" style="display:none;width:100% !important;min-width:100% !important;max-width:100% !important;" role="listbox">
              <div class="dropdown-filter-search-box tt-dropdown-search-box">
                <span class="dropdown-filter-search-icon tt-dropdown-search-icon"><re-icon icon="search"></re-icon></span>
                <input type="text" class="dropdown-filter-search-input tt-dropdown-search-input" id="swap-teacher-search-input" placeholder="Search CSE faculty by name…" autocomplete="off" spellcheck="false">
                <button type="button" class="dropdown-filter-search-clear tt-dropdown-search-clear" id="swap-teacher-search-clear" style="display:none;" title="Clear search">✕</button>
              </div>

              <div class="dropdown-filter-header tt-dropdown-menu-header">
                <span id="swap-teacher-count-text">Available CSE Faculty (${teachersList.length})</span>
                <span class="dropdown-filter-header-hint tt-dropdown-menu-header-hint">Type to filter · Click to select</span>
              </div>

              <div class="dropdown-filter-list tt-dropdown-list" id="swap-teacher-options-list">
                ${teachersList.map(t => {
                  const isCurr = t.name === currentTeacher;
                  const dept = 'CSE';
                  const desig = t.designation || '';
                  const searchStr = `${t.name} cse ${desig}`.toLowerCase();
                  return `
                    <div class="dropdown-filter-item tt-dropdown-item ${isCurr ? 'disabled' : ''}" data-value="${esc(t.name)}" data-dept="CSE" data-search="${esc(searchStr)}" role="option" aria-disabled="${isCurr ? 'true' : 'false'}" style="${isCurr ? 'opacity:0.55;cursor:not-allowed;' : ''}">
                      <div class="dropdown-filter-item-left tt-dropdown-item-left">
                        <span class="dropdown-filter-item-dot tt-dropdown-item-dot"></span>
                        <span style="color:var(--gM,#2e7d32);font-size:13px;flex-shrink:0;"><re-icon icon="user"></re-icon></span>
                        <span class="dropdown-filter-item-text tt-dropdown-item-text">${esc(t.name)}</span>
                      </div>
                      <div class="dropdown-filter-item-right tt-dropdown-item-right">
                        <span class="dropdown-filter-badge tt-dropdown-item-badge">CSE</span>
                        ${isCurr ? `<span style="font-size:10px;color:var(--tmu);font-weight:600;background:#f1f5f9;padding:2px 6px;border-radius:4px;">Current</span>` : ''}
                        <span class="dropdown-filter-check tt-dropdown-item-check" style="display:none;"><re-icon icon="check"></re-icon></span>
                      </div>
                    </div>
                  `;
                }).join('')}
              </div>

              <div class="dropdown-filter-empty tt-dropdown-empty" id="swap-teacher-dropdown-empty" style="display:none;">
                <span class="dropdown-filter-empty-icon tt-dropdown-empty-icon"><re-icon icon="search"></re-icon></span>
                <div style="font-weight:700;color:var(--td);">No matching CSE faculty found</div>
                <div style="font-size:11px;color:var(--tmu);">Try typing another CSE faculty member's name</div>
              </div>
            </div>
          </div>
        </div>

        <div id="teacher-availability-feedback" style="display:none;margin-bottom:14px;"></div>

        <div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
            <label style="font-size:12px;font-weight:700;color:var(--td);">
              Scheduled Slots to Reassign (${slots.length})
            </label>
            <button type="button" id="toggle-all-teacher-slots" style="background:none;border:none;color:var(--gM,#2e7d32);font-weight:700;font-size:11.5px;cursor:pointer;text-decoration:underline;">
              Deselect All
            </button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;max-height:180px;overflow-y:auto;padding:2px;">
            ${slots.map(s => {
              const sId = String(s.id || s._id);
              return `
                <label class="swap-slot-item" style="display:flex;align-items:center;gap:8px;padding:8px 12px;border:1.5px solid var(--br, rgba(27,94,32,0.18));border-radius:8px;background:var(--surface,#fff);cursor:pointer;font-size:12px;">
                  <input type="checkbox" class="swap-teacher-slot-cb" value="${esc(sId)}" checked style="accent-color:var(--gD,#1b5e20);cursor:pointer;" />
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:700;color:var(--gD,#1b5e20);display:flex;align-items:center;gap:6px;">
                      ${esc(s.day)} <span class="pill" style="font-size:10px;padding:1px 6px;background:#e8f5e9;color:#1b5e20;border:1px solid #a5d6a7;border-radius:4px;font-weight:700;">${esc(s.period)}</span>
                    </div>
                    <div style="font-size:11px;color:var(--tmu);margin-top:2px;">
                      ${esc(timeFor(s.period))} · Room: ${esc(s.room || 'TBD')}
                    </div>
                  </div>
                </label>
              `;
            }).join('')}
          </div>
        </div>
      </div>

      <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px;border-top:1px solid var(--br);padding-top:14px;">
        <button type="button" class="btn-out" id="cancel-teacher-swap-btn" style="padding:7px 16px;">Cancel</button>
        <button type="button" class="btn-pri" id="apply-teacher-swap-btn" style="padding:7px 20px;font-weight:700;background:var(--gD,#1b5e20);border-color:var(--gD,#1b5e20);color:#ffffff;">
          <re-icon icon="check"></re-icon> Apply Faculty Swap
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const closeModal = () => {
    backdrop.classList.remove('open');
    setTimeout(() => backdrop.remove(), 150);
  };

  backdrop.querySelector('#close-teacher-swap-modal')?.addEventListener('click', closeModal);
  backdrop.querySelector('#cancel-teacher-swap-btn')?.addEventListener('click', closeModal);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) closeModal(); });

  const selectEl = backdrop.querySelector('#swap-new-teacher-select');
  const feedbackEl = backdrop.querySelector('#teacher-availability-feedback');

  // Searchable filter dropdown controller
  const ddWrap = backdrop.querySelector('#swap-teacher-dropdown-wrap');
  const ddTrigger = backdrop.querySelector('#swap-teacher-dropdown-trigger');
  const ddMenu = backdrop.querySelector('#swap-teacher-dropdown-menu');
  const ddSearchInput = backdrop.querySelector('#swap-teacher-search-input');
  const ddSearchClear = backdrop.querySelector('#swap-teacher-search-clear');
  const ddCountText = backdrop.querySelector('#swap-teacher-count-text');
  const ddList = backdrop.querySelector('#swap-teacher-options-list');
  const ddEmpty = backdrop.querySelector('#swap-teacher-dropdown-empty');
  const selectedLabel = backdrop.querySelector('#swap-teacher-selected-label');
  const selectedBadge = backdrop.querySelector('#swap-teacher-selected-badge');

  const openTeacherDropdown = () => {
    if (!ddMenu || !ddWrap) return;
    ddWrap.classList.add('is-open');
    ddMenu.style.display = 'block';
    ddTrigger?.setAttribute('aria-expanded', 'true');
    setTimeout(() => ddSearchInput?.focus(), 50);
  };

  const closeTeacherDropdown = () => {
    if (!ddMenu || !ddWrap) return;
    ddWrap.classList.remove('is-open');
    ddMenu.style.display = 'none';
    ddTrigger?.setAttribute('aria-expanded', 'false');
  };

  ddTrigger?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (ddWrap.classList.contains('is-open')) {
      closeTeacherDropdown();
    } else {
      openTeacherDropdown();
    }
  });

  const filterTeacherDropdown = (query) => {
    const q = (query || '').toLowerCase().trim();
    if (ddSearchClear) ddSearchClear.style.display = q ? 'flex' : 'none';
    const items = ddList ? ddList.querySelectorAll('.dropdown-filter-item') : [];
    let matchCount = 0;
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

    items.forEach(item => {
      const searchData = (item.dataset.search || '').toLowerCase();
      const val = (item.dataset.value || '').toLowerCase();
      const text = (item.textContent || '').toLowerCase();
      const isMatch = tokens.length === 0 || tokens.every(tok =>
        searchData.includes(tok) || val.includes(tok) || text.includes(tok)
      );
      item.style.display = isMatch ? 'flex' : 'none';
      if (isMatch) matchCount++;
    });

    if (ddCountText) {
      ddCountText.textContent = q ? `${matchCount} matching CSE faculty` : `Available CSE Faculty (${items.length})`;
    }
    if (ddEmpty) {
      ddEmpty.style.display = matchCount === 0 ? 'flex' : 'none';
    }
  };

  ddSearchInput?.addEventListener('input', (e) => {
    filterTeacherDropdown(e.target.value);
  });

  ddSearchClear?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (ddSearchInput) {
      ddSearchInput.value = '';
      filterTeacherDropdown('');
      ddSearchInput.focus();
    }
  });

  // Handle option selection
  ddList?.querySelectorAll('.dropdown-filter-item').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (item.classList.contains('disabled')) return;
      const val = item.dataset.value;
      const dept = item.dataset.dept;

      // Update hidden select & fire change
      selectEl.value = val;
      selectEl.dispatchEvent(new Event('change'));

      // Update trigger label & badge
      if (selectedLabel) selectedLabel.textContent = val;
      if (selectedBadge) {
        if (dept) {
          selectedBadge.textContent = dept;
          selectedBadge.style.display = 'inline-block';
        } else {
          selectedBadge.style.display = 'none';
        }
      }

      // Update selected class & checkmark
      ddList.querySelectorAll('.dropdown-filter-item').forEach(it => {
        const isThis = it.dataset.value === val;
        it.classList.toggle('selected', isThis);
        it.classList.toggle('is-selected', isThis);
        const check = it.querySelector('.dropdown-filter-check');
        if (check) check.style.display = isThis ? 'inline-flex' : 'none';
      });

      closeTeacherDropdown();
    });
  });

  // Close dropdown on click outside
  backdrop.addEventListener('click', (e) => {
    if (!e.target.closest('#swap-teacher-dropdown-wrap')) {
      closeTeacherDropdown();
    }
  });

  const checkAvailability = () => {
    const newTeacherName = selectEl.value;
    if (!newTeacherName) {
      feedbackEl.style.display = 'none';
      return;
    }

    const checkedIds = Array.from(backdrop.querySelectorAll('.swap-teacher-slot-cb:checked')).map(cb => cb.value);
    const targetSlots = slots.filter(s => checkedIds.includes(String(s.id || s._id)));
    const issues = [];

    // Check leaves
    const onLeave = (state.activeLeaves || []).find(l => (l.teacherName || '').toLowerCase() === newTeacherName.toLowerCase());
    if (onLeave) {
      issues.push(`Faculty is registered on <b>${esc(onLeave.leaveType || 'Leave')}</b>.`);
    }

    // Check other class double-bookings
    const allOtherEntries = (state.entries || []).concat(state.production || []).filter(e =>
      e.teacher === newTeacherName && (!currentSection || e.section !== currentSection)
    );
    targetSlots.forEach(ts => {
      const clash = allOtherEntries.find(o => o.day === ts.day && o.period === ts.period);
      if (clash) {
        issues.push(`Double-booked on <b>${ts.day} ${ts.period}</b> in <b>${esc(clash.section || 'Another Class')}</b>.`);
      }
    });

    feedbackEl.style.display = 'block';
    if (issues.length) {
      feedbackEl.innerHTML = `
        <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:10px 14px;font-size:12px;color:#92400e;">
          <div style="font-weight:700;margin-bottom:4px;display:flex;align-items:center;gap:6px;">
            <re-icon icon="alert-triangle"></re-icon> Potential Scheduling Conflicts Detected:
          </div>
          <ul style="margin:0;padding-left:18px;line-height:1.5;">
            ${issues.map(iss => `<li>${iss}</li>`).join('')}
          </ul>
        </div>
      `;
    } else {
      feedbackEl.innerHTML = `
        <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:8px 12px;font-size:12px;color:#166534;display:flex;align-items:center;gap:6px;">
          <re-icon icon="check"></re-icon> <b>${esc(newTeacherName)}</b> is available for all selected time slots.
        </div>
      `;
    }
  };

  selectEl?.addEventListener('change', checkAvailability);

  // Toggle all checkboxes
  const toggleBtn = backdrop.querySelector('#toggle-all-teacher-slots');
  toggleBtn?.addEventListener('click', () => {
    const cbs = backdrop.querySelectorAll('.swap-teacher-slot-cb');
    const anyUnchecked = Array.from(cbs).some(cb => !cb.checked);
    cbs.forEach(cb => { cb.checked = anyUnchecked; });
    toggleBtn.textContent = anyUnchecked ? 'Deselect All' : 'Select All';
    checkAvailability();
  });

  backdrop.querySelectorAll('.swap-teacher-slot-cb').forEach(cb => {
    cb.addEventListener('change', checkAvailability);
  });

  // Apply button
  backdrop.querySelector('#apply-teacher-swap-btn')?.addEventListener('click', () => {
    const newTeacherName = selectEl.value;
    if (!newTeacherName) {
      return notify('Please select a replacement faculty member.', 'warn');
    }

    const checkedIds = Array.from(backdrop.querySelectorAll('.swap-teacher-slot-cb:checked')).map(cb => cb.value);
    if (!checkedIds.length) {
      return notify('Please select at least one slot to update.', 'warn');
    }

    const touchedEntries = (state.entries || []).filter(entry => checkedIds.includes(String(entry.id || entry._id)));
    if (touchedEntries.some(e => e.pinned) && !isCurrentUserClassCoordinator()) {
      return notify('Cannot swap faculty on pinned slot(s) (Rule PER-12).', 'error');
    }
    if (touchedEntries.some(e => e.kind === 'combined' || e.type === 'Combined' || e.combinedGroupId)) {
      const combPerm = canCurrentUserEditCombinedSubject(touchedEntries[0]);
      if (!combPerm.allowed) return notify(combPerm.message, 'error');
    }

    const newTeacherObj = resolveMasterTeacher(newTeacherName);
    const newTeacherId = newTeacherObj ? (newTeacherObj._id || null) : null;
    const newTeacherTrackId = newTeacherObj ? (newTeacherObj.trackId || '') : '';

    const proposedEntries = (state.entries || []).map(entry => {
      const copy = { ...entry };
      if (checkedIds.includes(String(copy.id || copy._id))) {
        copy.teacher = newTeacherName;
        copy.teacherId = newTeacherId;
        copy.teacherTrackId = newTeacherTrackId;
      }
      return copy;
    });

    recordHistory(`Teacher Swap: ${currentTeacher || 'Unassigned'} -> ${newTeacherName} for ${currentSubject}`);
    state.entries = proposedEntries;

    const currentTabId = window.workspace && window.workspace.activeTabId;
    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      state.tabData[currentTabId].entries = JSON.parse(JSON.stringify(state.entries));
    }

    markCurrentTabDirty();
    persistState();
    closeModal();
    render();
    notify(`Faculty swapped to "${newTeacherName}" for ${currentSubject}.`, 'success');
  });
}


function renderKpis(entries) {
  const facultyCount = new Set(entries.map(x => x.teacher).filter(Boolean)).size;
  const roomCount = new Set(entries.map(x => x.room).filter(Boolean)).size;
  const totalPeriods = entries.reduce((sum, x) => sum + Number(x.duration || x.span || 1), 0);

  return `<div class="stats-grid">
    <div class="stat-card">
      <span class="stat-kicker">Scheduled Slots</span>
      <div class="stat-value">${entries.length}</div>
      <span class="stat-desc">${state.env === 'production' ? 'Live published slots' : 'Draft development slots'}</span>
    </div>
    <div class="stat-card">
      <span class="stat-kicker">Faculty Active</span>
      <div class="stat-value">${facultyCount}</div>
      <span class="stat-desc">Distinct teaching staff</span>
    </div>
    <div class="stat-card">
      <span class="stat-kicker">Rooms Utilized</span>
      <div class="stat-value">${roomCount}</div>
      <span class="stat-desc">Classrooms &amp; laboratories</span>
    </div>
    <div class="stat-card">
      <span class="stat-kicker">Weekly Periods</span>
      <div class="stat-value">${totalPeriods}</div>
      <span class="stat-desc">${state.env === 'production' ? 'Published hours' : 'Scheduled periods'}</span>
    </div>
  </div>`;
}

function parseClassBatch(str) {
  if (!str) return '';
  // Support ASCII hyphen -, en-dash –, em-dash —, and slash /
  const m = String(str).match(/\b\d{4}\s*[-–—\/]\s*\d{4}\b/);
  return m ? m[0].replace(/[\u2013\u2014]/g, '-') : '';
}

function parseClassDept(str) {
  if (!str) return '';
  // Remove 4-digit batches (e.g. 2025-2029, 2025–2029) and standalone 4-digit years (e.g. 2025)
  let clean = String(str)
    .replace(/\b\d{4}\s*[-–—\/]\s*\d{4}\b/g, '')
    .replace(/\b(19|20)\d{2}\b/g, '')
    .trim();
  
  // Extract department code (letters only, e.g. "AIML", "CSE", "CIVIL", "CSD")
  const m = clean.match(/^([A-Za-z]+)(?:-[A-Za-z0-9]+|\s*-\s*[A-Za-z0-9]+)?/);
  if (m && m[1] && m[1].length >= 2) return m[1].toUpperCase();

  const parts = clean.split(/[^A-Za-z0-9]+/);
  const found = parts.find(p => /^[A-Za-z]{2,}$/.test(p));
  return found ? found.toUpperCase() : '';
}

function getAvailableDepartments() {
  const map = new Map();

  // Helper to validate dept code: must have at least 2 characters, contain letters, and NOT be purely numeric
  const isValidDeptCode = code => {
    if (!code || typeof code !== 'string') return false;
    const trimmed = code.trim().toUpperCase();
    if (trimmed.length < 2) return false;
    if (/^\d+$/.test(trimmed)) return false; // Rejects pure numbers like "2025"
    if (!/[A-Za-z]/.test(trimmed)) return false;
    return true;
  };

  // From _masterData.departments
  if (Array.isArray(_masterData.departments)) {
    _masterData.departments.forEach(d => {
      const code = (d.code || d.deptCode || '').trim().toUpperCase();
      const name = (d.name || d.deptName || '').trim();
      if (isValidDeptCode(code)) {
        map.set(code, { id: d._id ? String(d._id) : (d.id ? String(d.id) : code), code, name: name || code });
      }
    });
  }

  // From _masterData.classes
  if (Array.isArray(_masterData.classes)) {
    _masterData.classes.forEach(c => {
      const rawCode = c.deptCode || (c.name ? parseClassDept(c.name) : '');
      const code = String(rawCode || '').trim().toUpperCase();
      const name = (c.deptName || code).trim();
      if (isValidDeptCode(code) && !map.has(code)) {
        map.set(code, { code, name });
      }
    });
  }

  // From SECTIONS
  SECTIONS.forEach(sec => {
    const code = parseClassDept(sec).trim().toUpperCase();
    if (isValidDeptCode(code) && !map.has(code)) {
      map.set(code, { code, name: code });
    }
  });

  return Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code));
}

function getAvailableBatches() {
  const set = new Set();
  if (Array.isArray(_masterData.classes)) {
    _masterData.classes.forEach(c => {
      const b = parseClassBatch(c.batch || c.name || '');
      if (b) set.add(b);
    });
  }
  SECTIONS.forEach(sec => {
    const b = parseClassBatch(sec);
    if (b) set.add(b);
  });
  return Array.from(set).sort().reverse();
}

function getFilteredSections() {
  const dept = (state.filterDept || 'all').trim().toUpperCase();
  const batch = (state.filterBatch || 'all').trim().replace(/[\u2013\u2014]/g, '-');

  return SECTIONS.filter(sec => {
    const classObj = (_masterData.classes || []).find(c => c.name === sec);
    const secDept = (classObj?.deptCode || parseClassDept(sec)).trim().toUpperCase();
    const secBatch = (classObj?.batch || parseClassBatch(sec)).trim().replace(/[\u2013\u2014]/g, '-');

    if (dept !== 'ALL' && secDept && secDept !== dept) {
      return false;
    }
    if (batch !== 'ALL' && batch !== 'all' && secBatch && secBatch !== batch) {
      return false;
    }
    return true;
  });
}

function getClassSectionBadge(className) {
  if (!className) return '';
  const classObj = (_masterData && Array.isArray(_masterData.classes))
    ? _masterData.classes.find(c => c.name === className)
    : null;
  let sec = (classObj && classObj.section) ? String(classObj.section).trim() : '';
  if (!sec) {
    const m = className.match(/[-_\s]([A-Za-z0-9]+)$/);
    sec = m ? m[1].toUpperCase() : '';
  }
  if (!sec) return '';
  return sec.toUpperCase().startsWith('SECTION') ? sec : `Section ${sec}`;
}

function renderClassSelectorBar() {
  if (!SECTIONS.length) {
    return `<div class="tt-class-selector-card">
      <div style="font-size:13px;color:var(--tmu);">No classes or sections available in Muster master data.</div>
    </div>`;
  }
  const curSection = state.filterSection || (SECTIONS.length ? SECTIONS[0] : 'General');
  const curDept = (state.filterDept || 'all').trim();
  const curBatch = (state.filterBatch || 'all').trim();
  
  const depts = getAvailableDepartments();
  const batches = getAvailableBatches();
  const filteredSections = getFilteredSections();

  const currentDeptLabel = curDept === 'all' ? 'All Depts' : (depts.find(d => d.code.toUpperCase() === curDept.toUpperCase())?.code || curDept);
  const currentBatchLabel = curBatch === 'all' ? 'All Batches' : curBatch;
  const isFiltered = curDept !== 'all' || curBatch !== 'all';
  const sectionBadge = getClassSectionBadge(curSection);

  return `<div class="tt-class-selector-card" id="tt-class-selector-card">
    <div class="tt-class-selector-left" onclick="event.stopPropagation(); toggleClassDropdown(this);" style="cursor:pointer;" title="Click to search and select class">
      <div class="tt-class-selector-icon"><re-icon icon="chalkboard"></re-icon></div>
      <div class="tt-class-selector-details">
        <div class="tt-class-selector-label">Class &amp; Section Matrix</div>
        <div class="tt-class-selector-sub">Filter by department and batch to select active class</div>
      </div>
    </div>

    <div class="tt-class-selector-right">
      <div class="tt-cascade-flow">
        <!-- 1. DEPARTMENT SELECTOR -->
        <div class="tt-cascade-dropdown" id="tt-dept-dropdown">
          <div class="tt-cascade-trigger ${curDept !== 'all' ? 'has-filter' : ''}" id="tt-dept-trigger" onclick="event.stopPropagation(); toggleDeptDropdown(this);" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false" title="Filter by Department">
            <span class="tt-cascade-trigger-icon"><re-icon icon="building"></re-icon></span>
            <span class="tt-cascade-trigger-text" id="tt-selected-dept-label">${esc(currentDeptLabel)}</span>
            <span class="tt-cascade-trigger-arrow">▾</span>
          </div>
          <div class="tt-cascade-menu" id="tt-dept-menu" role="listbox" style="display:none;">
            <div class="tt-cascade-menu-header">
              <span>Department</span>
              ${curDept !== 'all' ? '<button type="button" class="tt-cascade-reset" onclick="event.stopPropagation(); selectDepartment(\'all\');" data-action="reset-dept">Reset</button>' : ''}
            </div>
            <div class="tt-cascade-list">
              <div class="tt-cascade-item ${curDept === 'all' ? 'selected' : ''}" data-type="dept" data-value="all" onclick="event.stopPropagation(); selectDepartment('all');" role="option">
                <span class="tt-cascade-item-dot"></span>
                <span class="tt-cascade-item-name">All Departments</span>
                ${curDept === 'all' ? '<span class="tt-cascade-item-check"><re-icon icon="check"></re-icon></span>' : ''}
              </div>
              ${depts.map(d => `
                <div class="tt-cascade-item ${curDept.toUpperCase() === d.code.toUpperCase() ? 'selected' : ''}" data-type="dept" data-value="${esc(d.code)}" onclick="event.stopPropagation(); selectDepartment('${esc(d.code)}');" role="option">
                  <span class="tt-cascade-item-dot"></span>
                  <div class="tt-cascade-item-details">
                    <span class="tt-cascade-item-name">${esc(d.code)}</span>
                    ${d.name && d.name !== d.code ? `<span class="tt-cascade-item-sub">${esc(d.name)}</span>` : ''}
                  </div>
                  ${curDept.toUpperCase() === d.code.toUpperCase() ? '<span class="tt-cascade-item-check"><re-icon icon="check"></re-icon></span>' : ''}
                </div>
              `).join('')}
            </div>
          </div>
        </div>

        <!-- 2. BATCH SELECTOR -->
        <div class="tt-cascade-dropdown" id="tt-batch-dropdown">
          <div class="tt-cascade-trigger ${curBatch !== 'all' ? 'has-filter' : ''}" id="tt-batch-trigger" onclick="event.stopPropagation(); toggleBatchDropdown(this);" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false" title="Filter by Academic Batch">
            <span class="tt-cascade-trigger-icon"><re-icon icon="calendar"></re-icon></span>
            <span class="tt-cascade-trigger-text" id="tt-selected-batch-label">${esc(currentBatchLabel)}</span>
            <span class="tt-cascade-trigger-arrow">▾</span>
          </div>
          <div class="tt-cascade-menu" id="tt-batch-menu" role="listbox" style="display:none;">
            <div class="tt-cascade-menu-header">
              <span>Academic Batch</span>
              ${curBatch !== 'all' ? '<button type="button" class="tt-cascade-reset" onclick="event.stopPropagation(); selectBatch(\'all\');" data-action="reset-batch">Reset</button>' : ''}
            </div>
            <div class="tt-cascade-list">
              <div class="tt-cascade-item ${curBatch === 'all' ? 'selected' : ''}" data-type="batch" data-value="all" onclick="event.stopPropagation(); selectBatch('all');" role="option">
                <span class="tt-cascade-item-dot"></span>
                <span class="tt-cascade-item-name">All Batches</span>
                ${curBatch === 'all' ? '<span class="tt-cascade-item-check"><re-icon icon="check"></re-icon></span>' : ''}
              </div>
              ${batches.map(b => `
                <div class="tt-cascade-item ${curBatch === b ? 'selected' : ''}" data-type="batch" data-value="${esc(b)}" onclick="event.stopPropagation(); selectBatch('${esc(b)}');" role="option">
                  <span class="tt-cascade-item-dot"></span>
                  <span class="tt-cascade-item-name">${esc(b)}</span>
                  ${curBatch === b ? '<span class="tt-cascade-item-check"><re-icon icon="check"></re-icon></span>' : ''}
                </div>
              `).join('')}
            </div>
          </div>
        </div>

        <!-- 3. CLASS / SECTION SEARCHABLE DROPDOWN -->
        <div class="tt-custom-dropdown" id="tt-class-dropdown">
          <input type="hidden" id="section-filter" value="${esc(curSection)}">
          
          <div class="tt-dropdown-trigger" id="tt-class-dropdown-trigger" onclick="event.stopPropagation(); toggleClassDropdown(this);" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false" title="Click to search and select class">
            <div class="tt-dropdown-trigger-left">
              <span class="tt-dropdown-trigger-icon"><re-icon icon="building2"></re-icon></span>
              <span class="tt-dropdown-trigger-text" id="tt-selected-class-label">${esc(curSection)}</span>
            </div>
            <div class="tt-dropdown-trigger-right">
              <span class="tt-dropdown-trigger-badge" id="tt-selected-class-badge">${esc(sectionBadge)}</span>
              <span class="tt-dropdown-trigger-arrow">▾</span>
            </div>
          </div>

          <div class="tt-dropdown-menu" id="tt-class-dropdown-menu" role="listbox" style="display:none;">
            <div class="tt-dropdown-search-box">
              <span class="tt-dropdown-search-icon"><re-icon icon="search"></re-icon></span>
              <input type="text" class="tt-dropdown-search-input" id="tt-class-search-input" oninput="filterClassDropdown(this.value, this)" placeholder="Search class or section… (e.g. AIML, CSE)" autocomplete="off" spellcheck="false">
              <button type="button" class="tt-dropdown-search-clear" id="tt-class-search-clear" onclick="event.stopPropagation(); const si = this.closest('.tt-custom-dropdown').querySelector('.tt-dropdown-search-input'); if(si){ si.value=''; filterClassDropdown('', si); si.focus(); }" style="display:none;" title="Clear search"><re-icon icon="x"></re-icon></button>
            </div>

            <div class="tt-dropdown-menu-header">
              <span class="tt-dropdown-menu-header-title" id="tt-dropdown-count-text">${isFiltered ? `Filtered Classes (${filteredSections.length})` : `Available Classes (${SECTIONS.length})`}</span>
              <span class="tt-dropdown-menu-header-hint">${isFiltered ? 'Filtered by Dept/Batch' : 'Click or press Enter'}</span>
            </div>

            <div class="tt-dropdown-list" id="tt-class-options-list">
              ${filteredSections.length ? filteredSections.map(sec => {
                const isSelected = sec === curSection;
                return `<div class="tt-dropdown-item ${isSelected ? 'selected' : ''}" data-value="${esc(sec)}" onclick="event.stopPropagation(); selectClassSection('${esc(sec)}', this);" role="option" aria-selected="${isSelected ? 'true' : 'false'}">
                  <div class="tt-dropdown-item-left">
                    <span class="tt-dropdown-item-dot"></span>
                    <span class="tt-dropdown-item-text">${esc(sec)}</span>
                  </div>
                  <div class="tt-dropdown-item-right">
                    ${isSelected ? '<span class="tt-dropdown-item-badge">Active</span>' : ''}
                    <span class="tt-dropdown-item-check">${isSelected ? '<re-icon icon="check"></re-icon>' : ''}</span>
                  </div>
                </div>`;
              }).join('') : `
                <div style="padding:16px 12px;text-align:center;font-size:12px;color:var(--tmu);">
                  No classes found matching active Department &amp; Batch filters.
                </div>
              `}
            </div>

            <div class="tt-dropdown-empty" id="tt-class-dropdown-empty" style="display:none;">
              <span class="tt-dropdown-empty-icon"><re-icon icon="search"></re-icon></span>
              <div class="tt-dropdown-empty-title">No matching classes found</div>
              <div class="tt-dropdown-empty-desc">No section matches "<span id="tt-empty-query"></span>"</div>
            </div>
          </div>
        </div>

        <!-- 4. SEARCH BAR -->
        <div class="tt-cascade-search" id="tt-cascade-search-wrap">
          <input class="select search-input" id="entry-search" placeholder="Search subject, faculty or room…" value="${esc(state.search)}" autocomplete="off" spellcheck="false">
          <button type="button" class="tt-cascade-search-clear" id="entry-search-clear" style="${state.search ? 'display:flex;' : 'display:none;'}" title="Clear search">
            <re-icon icon="x"></re-icon>
          </button>
        </div>
      </div>
    </div>
  </div>`;
}

function closeCascadeDropdowns() {
  document.querySelectorAll('.tt-cascade-dropdown, .tt-custom-dropdown').forEach(dd => {
    dd.classList.remove('is-open');
    const menu = dd.querySelector('.tt-cascade-menu, .tt-dropdown-menu');
    if (menu) menu.style.display = 'none';
    const trigger = dd.querySelector('.tt-cascade-trigger, .tt-dropdown-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  });
  document.querySelectorAll('#tt-class-selector-card, #tt-faculty-selector-card, #tt-room-selector-card, #tt-subject-selector-card, .tt-class-selector-card').forEach(card => {
    card.classList.remove('dropdown-active');
  });
}

function getActiveCard() {
  const activePane = document.querySelector('.tt-tab-pane:not([hidden])');
  if (activePane) {
    const card = activePane.querySelector('#tt-class-selector-card');
    if (card) return card;
  }
  return document.getElementById('tt-class-selector-card');
}

function toggleDeptDropdown(triggerEl) {
  const card = triggerEl ? triggerEl.closest('.tt-class-selector-card') : getActiveCard();
  const dd = card ? card.querySelector('#tt-dept-dropdown') : document.getElementById('tt-dept-dropdown');
  const isOpen = dd && dd.classList.contains('is-open');
  closeCascadeDropdowns();
  if (!isOpen && dd) {
    if (card) card.classList.add('dropdown-active');
    dd.classList.add('is-open');
    const menu = dd.querySelector('.tt-cascade-menu') || document.getElementById('tt-dept-menu');
    if (menu) menu.style.display = 'block';
    const trigger = dd.querySelector('.tt-cascade-trigger') || document.getElementById('tt-dept-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
  }
}

function toggleBatchDropdown(triggerEl) {
  const card = triggerEl ? triggerEl.closest('.tt-class-selector-card') : getActiveCard();
  const dd = card ? card.querySelector('#tt-batch-dropdown') : document.getElementById('tt-batch-dropdown');
  const isOpen = dd && dd.classList.contains('is-open');
  closeCascadeDropdowns();
  if (!isOpen && dd) {
    if (card) card.classList.add('dropdown-active');
    dd.classList.add('is-open');
    const menu = dd.querySelector('.tt-cascade-menu') || document.getElementById('tt-batch-menu');
    if (menu) menu.style.display = 'block';
    const trigger = dd.querySelector('.tt-cascade-trigger') || document.getElementById('tt-batch-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
  }
}

function selectDepartment(deptCode) {
  state.filterDept = deptCode || 'all';
  closeCascadeDropdowns();
  
  const filtered = getFilteredSections();
  if (filtered.length > 0 && !filtered.includes(state.filterSection)) {
    state.filterSection = filtered[0];
    onSectionChange(filtered[0]);
  } else {
    render();
  }
}

function selectBatch(batchVal) {
  state.filterBatch = batchVal || 'all';
  closeCascadeDropdowns();

  const filtered = getFilteredSections();
  if (filtered.length > 0 && !filtered.includes(state.filterSection)) {
    state.filterSection = filtered[0];
    onSectionChange(filtered[0]);
  } else {
    render();
  }
}

function openClassDropdown(triggerEl) {
  const card = triggerEl ? triggerEl.closest('.tt-class-selector-card') : getActiveCard();
  const dd = card ? card.querySelector('#tt-class-dropdown') : document.getElementById('tt-class-dropdown');
  const menu = dd ? (dd.querySelector('.tt-dropdown-menu') || document.getElementById('tt-class-dropdown-menu')) : document.getElementById('tt-class-dropdown-menu');
  const trigger = dd ? (dd.querySelector('.tt-dropdown-trigger') || document.getElementById('tt-class-dropdown-trigger')) : document.getElementById('tt-class-dropdown-trigger');
  const searchInput = dd ? (dd.querySelector('.tt-dropdown-search-input') || document.getElementById('tt-class-search-input')) : document.getElementById('tt-class-search-input');
  if (!dd || !menu) return;

  closeCascadeDropdowns();

  dd.classList.add('is-open');
  if (card) card.classList.add('dropdown-active');
  menu.style.display = 'block';
  if (trigger) trigger.setAttribute('aria-expanded', 'true');

  if (searchInput) {
    searchInput.value = '';
    filterClassDropdown('', searchInput);
    setTimeout(() => searchInput.focus(), 30);
  }

  const activeItem = menu.querySelector('.tt-dropdown-item.selected');
  if (activeItem) {
    activeItem.scrollIntoView({ block: 'nearest' });
  }
}

function closeClassDropdown() {
  closeCascadeDropdowns();
}

function toggleClassDropdown(triggerEl) {
  const card = triggerEl ? triggerEl.closest('.tt-class-selector-card') : getActiveCard();
  const dd = card ? card.querySelector('#tt-class-dropdown') : document.getElementById('tt-class-dropdown');
  if (dd && dd.classList.contains('is-open')) {
    closeCascadeDropdowns();
  } else {
    openClassDropdown(triggerEl);
  }
}

function filterClassDropdown(rawQuery, inputEl) {
  const q = String(rawQuery || '').trim().toLowerCase();
  const dd = inputEl ? inputEl.closest('#tt-class-dropdown') : (getActiveCard()?.querySelector('#tt-class-dropdown') || document.getElementById('tt-class-dropdown'));
  if (!dd) return;
  const list = dd.querySelector('#tt-class-options-list');
  const emptyBox = dd.querySelector('#tt-class-dropdown-empty');
  const emptyQuerySpan = dd.querySelector('#tt-empty-query');
  const clearBtn = dd.querySelector('#tt-class-search-clear');
  const countText = dd.querySelector('#tt-dropdown-count-text');
  if (!list) return;

  const items = list.querySelectorAll('.tt-dropdown-item');
  let matches = 0;
  items.forEach(item => {
    const val = (item.dataset.value || '').toLowerCase();
    const isMatch = !q || val.includes(q);
    item.style.display = isMatch ? 'flex' : 'none';
    if (isMatch) matches++;
  });

  if (clearBtn) clearBtn.style.display = q ? 'flex' : 'none';
  if (countText) {
    const isFiltered = (state.filterDept && state.filterDept !== 'all') || (state.filterBatch && state.filterBatch !== 'all');
    countText.textContent = q ? `${matches} matching class${matches === 1 ? '' : 'es'}` : (isFiltered ? `Filtered Classes (${items.length})` : `Available Classes (${SECTIONS.length})`);
  }
  if (emptyBox) {
    emptyBox.style.display = matches === 0 ? 'flex' : 'none';
    if (emptyQuerySpan) emptyQuerySpan.textContent = rawQuery;
  }
}

function selectClassSection(val, itemEl) {
  if (!val) return;
  const card = itemEl ? itemEl.closest('.tt-class-selector-card') : getActiveCard();
  const hiddenInput = card ? card.querySelector('#section-filter') : document.getElementById('section-filter');
  if (hiddenInput) {
    hiddenInput.value = val;
  }
  const label = card ? card.querySelector('#tt-selected-class-label') : document.getElementById('tt-selected-class-label');
  if (label) label.textContent = val;
  const badgeText = document.querySelector('.tt-class-badge-text');
  if (badgeText) badgeText.textContent = val;
  const classBadge = card ? card.querySelector('#tt-selected-class-badge') : document.getElementById('tt-selected-class-badge');
  if (classBadge) classBadge.textContent = getClassSectionBadge(val);

  const list = card ? card.querySelector('#tt-class-options-list') : document.getElementById('tt-class-options-list');
  if (list) {
    list.querySelectorAll('.tt-dropdown-item').forEach(item => {
      const isSel = item.dataset.value === val;
      item.classList.toggle('selected', isSel);
      item.setAttribute('aria-selected', isSel ? 'true' : 'false');
      const badge = item.querySelector('.tt-dropdown-item-badge');
      const check = item.querySelector('.tt-dropdown-item-check');
      if (badge) badge.style.display = isSel ? 'inline-block' : 'none';
      if (check) check.innerHTML = isSel ? '<re-icon icon="check"></re-icon>' : '';
    });
  }

  closeClassDropdown();
  onSectionChange(val);
}

window.toggleClassDropdown = toggleClassDropdown;
window.openClassDropdown = openClassDropdown;
window.closeClassDropdown = closeClassDropdown;
window.toggleDeptDropdown = toggleDeptDropdown;
window.toggleBatchDropdown = toggleBatchDropdown;
window.selectDepartment = selectDepartment;
window.selectBatch = selectBatch;
window.selectClassSection = selectClassSection;
window.filterClassDropdown = filterClassDropdown;

function toggleFreezePanes() {
  state.freezePanes = !(state.freezePanes !== false);
  if (typeof syncUserStateToDb === 'function') {
    syncUserStateToDb({ prefs: { freezePanes: state.freezePanes } });
  }

  document.querySelectorAll('.timetable-wrap').forEach(el => {
    el.classList.toggle('frozen-panes', state.freezePanes);
  });

  document.querySelectorAll('.btn-freeze-toggle').forEach(btn => {
    btn.classList.toggle('active', state.freezePanes);
    btn.setAttribute('aria-pressed', state.freezePanes ? 'true' : 'false');
    const pill = btn.querySelector('.freeze-pill');
    if (pill) {
      pill.textContent = state.freezePanes ? 'ON' : 'OFF';
      pill.classList.toggle('active', state.freezePanes);
    }
  });

  document.querySelectorAll('.th-freeze-btn').forEach(btn => {
    btn.classList.toggle('active', state.freezePanes);
    btn.title = state.freezePanes
      ? 'Day & Timing frozen on scroll. Click to unfreeze'
      : 'Click to freeze Day & Timing headers on scroll';
  });

  if (typeof showToast === 'function') {
    showToast(state.freezePanes ? 'Day & Timing headers frozen on scroll' : 'Day & Timing headers unfrozen');
  }
}
window.toggleFreezePanes = toggleFreezePanes;

function controls(includeSection = false) {
  return '';
}

function grid(entries, editable) {
  const starts = new Map(entries.map(x => [`${x.day}:${x.period}`, x]));
  const occupied = new Set();
  const isFrozen = state.freezePanes !== false;
  const uniqueSubjKeys = [...new Set((entries || []).map(x => String(x?.subject || '').trim().toLowerCase()).filter(Boolean))].sort();
  const gridColorMap = new Map(uniqueSubjKeys.map((k, idx) => [k, idx]));

  let html = `<div class="timetable-wrap ${isFrozen ? 'frozen-panes' : ''}">
    <table class="tt-grid">
      <thead>
        <tr>
          <th>
            <div class="day-time-head">
              <span>Day / Time</span>
              <button type="button" class="th-freeze-btn ${isFrozen ? 'active' : ''}" id="th-freeze-toggle" title="${isFrozen ? 'Day & Timing frozen on scroll. Click to unfreeze' : 'Click to freeze Day & Timing headers on scroll'}">
                <re-icon icon="pin"></re-icon>
              </button>
            </div>
          </th>
          ${PERIODS.map(p => `<th>
            <div class="period-head">
              <span class="p-name">${esc(p[3] || p[0])}</span>
              <span class="p-time">${esc(format12h(p[1]))} – ${esc(format12h(p[2]))}</span>
            </div>
          </th>`).join('')}
        </tr>
      </thead>
      <tbody>`;

  getActiveDays().forEach(day => {
    html += `<tr>
      <td>
        <div style="display:flex;align-items:center;justify-content:space-between">
          <div class="day-label">${day}</div>
          ${editable ? `<button type="button" class="duplicate-day-btn" data-day="${day}" title="Duplicate ${day}'s schedule to another day"><re-icon icon="clipboard-list"></re-icon></button>` : ''}
        </div>
        <div class="day-date">${state.filterSection || 'Weekly'}</div>
      </td>`;

    let index = 0;
    while (index < PERIODS.length) {
      const period = PERIODS[index];
      if (BREAK_PERIODS.has(period[0])) {
        html += `<td class="break-cell">BREAK</td>`;
        index += 1;
        continue;
      }

      const entry = starts.get(`${day}:${period[0]}`);
      if (entry) {
        const span = Math.max(1, Math.min(Number(entry.duration || 1), PERIODS.length - index));
        const entryId = entry.id || entry._id || (entry.id = uid());
        const isCombined = entry.type === 'Combined' || (Array.isArray(entry.combinedWith) && entry.combinedWith.length > 0);

        // Check if there is an active substitution for this slot (Item 6)
        const pNum = parseInt(period[0].replace(/\D/g, ''), 10) || 1;
        const sub = (state.substitutions || []).find(s =>
          (s.day === day || s.day === entry.day) &&
          (Number(s.period) === pNum || s.periodCode === period[0])
        );

        // Check for active Exam Session overlay
        const examSessionMatch = (state.activeExams || []).reduce((matched, ex) => {
          if (matched || !Array.isArray(ex.sessions)) return matched;
          const s = ex.sessions.find(sess => {
            if (!sess.date) return false;
            const dName = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(sess.date).getDay()];
            if (dName !== day) return false;
            return sess.session === 'AN' ? (pNum >= 6) : (pNum <= 5);
          });
          return s ? { exam: ex, session: s } : null;
        }, null);
        
        // Check if assigned teacher is on approved leave (and no sub assigned yet) (Item 6)
        const tLower = (entry.teacher || '').toLowerCase();
        const teacherOnLeave = !sub && (state.activeLeaves || []).find(l =>
          (l.teacherName || '').toLowerCase() === tLower
        );

        const isSubstituted = Boolean(sub);
        const isSelected = Boolean(state.selectedId && (String(entry.id || entry._id) === String(state.selectedId) || (entryId && String(entryId) === String(state.selectedId))));
        const isPinned = Boolean(entry.pinned);
        const classes = `${entry.type === 'Lab' ? 'lab' : ''} ${isCombined ? 'combined' : ''} ${isSubstituted ? 'substituted' : ''} ${teacherOnLeave ? 'on-leave' : ''} ${isPinned ? 'pinned-slot' : ''} ${subjectTone(entry.subject, gridColorMap)} ${isSelected ? 'selected' : ''}`;
        const displaySub = formatSubjectDisplay(entry.subject);
        const displayRoom = isSubstituted && sub.room ? sub.room : entry.room;
        const pinBadgeHtml = isPinned ? `<span class="slot-pin-badge" title="Pinned slot: locked against moves / autogen (Rule PER-12)"><re-icon icon="pin" size="11"></re-icon></span>` : '';


        let attSession = null;
        let attBadgeHtml = '';
        if (state.activeOverlay === 'attendance' && Array.isArray(state.attendanceOverlaySessions)) {
          const dayShort = (day || '').slice(0, 3).toLowerCase();
          const dayMap = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
          const targetDayNum = dayMap[dayShort];
          attSession = state.attendanceOverlaySessions.find(s => {
            const sKeyDay = String(s.slotKey || '').slice(0, 3).toLowerCase();
            const sDateDay = s.date ? new Date(s.date + 'T00:00:00.000Z').getUTCDay() : -1;
            const matchesDay = sKeyDay === dayShort || sDateDay === targetDayNum;
            const sP = Number(s.periodNumber);
            return matchesDay && (sP === pNum || (pNum >= sP && pNum < sP + Math.max(1, Number(s.span || 1))));
          });

          if (attSession) {
            const isBlock = span > 1;
            const blockLabel = isBlock ? ` (${span}-Hour Block)` : '';
            if (attSession.state === 'marked') {
              attBadgeHtml = `<div class="tt-att-badge marked" style="margin-top:4px;padding:2px 6px;border-radius:4px;font-size:10px;font-weight:700;background:#dcfce7;color:#166534;display:inline-flex;align-items:center;gap:3px;" title="Attendance: ${attSession.present}/${attSession.total} (${attSession.percentage}%)">✓ ${attSession.percentage}%${blockLabel}</div>`;
            } else if (attSession.state === 'pending') {
              attBadgeHtml = `<div class="tt-att-badge pending" style="margin-top:4px;padding:2px 6px;border-radius:4px;font-size:10px;font-weight:700;border:1px solid #fde68a;background:#fffbeb;color:#92400e;display:inline-flex;align-items:center;gap:3px;" title="Scheduled class - attendance pending">○ Pending${blockLabel}</div>`;
            } else if (attSession.state === 'missed') {
              attBadgeHtml = `<div class="tt-att-badge missed" style="margin-top:4px;padding:2px 6px;border-radius:4px;font-size:10px;font-weight:700;background:#fee2e2;color:#dc2626;display:inline-flex;align-items:center;gap:3px;" title="Period ended over 30m ago without attendance submission">! Missed${blockLabel}</div>`;
            } else if (attSession.state === 'substituted') {
              attBadgeHtml = `<div class="tt-att-badge substituted" style="margin-top:4px;padding:2px 6px;border-radius:4px;font-size:10px;font-weight:700;background:#e0f2fe;color:#0369a1;display:inline-flex;align-items:center;gap:3px;" title="Substituted: ${esc(attSession.substituteTeacher)}">⇄ ${esc(attSession.substituteTeacher || 'Substituted')}</div>`;
            } else if (attSession.state === 'holiday' || attSession.state === 'cancelled') {
              attBadgeHtml = `<div class="tt-att-badge holiday" style="margin-top:4px;padding:2px 6px;border-radius:4px;font-size:10px;font-weight:700;background:#f3f4f6;color:#4b5563;display:inline-flex;align-items:center;gap:3px;">⊘ ${esc(attSession.state)}</div>`;
            }
          }
        }

        let subOverlaySlot = null;
        let subOverlayBadgeHtml = '';
        if (state.activeOverlay === 'substitution' && Array.isArray(state.substitutionOverlaySlots)) {
          const dayShort = (day || '').slice(0, 3).toLowerCase();
          const dayMap = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
          const targetDayNum = dayMap[dayShort];
          subOverlaySlot = state.substitutionOverlaySlots.find(s => {
            const sDay = (s.day || '').slice(0, 3).toLowerCase();
            const sDateDay = s.date ? new Date(s.date + 'T00:00:00.000Z').getUTCDay() : -1;
            const matchesDay = sDay === dayShort || sDateDay === targetDayNum;
            const sP = Number(s.periodNumber);
            return matchesDay && (sP === pNum || (pNum >= sP && pNum < sP + Math.max(1, Number(s.span || 1))));
          });

          if (subOverlaySlot) {
            if (subOverlaySlot.status === 'has_substitute') {
              subOverlayBadgeHtml = `<div class="tt-att-badge substituted" style="margin-top:4px;padding:2px 6px;border-radius:4px;font-size:10px;font-weight:700;background:#e0f2fe;color:#0369a1;display:inline-flex;align-items:center;gap:3px;" title="Substitute: ${esc(subOverlaySlot.substituteTeacher)} (for ${esc(subOverlaySlot.scheduledTeacher)})">⇄ Sub: ${esc(subOverlaySlot.substituteTeacher)}</div>`;
            } else if (subOverlaySlot.status === 'needs_substitute') {
              subOverlayBadgeHtml = `<div class="tt-att-badge missed" style="margin-top:4px;padding:2px 6px;border-radius:4px;font-size:10px;font-weight:700;background:#fee2e2;color:#dc2626;display:inline-flex;align-items:center;gap:3px;" title="Scheduled faculty ${esc(subOverlaySlot.scheduledTeacher)} is on leave. Needs substitute!">⚠️ Needs Sub</div>`;
            }
          }
        }

        let attSummary = '';
        let attTone = 'is-info';
        if (attSession) {
          if (attSession.state === 'marked') {
            attSummary = `${attSession.present}/${attSession.total} (${attSession.percentage}%)`;
            attTone = 'is-info';
          } else if (attSession.state === 'pending') {
            attSummary = 'Scheduled · Attendance Pending';
            attTone = 'is-warn';
          } else if (attSession.state === 'missed') {
            attSummary = 'Missed (>30m elapsed)';
            attTone = 'is-danger';
          } else if (attSession.state === 'substituted') {
            attSummary = `Substituted by ${attSession.substituteTeacher || 'Sub'}`;
            attTone = 'is-warn';
          } else {
            attSummary = String(attSession.state || '');
          }
        }

        let lastPeriodRow = period;
        let seenPeriods = 0;
        for (let k = index; k < PERIODS.length; k += 1) {
          const cand = PERIODS[k];
          if (!cand) continue;
          if (!BREAK_PERIODS.has(cand[0])) {
            lastPeriodRow = cand;
            seenPeriods += 1;
            if (seenPeriods >= span) break;
          }
        }
        const slotClockRange = (period && period[1] && lastPeriodRow && lastPeriodRow[2])
          ? `${format12h(period[1])} – ${format12h(lastPeriodRow[2])}`
          : '';
        const hoverId = (typeof TTSlotHover !== 'undefined' && TTSlotHover && typeof TTSlotHover.register === 'function')
          ? TTSlotHover.register({
              ...entry,
              subject: entry.subject || displaySub,
              shortName: entry.shortName || entry.subjectShortName || '',
              teacher: entry.teacher || '',
              room: displayRoom || '',
              className: state.filterSection || entry.section || entry.className || '',
              day,
              period: period[0],
              span,
              clockRange: slotClockRange,
              timingSetCode: entry.timingSetCode || state.timingSetCode || '',
              isCombined,
              pinned: isPinned,
              isSub: isSubstituted || Boolean(subOverlaySlot && subOverlaySlot.status === 'has_substitute'),
              substituteTeacher: (subOverlaySlot && subOverlaySlot.substituteTeacher) || (sub && sub.substituteTeacher) || '',
              teacherOnLeave: Boolean(teacherOnLeave),
              needsSubstitute: Boolean(teacherOnLeave || (subOverlaySlot && subOverlaySlot.status === 'needs_substitute')),
              attendanceSummary: attSummary,
              attendanceTone: attTone,
              isExamOverlay: Boolean(examSessionMatch),
              examTitle: examSessionMatch ? (examSessionMatch.exam && examSessionMatch.exam.title) : '',
              examWindow: examSessionMatch ? `${examSessionMatch.session?.timing?.start || '09:30'}–${examSessionMatch.session?.timing?.end || '12:30'}` : '',
              source: state.env,
              sourceLabel: editable ? 'Development Draft' : (state.env === 'production' ? 'Production Live' : 'Read-Only Preview'),
              actionHint: editable ? 'Click to edit · Drag to move' : 'Read-only view',
              masters: _masterData
            })
          : '';
        const hoverAttr = hoverId ? ` data-slot-hover="${esc(hoverId)}"` : '';

        html += `<td colspan="${span}">
          ${examSessionMatch ? `
          <button type="button" class="slot exam-overlay-slot"${hoverAttr} style="background:#fee2e2;border:1.5px solid #ef4444;color:#991b1b;border-radius:8px;padding:6px;width:100%;height:100%;text-align:left;" title="Exam: ${esc(examSessionMatch.exam.title)} (${esc(examSessionMatch.session.timing?.start || '09:30')}–${esc(examSessionMatch.session.timing?.end || '12:30')})">
            <div style="font-size:9px;font-weight:800;letter-spacing:0.5px;color:#b91c1c;">EXAM SESSION</div>
            <div style="font-size:11px;font-weight:700;margin:2px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(examSessionMatch.session.subjectName || examSessionMatch.exam.title)}</div>
            <div style="font-size:9px;opacity:0.85;">${esc(examSessionMatch.session.timing?.start || '')}–${esc(examSessionMatch.session.timing?.end || '')}</div>
          </button>
          ` : `
          <button type="button" class="slot ${classes}"${hoverAttr} data-entry-id="${entryId}" data-session-id="${attSession ? attSession.sessionId : ''}" data-day="${day}" data-period="${period[0]}" data-slot-key="${day}_${period[0]}" draggable="${editable && !isPinned ? 'true' : 'false'}" aria-label="${esc(displaySub)} ${day}" aria-selected="${isSelected ? 'true' : 'false'}">
            ${pinBadgeHtml}
            <div>
              <div class="slot-subject">${esc(displaySub)}</div>
              ${isSubstituted || (subOverlaySlot && subOverlaySlot.status === 'has_substitute') ? `
                <div class="slot-staff" style="color:#92400e;" title="Substitute: ${esc(subOverlaySlot?.substituteTeacher || sub?.substituteTeacher)}"><re-icon icon="refresh"></re-icon> ${esc(subOverlaySlot?.substituteTeacher || sub?.substituteTeacher)}</div>
              ` : `
                <div class="slot-staff">${esc(entry.teacher || '—')}</div>
                ${teacherOnLeave || (subOverlaySlot && subOverlaySlot.status === 'needs_substitute') ? `
                  <div style="margin-top:2px">
                    <span class="slot-leave-badge" style="background:#fee2e2;color:#b91c1c;border-color:#fca5a5;" title="Faculty is on approved leave (Needs substitute)">
                      <re-icon icon="alert-triangle"></re-icon> Needs Sub
                    </span>
                  </div>
                ` : ''}
              `}
              <div class="slot-room-row">
                ${isCombined ? `<span class="slot-combined-prefix" title="Combined Section">C * </span>` : ''}<span>${esc(displayRoom || '—')}</span>
              </div>
              ${attBadgeHtml}
              ${subOverlayBadgeHtml}
            </div>
            ${editable && canMakeDoubleEntry(entry) ? `<div class="slot-resize-handle" data-entry-id="${entryId}" title="Make a double (2 periods)">⤢</div>` : ''}
          </button>
          `}
        </td>`;

        for (let n = 0; n < span; n += 1) occupied.add(`${day}:${PERIODS[index + n]?.[0]}`);
        index += span;
        continue;
      }

      html += `<td>
        <button type="button" class="slot empty ${editable ? 'slot-add' : 'is-readonly'}" data-day="${day}" data-period="${period[0]}" ${editable ? '' : 'aria-disabled="true"'} title="${editable ? 'Schedule slot' : 'Read-only in Production — switch to Development to edit'}" aria-label="Empty ${day} ${period[0]}">
          ${editable ? '+' : ''}
        </button>
      </td>`;
      index += 1;
    }
    html += '</tr>';
  });

  return `${html}</tbody></table>
    <div class="legend">
      <span><i style="background:#fee2e2;border:1.5px solid #ef4444;display:inline-block;width:12px;height:12px;border-radius:3px"></i>Exam Session Overlay</span>
      <span><i class="subject-color-0"></i>Theory Slots</span>
      <span><i class="purple"></i>Laboratory / Extended Span</span>
      <span><i style="background:#fde68a;border:1.5px solid #d97706;display:inline-block;width:12px;height:12px;border-radius:3px"></i>Substituted Faculty</span>
      <span><i style="background:#fecaca;border:1.5px dashed #dc2626;display:inline-block;width:12px;height:12px;border-radius:3px"></i>Faculty on Leave</span>
      <span><i class="red"></i>Schedule Conflicts</span>
      <span class="grid-note">${entries.length} Slots Scheduled</span>
    </div>
  </div>` + mobileDaySliderView(entries, editable);
}

function mobileDaySliderView(entries, editable) {
  const activeDay = state.mobileSelectedDay || 'Monday';
  const dayEntries = (entries || []).filter(e => String(e.day || '').toLowerCase() === activeDay.toLowerCase());

  return `
    <div class="tt-mobile-day-view" style="display:none;">
      <div class="tt-mobile-day-slider">
        ${DAYS.map(d => `
          <button type="button" class="tt-day-pill ${d.toLowerCase() === activeDay.toLowerCase() ? 'active' : ''}" onclick="selectMobileDay('${d}')">
            <span>${d.slice(0, 3)}</span>
          </button>
        `).join('')}
      </div>

      <div class="tt-mobile-card-list">
        ${PERIODS.filter(p => !BREAK_PERIODS.has(p[0])).map(p => {
          const pNum = parseInt(String(p[0]).replace(/\\D/g, ''), 10) || 1;
          const entry = dayEntries.find(e => Number(e.period) === pNum || String(e.period) === String(p[0]));
          if (!entry) {
            return `
              <div class="tt-period-card is-break">
                <div class="tt-card-time">${esc(p[3] || p[0])} · ${esc(format12h(p[1]))} – ${esc(format12h(p[2]))}</div>
                <div style="font-size:12px;color:#94a3b8;font-style:italic;">No session scheduled</div>
              </div>
            `;
          }

          const isLab = Boolean(entry.isLab || entry.type === 'Lab');
          return `
            <div class="tt-period-card ${isLab ? 'is-lab' : ''}">
              <div class="tt-card-time">
                <span>${esc(p[3] || p[0])} · ${esc(format12h(p[1]))} – ${esc(format12h(p[2]))}</span>
                ${isLab ? '<span style="background:#fef3c7;color:#92400e;padding:1px 6px;border-radius:4px;font-size:10.5px;font-weight:700;">Lab</span>' : ''}
              </div>
              <div class="tt-card-subject">${esc((() => {
                const s = entry.subject || entry.subjectName || 'Subject';
                if (/^[0-9a-fA-F]{24}$/.test(s)) {
                  const m = (_masterData.subjects || []).find(sub => String(sub._id) === s);
                  return m ? ([m.code || m.courseCode, m.shortForm || m.name].filter(Boolean).join(' ') || m.name) : 'Subject';
                }
                return s;
              })())}</div>
              <div class="tt-card-badges">
                ${entry.teacher ? `<span class="tt-card-badge"><re-icon icon="teacher" size="13"></re-icon> ${esc(entry.teacher)}</span>` : ''}
                ${entry.room ? `<span class="tt-card-badge"><re-icon icon="building2" size="13"></re-icon> ${esc(entry.room)}</span>` : ''}
                ${entry.duration && entry.duration > 1 ? `<span class="tt-card-badge">${entry.duration} Hours</span>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
}
window.selectMobileDay = function(day) {
  state.mobileSelectedDay = day;
  render();
};

function emptyState(title, message) {
  const canDev = canAccessDev();
  const showBtn = state.env === 'development' || canDev;
  return `<div class="empty-state">
    <strong>${esc(title)}</strong>
    <p>${esc(message)}</p>
    ${showBtn ? `<button type="button" class="btn-pri btn-add-entry" id="empty-add">+ Add Timetable Entry</button>` : ''}
  </div>`;
}

// ── Views ──

// ── Production Matrix Overlay & Inspector ──
function renderOverlaySelectorBar() {
  const currentOverlay = state.activeOverlay || 'none';
  const weekLabel = state.overlayWeekLabel || 'Current Week';

  return `
    <div class="tt-overlay-bar" style="background:#fff;border:1px solid #e2e8f0;padding:8px 16px;border-radius:8px;margin-bottom:12px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
      <div style="display:flex;align-items:center;gap:10px;">
        <span style="font-size:12px;font-weight:700;color:#64748b;letter-spacing:0.5px;">OVERLAY:</span>
        <select id="tt-overlay-select" onchange="window.setMatrixOverlay(this.value)" style="font-size:12px;font-weight:600;padding:4px 10px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;">
          <option value="none" ${currentOverlay === 'none' ? 'selected' : ''}>None</option>
          <option value="attendance" ${currentOverlay === 'attendance' ? 'selected' : ''}>Attendance Live Overlay</option>
          <option value="substitution" ${currentOverlay === 'substitution' ? 'selected' : ''}>Substitution Overlay</option>
        </select>
      </div>
      ${(currentOverlay === 'attendance' || currentOverlay === 'substitution') ? `
      <div style="display:flex;align-items:center;gap:8px;">
        <button type="button" class="btn-out" onclick="window.navigateOverlayWeek(-1)" style="padding:4px 10px;font-size:12px;cursor:pointer;">◀ Prev Week</button>
        <span style="font-size:12px;font-weight:700;padding:0 4px;color:#1e293b;">${esc(weekLabel)}</span>
        <button type="button" class="btn-out" onclick="window.navigateOverlayWeek(1)" style="padding:4px 10px;font-size:12px;cursor:pointer;">Next Week ▶</button>
        <button type="button" class="btn-out" onclick="window.navigateOverlayWeek(0)" style="padding:4px 10px;font-size:12px;cursor:pointer;">Today</button>
      </div>
      ` : ''}
    </div>
  `;
}

window.setMatrixOverlay = async function(val) {
  state.activeOverlay = val;
  if (val === 'attendance') {
    await window.loadAttendanceOverlayData();
  } else if (val === 'substitution') {
    await window.loadSubstitutionOverlayData();
  }
  render();
};

window.navigateOverlayWeek = async function(delta) {
  if (delta === 0) {
    state.overlayWeekOffset = 0;
  } else {
    state.overlayWeekOffset = (state.overlayWeekOffset || 0) + delta;
  }
  if (state.activeOverlay === 'attendance') {
    await window.loadAttendanceOverlayData();
  } else if (state.activeOverlay === 'substitution') {
    await window.loadSubstitutionOverlayData();
  }
  render();
};

window.loadSubstitutionOverlayData = async function() {
  const currentClassId = state.filterSection || state.currentClassId || '';
  const resolvedClass = (state.classes || []).find(c =>
    c.name === currentClassId || c.classTrackId === currentClassId || String(c._id) === currentClassId
  );
  const targetId = resolvedClass ? String(resolvedClass._id) : currentClassId;
  if (!targetId) return;

  const offset = state.overlayWeekOffset || 0;
  const d = new Date();
  d.setDate(d.getDate() + (offset * 7));
  const day = d.getDay();
  const diffToMon = day === 0 ? -6 : 1 - day;
  const mon = new Date(d);
  mon.setDate(d.getDate() + diffToMon);
  const sat = new Date(mon);
  sat.setDate(mon.getDate() + 5);

  const fromStr = mon.toISOString().slice(0, 10);
  const toStr = sat.toISOString().slice(0, 10);

  const monLabel = mon.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  const satLabel = sat.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  state.overlayWeekLabel = `${monLabel} – ${satLabel}`;

  try {
    const res = await apiCall('GET', `/timetable/section/${encodeURIComponent(targetId)}/substitution-overlay?from=${fromStr}&to=${toStr}`);
    if (res && res.ok && res.data) {
      state.substitutionOverlaySlots = res.data.slots || [];
    }
  } catch (err) {
    console.warn('[Substitution Overlay] Failed to load data:', err);
  }
};

window.loadAttendanceOverlayData = async function() {
  const currentClassId = state.filterSection || state.currentClassId || '';
  const resolvedClass = (state.classes || []).find(c =>
    c.name === currentClassId || c.classTrackId === currentClassId || String(c._id) === currentClassId
  );
  const targetId = resolvedClass ? String(resolvedClass._id) : currentClassId;
  if (!targetId) return;

  const offset = state.overlayWeekOffset || 0;
  const d = new Date();
  d.setDate(d.getDate() + (offset * 7));
  const day = d.getDay();
  const diffToMon = day === 0 ? -6 : 1 - day;
  const mon = new Date(d);
  mon.setDate(d.getDate() + diffToMon);
  const sat = new Date(mon);
  sat.setDate(mon.getDate() + 5);

  const fromStr = mon.toISOString().slice(0, 10);
  const toStr = sat.toISOString().slice(0, 10);

  const monLabel = mon.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  const satLabel = sat.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  state.overlayWeekLabel = `${monLabel} – ${satLabel}`;

  try {
    const res = await apiCall('GET', `/timetable/section/${encodeURIComponent(targetId)}/attendance-overlay?from=${fromStr}&to=${toStr}`);
    if (res && res.ok && res.data) {
      state.attendanceOverlaySessions = res.data.sessions || [];
    }
  } catch (err) {
    console.warn('[Attendance Overlay] Failed to load data:', err);
  }
};

window.openAttendanceInspector = function(sessionId) {
  const sess = (state.attendanceOverlaySessions || []).find(s => String(s.sessionId) === String(sessionId));
  if (!sess) return;

  document.getElementById('tt-att-inspector-modal')?.remove();

  const overlayBackdrop = document.createElement('div');
  overlayBackdrop.className = 'modal-bg open';
  overlayBackdrop.id = 'tt-att-inspector-modal';
  overlayBackdrop.style.zIndex = '10500';

  const modalHtml = `
    <div class="modal" style="max-width:440px;width:90%;border-radius:12px;padding:24px;background:#fff;box-shadow:0 20px 25px -5px rgba(0,0,0,0.1),0 10px 10px -5px rgba(0,0,0,0.04);position:relative;">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;">
        <div>
          <div style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:0.5px;">Attendance Inspector</div>
          <h3 style="font-size:16px;font-weight:700;margin:4px 0 0;color:#0f172a;">${esc(sess.subjectName || 'Class Session')}</h3>
        </div>
        <button type="button" class="btn-out" onclick="document.getElementById('tt-att-inspector-modal')?.remove()" style="padding:4px 8px;font-size:12px;cursor:pointer;">✕</button>
      </div>

      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 16px;margin-bottom:16px;">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
          <span style="font-size:12px;color:#64748b;">Schedule</span>
          <span style="font-size:12px;font-weight:600;">${esc(sess.slotKey || 'Slot')} · Period ${sess.periodNumber} (${esc(sess.start || '')}–${esc(sess.end || '')})</span>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
          <span style="font-size:12px;color:#64748b;">Faculty</span>
          <span style="font-size:12px;font-weight:600;">${esc(sess.actualTeacher?.name || sess.scheduledTeacher?.name || '—')}</span>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
          <span style="font-size:12px;color:#64748b;">Room</span>
          <span style="font-size:12px;font-weight:600;">${esc(sess.room || '—')}</span>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span style="font-size:12px;color:#64748b;">Attendance State</span>
          <span style="font-size:12px;font-weight:700;text-transform:capitalize;color:${sess.state === 'marked' ? '#166534' : (sess.state === 'missed' ? '#dc2626' : '#92400e')}">${esc(sess.state)}</span>
        </div>
      </div>

      ${sess.state === 'marked' ? `
      <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:12px 16px;margin-bottom:16px;">
        <div style="font-size:13px;font-weight:700;color:#166534;margin-bottom:4px;">${sess.present} Present / ${sess.total} Total (${sess.percentage}%)</div>
        <div style="font-size:11px;color:#15803d;">Marked by: ${esc(sess.markedBy || 'Teacher')} ${sess.markedAt ? 'at ' + new Date(sess.markedAt).toLocaleTimeString() : ''}</div>
      </div>
      ` : ''}

      <div style="display:flex;gap:10px;justify-content:flex-end;">
        <button type="button" class="btn-out" onclick="document.getElementById('tt-att-inspector-modal')?.remove()" style="cursor:pointer;">Close</button>
        <a href="${sess.markAttendanceUrl}" class="btn-pri" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer;">
          Open Full Attendance Session &rarr;
        </a>
      </div>
    </div>
  `;

  overlayBackdrop.innerHTML = modalHtml;
  document.body.appendChild(overlayBackdrop);
  const closeInspector = () => {
    document.removeEventListener('keydown', onInspectorKey);
    overlayBackdrop.remove();
  };
  const onInspectorKey = (e) => { if (e.key === 'Escape') closeInspector(); };
  document.addEventListener('keydown', onInspectorKey);
  overlayBackdrop.addEventListener('click', (e) => { if (e.target === overlayBackdrop) closeInspector(); });
  overlayBackdrop.querySelectorAll('button.btn-out').forEach(b => b.addEventListener('click', closeInspector));
  return;

  overlayBackdrop.innerHTML = modalHtml;
  document.body.appendChild(overlayBackdrop);
};

function productionView() {
  const entries = activeEntries();
  const canDev = canAccessDev();
  const draftBtn = canDev ? `<button type="button" class="btn-pri" id="compare-draft" title="Viewing Live Published Timetable — Production is read-only. Edit drafts in Development.">Switch to Draft Editor <re-icon icon="arrow-right"></re-icon></button>` : '';
  const actionsHtml = [
    button('Export View (CSV)', 'btn-out', 'export-btn'),
    draftBtn
  ].filter(Boolean).join('');

  return heading('Live Production Schedule', 'Production Timetable', 'Published timetable stored in Muster cloud database', actionsHtml) +
    renderClassSelectorBar() +
    renderOverlaySelectorBar() +
    renderAcademicCalendarBar() +
    renderKpis(entries) +
    `<div class="panel">
      <div class="panel-head">
        <div>
          <h2>${esc(state.filterSection || 'Institutional Schedule')}</h2>
          <p>Read-only synchronized weekly matrix for teachers and students.</p>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">

          ${state.prodTrackId ? `<span class="pill" title="Production id">${esc(state.prodTrackId)}</span>` : ''}
          <span class="pill"><re-icon icon="check"></re-icon> Live Production</span>
        </div>
      </div>
      <div class="panel-body">
        ${entries.length ? grid(entries, false) : emptyState('No published slots for this section', 'Switch to Development mode to build and publish a timetable for this class.')}
      </div>
    </div>
    <div id="tt-history-module-container" style="display: none; margin-top: 24px;"></div>` +
    renderTeachingPeriodsCoverage(entries, true);
}

function editorView() {
  const entries = activeEntries();
  const caps = state.workspaceCapabilities || null;
  const isReadOnlyAdmin = isUserAdminOrPrincipalReadOnly();
  const isViewOnlyShare = Boolean(isReadOnlyAdmin || (caps && !(caps.canEditSlots || caps.canFillSlots)));
  const isSubmittedDraft = state.draftTemplateStatus === 'pending_approval' || state.draftState === 'submitted';
  const isPending = isSubmittedDraft || isViewOnlyShare;
  const canShareWs = Boolean(!isReadOnlyAdmin && state.devWorkspaceId && (caps ? caps.canShare : isCurrentUserClassCoordinator()));
  const canAutogenWs = Boolean(!isReadOnlyAdmin && (caps ? caps.canRunAutogen : isUserTTC(state.user || (typeof getUser === 'function' ? getUser() : null))));
  const canSubmitWs = Boolean(!isReadOnlyAdmin && (caps ? caps.canSubmit : isUserTTC(state.user || (typeof getUser === 'function' ? getUser() : null))));
  const canOpenComments = Boolean(!isReadOnlyAdmin && state.devWorkspaceId && (caps ? caps.canView : true));
  const isProdFallback = state.devSource === 'production';
  const currentTabId = window.workspace?.activeTabId;
  const tabWorkspaceId = activeTabWorkspaceId();
  const draftPill = `${state.devDraftTrackId ? `<span class="pill" title="Draft id">${esc(state.devDraftTrackId)}</span>` : ''}<span class="pill">${tabWorkspaceId ? 'Workspace draft' : 'Main draft'}</span>`;
  const activeTd = (currentTabId && state.tabData) ? state.tabData[currentTabId] : null;
  const showBlankGrid = Boolean(state.showEmptyGrid || (activeTd && activeTd.showEmptyGrid) || (state.showEmptyGridSections && state.showEmptyGridSections.has(state.filterSection)));
  const isFrozen = state.freezePanes !== false;

  let bannerHtml = '';
  if (isViewOnlyShare) {
    bannerHtml = `
      <div class="tt-banner tt-banner--pending" style="display:flex;align-items:center;justify-content:space-between;background:var(--gLt,#e8f5e9);border:1px solid #a5d6a7;color:var(--gD,#1b5e20);padding:10px 18px;border-radius:10px;margin-bottom:14px;font-size:13px;font-weight:500;">
        <div style="display:flex;align-items:center;gap:10px;">
          <re-icon icon="eye" size="16"></re-icon>
          <span><b>Shared Draft (${caps?.isHod ? 'HoD Review' : esc(caps?.shareLevel || 'View-only')}).</b> Right-click any slot or click Comments to review without direct editing.</span>
        </div>
      </div>`;
  } else if (isSubmittedDraft) {
    bannerHtml = `
      <div class="tt-banner tt-banner--pending" style="display:flex;align-items:center;justify-content:space-between;background:#fef3c7;border:1px solid #fde68a;color:#92400e;padding:12px 18px;border-radius:10px;margin-bottom:14px;font-size:13px;font-weight:500;">
        <div style="display:flex;align-items:center;gap:10px;">
          <span style="font-size:18px"><re-icon icon="hourglass"></re-icon></span>
          <span><b>Submitted for HoD verification (Read-Only).</b> Editing and pasting are locked until approved, rejected, or withdrawn.</span>
        </div>
        <button type="button" class="btn-out" onclick="switchTab('approvals')" style="padding:5px 12px;font-size:12px;background:#fff;border-color:#f59e0b;color:#b45309;font-weight:600;white-space:nowrap;">View in Approvals</button>
      </div>`;
  } else if (isProdFallback) {
    bannerHtml = `
      <div class="tt-banner tt-banner--prod-fallback" style="display:flex;align-items:center;gap:10px;background:#e0f2fe;border:1px solid #bae6fd;color:#0369a1;padding:12px 18px;border-radius:10px;margin-bottom:14px;font-size:13px;">
        <span style="font-size:18px"><re-icon icon="info-circle"></re-icon></span>
        <span><b>No draft exists. Editing from live production copy.</b> Saving will create your draft.</span>
      </div>`;
  }

  // Workspace draft banner (#tt-workspace-draft-banner) intentionally omitted for a cleaner grid header.

  return `<div class="tt-editor-toolbar">
    ${!isViewOnlyShare ? `
    <!-- History Segmented Group -->
    <div class="tt-tb-seg" role="group" aria-label="History">
      <button type="button" class="tt-tb-btn is-ghost btn-undo" id="undo-btn" ${!(state.devHistory && state.devHistory.canUndo) || isPending ? 'disabled' : ''} title="Undo last change (Ctrl+Z)"><re-icon icon="undo" size="14"></re-icon><span>Undo</span></button>
      <button type="button" class="tt-tb-btn is-ghost btn-redo" id="redo-btn" ${!(state.devHistory && state.devHistory.canRedo) || isPending ? 'disabled' : ''} title="Redo last change (Ctrl+Y)"><re-icon icon="undo" size="14" style="transform:scaleX(-1);"></re-icon><span>Redo</span></button>
    </div>

    <div class="tt-toolbar-divider" aria-hidden="true"></div>

    <!-- Build Group -->
    <div class="tt-tb-group" role="group" aria-label="Build schedule">
      <button type="button" class="tt-tb-btn is-soft btn-add-entry" id="add-entry-btn" ${isPending ? 'disabled' : ''}><re-icon icon="plus" size="14"></re-icon><span>Add Entry</span></button>
      ${canAutogenWs ? `<button type="button" class="tt-tb-btn is-subtle btn-autogen" id="autogen-btn" ${isPending ? 'disabled' : ''} title="Open AutoGen Studio"><re-icon icon="sparkles" size="14"></re-icon><span>Auto-Generate</span></button>` : ''}
    </div>

    <div class="tt-toolbar-divider" aria-hidden="true"></div>

    <!-- Draft Management -->
    <div class="tt-tb-group" role="group" aria-label="Draft actions">
      <button type="button" class="tt-tb-btn is-danger-ghost btn-clear-draft" id="clear-draft-btn" ${isPending ? 'disabled' : ''} title="Clear all slots in current draft"><re-icon icon="trash2" size="14"></re-icon><span>Clear Draft</span></button>
      <button type="button" class="tt-tb-btn is-ghost btn-reset-draft" id="reset-draft" ${isPending ? 'disabled' : ''} title="Reset to Production"><re-icon icon="refresh" size="14"></re-icon><span>Reset to Production</span></button>
    </div>
    ` : ''}

    <!-- Collaboration, Diffs & Primary Publish CTA -->
    <div class="tt-editor-toolbar-right">
      <div class="tt-tb-seg" role="group" aria-label="Review and share">
        ${canOpenComments ? '<button type="button" class="tt-tb-btn is-ghost" id="comments-ws-btn" title="Open workspace slot comments"><re-icon icon="message-square" size="14"></re-icon><span>Comments</span></button>' : ''}
        ${canShareWs ? '<button type="button" class="tt-tb-btn is-ghost is-accent" id="share-ws-btn" title="Manage workspace sharing &amp; collaborator links"><re-icon icon="users" size="14"></re-icon><span>Share</span></button>' : ''}
        <button type="button" class="tt-tb-btn is-ghost" id="view-compare-btn" title="Compare draft against live production"><re-icon icon="columns" size="14"></re-icon><span>Compare Diffs</span></button>
      </div>
      ${canSubmitWs ? `<button type="button" class="tt-tb-btn is-primary btn-publish-draft" id="publish-draft">
        ${state.draftTemplateStatus === 'pending_approval' ? '<re-icon icon="clipboard-list" size="14"></re-icon><span>View in Approvals</span>' : (tabWorkspaceId ? '<re-icon icon="rocket" size="14"></re-icon><span>Publish workspace</span>' : '<re-icon icon="rocket" size="14"></re-icon><span>Save / Publish</span>')}
      </button>` : ''}
    </div>
  </div>` +
  bannerHtml +
  `<div class="panel editor-panel">
    <div class="panel-head">
      <div>
        <h2>${esc(state.filterSection || 'Select a section')} — Draft Schedule</h2>
        <p>${isPending ? 'Viewing locked draft submitted for HoD verification.' : 'Click slot to edit. Drag and drop to reschedule. Hold Ctrl/Cmd while dragging to copy. Click + on empty cells to allocate.'}</p>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        ${draftPill}
        <span class="pill pri">${entries.length} Slots</span>
      </div>
    </div>
    <div class="panel-body">
      ${(entries.length || showBlankGrid) ? grid(entries, !isPending) : emptyState('Your draft is empty', `Click "+ Add Entry" or use "Auto-Generate" to build a timetable for this class.${(state.production || []).length ? ' "Reset to Production" starts from the live timetable.' : ''}`)}
    </div>
  </div>` +
  renderTeachingPeriodsCoverage(entries, isPending ? true : false);
}

function listView(title, sub, entries) {
  return heading('Tabular Analytics', title, sub, button('Export Table (CSV)', 'btn-out', 'export-btn')) +
    renderClassSelectorBar() +
    `<div class="panel">
      <div class="panel-head">
        <div>
          <h2>${entries.length} Filtered Entries</h2>
          <p>Derived in real-time from active timetable state.</p>
        </div>
        ${statusPill()}
      </div>
      ${entries.length ? `<table class="table">
        <thead>
          <tr>
            <th>Day &amp; Time (12h)</th>
            <th>Subject</th>
            <th>Teaching Faculty</th>
            <th>Section</th>
            <th>Room</th>
            <th>Type</th>
          </tr>
        </thead>
        <tbody>
          ${entries.map(x => `<tr>
            <td>
              <b>${x.day}</b><br>
              <small style="font-family:'DM Mono',monospace;color:var(--tmu)">${spanTimeFor(x.period, x.duration)}</small>
            </td>
            <td><b>${esc(x.subject)}</b></td>
            <td><re-icon icon="user"></re-icon> ${esc(x.teacher)}</td>
            <td><re-icon icon="chalkboard"></re-icon> ${esc(x.section)}</td>
            <td><re-icon icon="pin"></re-icon> ${esc(x.room)}</td>
            <td><span class="pill ${x.type === 'Lab' ? 'warn' : ''}">${x.type}</span></td>
          </tr>`).join('')}
        </tbody>
      </table>` : emptyState('No matching records', 'Adjust filters or add slots in Development mode.')}
    </div>`;
}

function getTeacherDeptCode(teacherName) {
  if (!teacherName || teacherName.toLowerCase() === 'all') return '';
  const teachersList = (_masterData && _masterData.teachers) || [];
  const target = String(teacherName).toLowerCase().trim();

  const tObj = teachersList.find(t => {
    const fn = (t.fullName || '').toLowerCase().trim();
    const nm = (t.name || '').toLowerCase().trim();
    const un = (t.username || '').toLowerCase().trim();
    return fn === target || nm === target || un === target;
  });

  if (tObj) {
    if (tObj.deptCode) return String(tObj.deptCode).trim().toUpperCase();
    if (tObj.dept && tObj.dept.length <= 6) return String(tObj.dept).trim().toUpperCase();
    if (tObj.department && tObj.department.length <= 6) return String(tObj.department).trim().toUpperCase();

    const depts = (_masterData && _masterData.departments) || [];
    const deptId = tObj.deptId ? (typeof tObj.deptId === 'object' && tObj.deptId._id ? tObj.deptId._id : tObj.deptId) : '';
    if (deptId && depts.length) {
      const d = depts.find(dep => String(dep._id) === String(deptId) || String(dep.id) === String(deptId));
      if (d && d.code) return String(d.code).trim().toUpperCase();
    }

    if (tObj.department && depts.length) {
      const d = depts.find(dep => dep.name && dep.name.toLowerCase().trim() === tObj.department.toLowerCase().trim());
      if (d && d.code) return String(d.code).trim().toUpperCase();
    }

    if (tObj.department) {
      const cleaned = tObj.department.replace(/engineering|department/gi, '').trim();
      if (cleaned.length <= 6 && cleaned.length > 0) return cleaned.toUpperCase();
    }
  }

  // Fallback 1: check active timetable entries for this teacher to infer department
  if (state && Array.isArray(state.entries)) {
    const entry = state.entries.find(e => (e.teacher || '').toLowerCase().trim() === target && e.section);
    if (entry && entry.section) {
      const match = entry.section.match(/\b([A-Za-z]{2,5})\b/);
      if (match) return match[1].toUpperCase();
    }
  }

  // Fallback 2: check if current filtered department is set
  if (state && state.filterDept && state.filterDept !== 'all') {
    return state.filterDept.toUpperCase();
  }

  // Fallback 3: check if single department exists in masterData
  const depts = (_masterData && _masterData.departments) || [];
  if (depts.length === 1 && depts[0].code) {
    return depts[0].code.toUpperCase();
  }

  return 'CSE';
}

function renderFacultySelectorCard(selectedTeacher, teachers, statPillsHtml = '') {
  const isAll = !selectedTeacher || selectedTeacher.toLowerCase() === 'all';
  const currentFacultyLabel = isAll ? 'All Teaching Faculty' : selectedTeacher;
  const currentFacultyDept = !isAll ? (getTeacherDeptCode(selectedTeacher) || 'Faculty') : '';
  const triggerBadge = isAll ? `${teachers.length} Faculty` : currentFacultyDept;

  return `
    <div class="tt-class-selector-card" id="tt-faculty-selector-card">
      <div class="tt-class-selector-left" onclick="event.stopPropagation(); toggleFacultyDropdown(this);" style="cursor:pointer;" title="Click to search and select faculty">
        <div class="tt-class-selector-icon"><re-icon icon="user"></re-icon></div>
        <div class="tt-class-selector-details">
          <div class="tt-class-selector-label">Teaching Faculty Matrix</div>
          <div class="tt-class-selector-sub">Filter individual instructor workload, timetable or view institutional overview</div>
        </div>
      </div>

      <div class="tt-class-selector-right">
        <!-- CUSTOM SEARCHABLE FACULTY DROPDOWN (Class Matrix Style) -->
        <div class="tt-custom-dropdown" id="tt-faculty-dropdown">
          <input type="hidden" id="faculty-filter" value="${esc(selectedTeacher)}">
          
          <div class="tt-dropdown-trigger" id="tt-faculty-dropdown-trigger" onclick="event.stopPropagation(); toggleFacultyDropdown(this);" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false" title="Click to search and select faculty">
            <div class="tt-dropdown-trigger-left">
              <span class="tt-dropdown-trigger-icon">${isAll ? '<re-icon icon="users"></re-icon>' : '<re-icon icon="user"></re-icon>'}</span>
              <span class="tt-dropdown-trigger-text" id="tt-selected-faculty-label">${esc(currentFacultyLabel)}</span>
            </div>
            <div class="tt-dropdown-trigger-right">
              <span class="tt-dropdown-trigger-badge">${esc(triggerBadge)}</span>
              <span class="tt-dropdown-trigger-arrow">▾</span>
            </div>
          </div>

          <div class="tt-dropdown-menu" id="tt-faculty-dropdown-menu" role="listbox" style="display:none;">
            <div class="tt-dropdown-search-box">
              <span class="tt-dropdown-search-icon"><re-icon icon="search"></re-icon></span>
              <input type="text" class="tt-dropdown-search-input" id="tt-faculty-search-input" oninput="filterFacultyDropdown(this.value, this)" placeholder="Search faculty by name, department… (e.g. CSE)" autocomplete="off" spellcheck="false">
              <button type="button" class="tt-dropdown-search-clear" id="tt-faculty-search-clear" onclick="event.stopPropagation(); const si = this.closest('.tt-custom-dropdown').querySelector('.tt-dropdown-search-input'); if(si){ si.value=''; filterFacultyDropdown('', si); si.focus(); }" style="display:none;" title="Clear search"><re-icon icon="x"></re-icon></button>
            </div>

            <div class="tt-dropdown-menu-header">
              <span class="tt-dropdown-menu-header-title" id="tt-faculty-dropdown-count-text">Available Faculty (${teachers.length})</span>
              <span class="tt-dropdown-menu-header-hint">Click or press Enter</span>
            </div>

            <div class="tt-dropdown-list" id="tt-faculty-options-list">
              <!-- 'ALL' FEATURE OPTION -->
              <div class="tt-dropdown-item ${isAll ? 'selected' : ''}" data-value="all" data-dept="all" data-search="all teaching faculty" onclick="event.stopPropagation(); selectFaculty('all');" role="option" aria-selected="${isAll ? 'true' : 'false'}">
                <div class="tt-dropdown-item-left">
                  <span class="tt-dropdown-item-dot" style="${isAll ? 'background:var(--gD,#1b5e20);' : ''}"></span>
                  <span class="tt-dropdown-item-text" style="font-weight:700;"><re-icon icon="users"></re-icon> All Teaching Faculty</span>
                </div>
                <div class="tt-dropdown-item-right">
                  <span class="tt-dropdown-item-badge">All</span>
                  <span class="tt-dropdown-item-check">${isAll ? '<re-icon icon="check"></re-icon>' : ''}</span>
                </div>
              </div>

              <!-- INDIVIDUAL TEACHERS -->
              ${teachers.map(t => {
                const isSelected = !isAll && t.toLowerCase() === selectedTeacher.toLowerCase();
                const dept = getTeacherDeptCode(t) || 'CSE';
                return `<div class="tt-dropdown-item ${isSelected ? 'selected' : ''}" data-value="${esc(t)}" data-dept="${esc(dept)}" data-search="${esc(t)} ${esc(dept)}" onclick="event.stopPropagation(); selectFaculty('${esc(t)}');" role="option" aria-selected="${isSelected ? 'true' : 'false'}">
                  <div class="tt-dropdown-item-left">
                    <span class="tt-dropdown-item-dot"></span>
                    <span class="tt-dropdown-item-text">${esc(t)}</span>
                  </div>
                  <div class="tt-dropdown-item-right">
                    <span class="tt-dropdown-item-badge">${esc(dept)}</span>
                    <span class="tt-dropdown-item-check">${isSelected ? '<re-icon icon="check"></re-icon>' : ''}</span>
                  </div>
                </div>`;
              }).join('')}
            </div>

            <div class="tt-dropdown-empty" id="tt-faculty-dropdown-empty" style="display:none;">
              <span class="tt-dropdown-empty-icon"><re-icon icon="search"></re-icon></span>
              <div class="tt-dropdown-empty-title">No matching faculty found</div>
              <div class="tt-dropdown-empty-desc">No instructor matches "<span id="tt-empty-faculty-query"></span>"</div>
            </div>
          </div>
        </div>

        <!-- STAT PILLS -->
        <div class="tt-faculty-stat-pills">
          ${statPillsHtml}
        </div>
      </div>
    </div>
  `;
}

function dashboardView() {
  if (window.TTWorkloadView && typeof window.TTWorkloadView.render === 'function') {
    const activeUser = state.user || (typeof getUser === 'function' ? getUser() : null) || {};
    return window.TTWorkloadView.render({
      env: state.env,
      workloadTab: state.workloadTab,
      selectedFaculty: state.selectedFaculty,
      filterSection: state.filterSection,
      TEACHERS,
      getAllClassesEntries,
      getAnnotatedTeacherViewEntries,
      buildClientRuleContext: typeof buildClientRuleContext === 'function' ? buildClientRuleContext : null,
      getTeacherSummaryData,
      getTeacherPolicyLimits,
      getTeacherDeptCode,
      classes: (_masterData && _masterData.classes) || [],
      timingSets: typeof TIMING_SETS !== 'undefined' ? TIMING_SETS : [],
      renderTeacherWeeklyGrid,
      heading,
      button,
      emptyState,
      selectFaculty,
      selectWorkloadTab,
      filterFacultyDropdown,
      canEditSettings: canAccessApprovals(activeUser),
      departments: (_masterData && _masterData.departments) || [],
      workloadPolicies: (_masterData && _masterData.workloadPolicies) || [],
      userDeptId: (activeUser.deptId && (activeUser.deptId._id || activeUser.deptId)) || '',
      saveWorkloadPolicy: async (deptId, designationRules) => {
        if (typeof dbToast === 'function') dbToast('Saving workload policy…', 'saving');
        try {
          const res = await apiCall('PUT', `/workload-policy/${encodeURIComponent(deptId)}`, { designationRules });
          const saved = (res && res.data) || res;
          if (saved && saved.deptId) {
            const dId = String(saved.deptId._id || saved.deptId);
            const list = Array.isArray(_masterData.workloadPolicies) ? _masterData.workloadPolicies : [];
            const idx = list.findIndex(p => String((p.deptId && (p.deptId._id || p.deptId)) || '') === dId);
            if (idx >= 0) list[idx] = saved;
            else list.push(saved);
            _masterData.workloadPolicies = list;
            if (!_masterData.workloadPolicyByDept) _masterData.workloadPolicyByDept = {};
            const map = {};
            (saved.designationRules || []).forEach(r => {
              if (!r || !r.designation) return;
              const rec = {
                designation: r.designation,
                weeklyMin: r.minPerWeek ?? null,
                weeklyMax: r.maxPerWeek ?? null,
                minPerWeek: r.minPerWeek ?? null,
                maxPerWeek: r.maxPerWeek ?? null,
                floor: r.floorLoad ?? 0,
                floorLoad: r.floorLoad ?? 0
              };
              map[r.designation] = rec;
              map[String(r.designation).toLowerCase()] = rec;
            });
            _masterData.workloadPolicyByDept[dId] = map;
          }
          if (typeof dbToast === 'function') dbToast('Workload policy saved.', 'success');
          render();
          return saved;
        } catch (err) {
          if (typeof dbToast === 'function') dbToast((err && err.message) || 'Failed to save workload policy.', 'error');
          throw err;
        }
      }
    });
  }

  const entries = getAllClassesEntries();
  const isScheduleTab = state.workloadTab === 'schedule';
  const isWorkloadTab = !isScheduleTab;

  const subNav = `<div class="report-sub-nav">
    <button type="button" class="report-sub-btn ${isWorkloadTab ? 'active' : ''}" id="tab-workload-fac"><re-icon icon="grid"></re-icon> Workload Distribution</button>
    <button type="button" class="report-sub-btn ${isScheduleTab ? 'active' : ''}" id="tab-workload-sch"><re-icon icon="calendar"></re-icon> Timetable Schedule</button>
  </div>`;

  const annotatedAll = getAnnotatedTeacherViewEntries(entries);
  const rawTeachers = TEACHERS && TEACHERS.length ? TEACHERS : [...new Set((annotatedAll || []).map(e => e.teacher).filter(Boolean))];
  const teachers = [...new Set(rawTeachers)].filter(Boolean).sort((a, b) => a.localeCompare(b));
  const ctxForWl = typeof buildClientRuleContext === 'function' ? buildClientRuleContext(annotatedAll) : null;

  const isAll = !state.selectedFaculty || state.selectedFaculty.toLowerCase() === 'all';
  const selectedTeacher = isAll ? 'all' : state.selectedFaculty;

  if (isScheduleTab) {
    const teacherEntries = isAll
      ? annotatedAll
      : annotatedAll.filter(e => (e.teacher || '').toLowerCase() === selectedTeacher.toLowerCase());

    const singleSum = isAll ? null : getTeacherSummaryData(selectedTeacher, annotatedAll, ctxForWl);
    let statPillsHtml;
    if (isAll) {
      const totalUniqueWorkload = teachers.reduce((acc, name) => acc + getTeacherSummaryData(name, annotatedAll, ctxForWl).workload, 0);
      const sections = new Set(annotatedAll.map(e => e.section).filter(Boolean));
      const rooms = new Set(annotatedAll.map(e => e.room).filter(Boolean));
      statPillsHtml = `
        <span class="pill pri"><b>${teachers.length}</b> Faculty</span>
        <span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7;"><b>${totalUniqueWorkload}</b> Workload hrs/wk</span>
        <span class="pill" style="background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe;">${sections.size} Section(s)</span>
        <span class="pill" style="background:#f5f3ff;color:#6d28d9;border-color:#ddd6fe;">${rooms.size} Room(s)</span>
      `;
    } else {
      const capTxt = (singleSum.hasPolicy && singleSum.allowedMax !== null) ? String(singleSum.allowedMax) : '—';
      statPillsHtml = `
        <span class="pill pri"><b>${singleSum.totalLoad}</b> / ${esc(capTxt)} Total Load</span>
        <span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7;"><b>${singleSum.workload}h</b> Work + <b>${singleSum.prepLoad}</b> Prep</span>
        <span class="pill" style="background:#f0fdf4;color:#166534;border-color:#bbf7d0;"><b>${singleSum.theoryHours}h</b> Theory</span>
        <span class="pill warn"><b>${singleSum.labHours}h</b> Lab</span>
        <span class="pill" style="background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe;">${singleSum.sections.size} Section(s)</span>
      `;
    }

    return heading('Faculty Timetable Matrix', 'Faculty Weekly Schedule', 'Individual weekly teaching schedule, hall allocations, and load across all classes', button('Export Schedule (CSV)', 'btn-out', 'export-workload-btn')) +
      renderFacultySelectorCard(selectedTeacher, teachers, statPillsHtml) +
      subNav +
      (isAll ? emptyState('Select an instructor', 'Choose a faculty member to view their weekly schedule.') : renderSingleFacultyPanel(selectedTeacher, teacherEntries));
  }

  const statPillsHtml = isAll ? `
    <span class="pill pri"><b>${teachers.length}</b> Faculty</span>
    <span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7;">Policy-Aware Targets (STF-5 / STF-16)</span>
  ` : (() => {
    const s = getTeacherSummaryData(selectedTeacher, annotatedAll, ctxForWl);
    const capTxt = (s.hasPolicy && s.allowedMax !== null) ? String(s.allowedMax) : '—';
    return `
      <span class="pill pri"><b>${s.totalLoad}</b> / ${esc(capTxt)} Total Load</span>
      <span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7;"><b>${s.workload}h</b> Work + <b>${s.prepLoad}</b> Prep</span>
      <span class="pill" style="background:#f0fdf4;color:#166534;border-color:#bbf7d0;"><b>${s.theoryHours}h</b> Theory</span>
      <span class="pill warn"><b>${s.labHours}h</b> Lab</span>
      <span class="pill" style="background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe;">${s.sections.size} Section(s)</span>
    `;
  })();

  return heading('Workload Analytics', 'Faculty Workload Distribution', 'Computed workload, prep load & total load benchmarked against department WorkloadPolicy', button('Export Workload (CSV)', 'btn-out', 'export-workload-btn')) +
    renderFacultySelectorCard(selectedTeacher, teachers, statPillsHtml) +
    subNav +
    facultyWorkloadContent(annotatedAll, selectedTeacher);
}

function getTeacherPolicyLimits(teacherName, ctxObj = null) {
  const tDoc = resolveMasterTeacher(teacherName);
  const desig = (tDoc && tDoc.designation) || 'Default';
  const polMap = getWorkloadPolicyForDept(tDoc?.deptId);
  if (window.TTViews && typeof window.TTViews.resolveTeacherPolicyFromMap === 'function') {
    const resolved = window.TTViews.resolveTeacherPolicyFromMap(tDoc, polMap);
    let totalLoad = null;
    if (ctxObj && tDoc && window.TTRules && typeof window.TTRules.computeWorkloadForTeacher === 'function') {
      const classMap = new Map((ctxObj.classes || []).map(c => [String(c.id || c._id), c]));
      const wl = window.TTRules.computeWorkloadForTeacher(String(tDoc._id || tDoc.id || teacherName), ctxObj.workloadSlots || ctxObj.slots || [], classMap, polMap);
      totalLoad = wl.totalLoad;
    }
    return { tDoc, ...resolved, totalLoad };
  }
  const pol = (desig && (polMap[desig] || polMap[desig.toLowerCase()])) || polMap['Default'] || polMap['default'] || null;
  if (!pol || !(Number(pol.weeklyMax || pol.maxPerWeek) > 0)) {
    return { tDoc, desig, hasPolicy: false, weeklyMin: null, weeklyMax: null, allowedMax: null, totalLoad: null };
  }
  const weeklyMin = Number.isFinite(Number(pol.weeklyMin ?? pol.minPerWeek)) && Number(pol.weeklyMin ?? pol.minPerWeek) > 0 ? Number(pol.weeklyMin ?? pol.minPerWeek) : null;
  const weeklyMax = Number(pol.weeklyMax ?? pol.maxPerWeek);
  const floorLoad = Number.isFinite(Number(pol.floor ?? pol.floorLoad)) ? Number(pol.floor ?? pol.floorLoad) : 0;
  const deduction = (tDoc && Array.isArray(tDoc.responsibilities))
    ? tDoc.responsibilities.reduce((s, r) => s + (Number(r?.workloadPeriodsPerWeek) || 0), 0)
    : 0;
  const allowedMax = Math.max(floorLoad, weeklyMax - deduction);
  return { tDoc, desig, hasPolicy: true, weeklyMin, weeklyMax, allowedMax, totalLoad: null };
}

function getAnnotatedTeacherViewEntries(entries) {
  const list = entries || [];
  if (window.TTViews && typeof window.TTViews.enrichBlendTeachers === 'function') {
    return window.TTViews.enrichBlendTeachers(list, _masterData.subjects || []);
  }
  return list;
}

function getTeacherSummaryData(teacherName, annotatedEntries, ctxForWl = null) {
  const lim = getTeacherPolicyLimits(teacherName, ctxForWl);
  const tDoc = lim.tDoc || resolveMasterTeacher(teacherName);
  const polMap = getWorkloadPolicyForDept(tDoc?.deptId);
  if (window.TTViews && typeof window.TTViews.computeTeacherViewSummary === 'function') {
    return window.TTViews.computeTeacherViewSummary(teacherName, annotatedEntries, {
      teacherDoc: tDoc,
      policyMap: polMap,
      classesList: _masterData.classes || [],
      subjectsList: _masterData.subjects || [],
      skipBlendEnrich: true
    });
  }
  return {
    teacherName,
    entries: annotatedEntries.filter(e => (e.teacher || '').toLowerCase() === String(teacherName || '').toLowerCase()),
    workload: 0,
    prepLoad: 0,
    totalLoad: 0,
    theoryHours: 0,
    labHours: 0,
    distinctSubjectsCount: 0,
    sections: new Set(),
    rooms: new Set(),
    subjects: new Set(),
    subjectDetails: new Map(),
    hasPolicy: lim.hasPolicy,
    desig: lim.desig,
    weeklyMin: lim.weeklyMin,
    weeklyMax: lim.weeklyMax,
    allowedMax: lim.allowedMax,
    overLimit: false,
    belowMin: false
  };
}

function facultyWorkloadContent(entries, selectedTeacher = 'all') {
  const isAll = !selectedTeacher || selectedTeacher.toLowerCase() === 'all';
  const annotatedEntries = getAnnotatedTeacherViewEntries(entries);
  const ctxForWl = typeof buildClientRuleContext === 'function' ? buildClientRuleContext(annotatedEntries) : null;
  const teacherNamesSet = new Set();
  annotatedEntries.forEach(e => {
    if (e && e.teacher) teacherNamesSet.add(e.teacher);
  });
  if (!teacherNamesSet.size && !isAll) teacherNamesSet.add(selectedTeacher);

  const facultyMap = new Map();
  teacherNamesSet.forEach(name => {
    const sum = getTeacherSummaryData(name, annotatedEntries, ctxForWl);
    const lim = getTeacherPolicyLimits(name, ctxForWl);
    facultyMap.set(name, { ...sum, ruleTotal: lim.totalLoad });
  });

  const allSums = Array.from(facultyMap.values());
  const totalFaculty = facultyMap.size;
  const totalLoadSum = allSums.reduce((sum, r) => sum + r.totalLoad, 0);
  const deptAvg = totalFaculty ? (totalLoadSum / totalFaculty).toFixed(1) : '0.0';
  const overloadTeachers = allSums.filter(r => r.hasPolicy && r.allowedMax !== null && r.totalLoad > r.allowedMax);
  const maxTeacherLoad = Math.max(0, ...allSums.map(r => r.totalLoad));
  const withPolicies = allSums.filter(r => r.hasPolicy && r.allowedMax !== null);
  const scaleReference = withPolicies.length ? Math.max(...withPolicies.map(r => r.allowedMax)) : Math.max(1, maxTeacherLoad);
  const avgMarkerPercent = Math.min(100, Math.round((Number(deptAvg) / Math.max(1, scaleReference)) * 100));

  if (!isAll) {
    const target = facultyMap.get(selectedTeacher)
      || Array.from(facultyMap.values()).find(v => v.teacherName.toLowerCase() === selectedTeacher.toLowerCase())
      || getTeacherSummaryData(selectedTeacher, annotatedEntries, ctxForWl);

    const hasPol = Boolean(target.hasPolicy && target.allowedMax !== null);
    const capDisplay = hasPol ? String(target.allowedMax) : '—';
    const minDisplay = (hasPol && target.weeklyMin !== null) ? String(target.weeklyMin) : '—';
    const pct = hasPol && target.allowedMax > 0
      ? Math.min(100, Math.round((target.totalLoad / target.allowedMax) * 100))
      : Math.min(100, Math.round((target.totalLoad / Math.max(1, target.totalLoad || 1)) * 100));
    const barClass = !hasPol ? 'green' : (target.overLimit ? 'red' : (!target.belowMin ? 'green' : 'amber'));
    const statusSummary = !hasPol
      ? 'No department WorkloadPolicy configured (limit not enforced)'
      : (target.overLimit
        ? `<re-icon icon="alert-triangle"></re-icon> Over Cap (${target.totalLoad} / ${capDisplay})`
        : (!target.belowMin ? '<re-icon icon="check"></re-icon> Within Policy Range' : `Below Min (${minDisplay})`));
    const subjectsList = Array.from(target.subjectDetails.values()).sort((a, b) => b.hours - a.hours);

    const singleKpis = `<div class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label">Instructor Profile</div>
        <div class="kpi-val" style="font-size:18px"><re-icon icon="user"></re-icon> ${esc(selectedTeacher)}</div>
        <div class="kpi-sub">${statusSummary}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Weekly Load (TCH-2 / STF-16)</div>
        <div class="kpi-val" style="color:var(--td)">${target.totalLoad} <span style="font-size:13px;font-weight:500">/ ${esc(capDisplay)}</span></div>
        <div class="kpi-sub"><b>${target.workload}</b> workload + <b>${target.prepLoad}</b> prep load · Dept Avg: ${deptAvg}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Theory vs Lab Split</div>
        <div class="kpi-val" style="color:var(--gM,#388e3c)">${target.theoryHours}h <span style="font-size:12px;font-weight:400;color:var(--tmu)">/ ${target.labHours}h lab</span></div>
        <div class="kpi-sub">${target.distinctSubjectsCount} distinct subject prep(s)</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Assigned Cohorts</div>
        <div class="kpi-val" style="color:#3b82f6">${target.sections.size} <span style="font-size:13px;font-weight:500">sections</span></div>
        <div class="kpi-sub">${esc(Array.from(target.sections).join(', ') || 'No sections')}</div>
      </div>
    </div>`;

    return singleKpis +
      `<div class="panel">
        <div class="panel-head">
          <div>
            <h2>Workload Breakdown &amp; Course Load — <re-icon icon="user"></re-icon> ${esc(selectedTeacher)}</h2>
            <p>${hasPol
              ? `Direct teaching + prep load benchmarked against ${esc(target.desig)} WorkloadPolicy (${esc(minDisplay)}–${esc(capDisplay)}).`
              : `Direct teaching (${target.workload}) + prep load (${target.prepLoad}) = ${target.totalLoad} (${state.env === 'development' ? 'Draft + other classes Production' : 'Production'}) · Policy limit: —.`}</p>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <button type="button" class="btn-out" onclick="event.stopPropagation(); selectFaculty('all');" style="padding:4px 12px;font-size:12px">← View All Faculty</button>
            <button type="button" class="btn-pri" onclick="event.stopPropagation(); selectWorkloadTab('schedule');" style="padding:4px 12px;font-size:12px"><re-icon icon="calendar"></re-icon> View Timetable Schedule Grid <re-icon icon="arrow-right"></re-icon></button>
          </div>
        </div>
        <div style="padding:16px 20px 8px;">
          <div style="font-size:12px;font-weight:700;color:var(--td);margin-bottom:14px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">
            <span>Total Load: <b>${target.totalLoad}</b> (${target.workload} workload + ${target.prepLoad} prep) / Limit: <b>${esc(capDisplay)}</b></span>
            <span style="color:var(--tmu)">Dept Avg Total Load: ${deptAvg}</span>
          </div>
          <div class="analytics-progress-wrap" style="height:12px;border-radius:6px;" title="Total Load: ${target.totalLoad} / ${esc(capDisplay)}">
            <div class="analytics-progress-bar ${barClass}" style="width:${pct}%"></div>
            ${hasPol ? `<div class="analytics-avg-marker" style="left:${avgMarkerPercent}%"></div>` : ''}
          </div>
        </div>
        <table class="table" style="margin-top:10px;">
          <thead>
            <tr>
              <th>Course / Subject</th>
              <th>Course Type</th>
              <th>Teaching Sections</th>
              <th>Weekly Hours</th>
              <th>Share of Workload</th>
            </tr>
          </thead>
          <tbody>
            ${subjectsList.length ? subjectsList.map(s => {
              const subPct = target.workload ? Math.round((s.hours / target.workload) * 100) : 0;
              return `<tr>
                <td>
                  <b><re-icon icon="book-open"></re-icon> ${esc(s.name)}</b>
                  ${s.blendTeachersLabel ? `<div style="font-size:11px;color:#6d28d9;margin-top:2px;">Blend: ${esc(s.blendTeachersLabel)}</div>` : ''}
                </td>
                <td><span class="pill ${s.type === 'Lab' ? 'warn' : ''}">${esc(s.type)}</span></td>
                <td><span style="font-weight:600;color:var(--td);">${esc(Array.from(s.sections).join(', ') || '—')}</span></td>
                <td><b style="font-size:14px">${s.hours}</b> hrs/wk</td>
                <td>
                  <div style="display:flex;align-items:center;gap:8px">
                    <div class="analytics-progress-wrap" style="flex:1">
                      <div class="analytics-progress-bar green" style="width:${subPct}%"></div>
                    </div>
                    <b style="font-size:11.5px;color:var(--td);width:35px">${subPct}%</b>
                  </div>
                </td>
              </tr>`;
            }).join('') : `<tr><td colspan="5" style="text-align:center;color:var(--tmu);padding:20px;">No scheduled courses found for this instructor.</td></tr>`}
          </tbody>
        </table>
      </div>` +
      `<div style="margin-top:16px;">` +
      renderSingleFacultyPanel(selectedTeacher, target.entries) +
      `</div>`;
  }

  // All Faculty Overview
  const kpis = `<div class="kpi-grid">
    <div class="kpi">
      <div class="kpi-label">Active Instructors</div>
      <div class="kpi-val">${totalFaculty}</div>
      <div class="kpi-sub">Assigned in ${state.env === 'development' ? 'Development (Draft + Other Prod)' : 'Production'}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Dept Average Total Load</div>
      <div class="kpi-val" style="color:var(--gM,#388e3c)">${deptAvg} <span style="font-size:13px;font-weight:500">load/wk</span></div>
      <div class="kpi-sub">Includes workload + prep load (STF-16)</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Peak Instructor Load</div>
      <div class="kpi-val">${maxTeacherLoad} <span style="font-size:13px;font-weight:500">total</span></div>
      <div class="kpi-sub">${withPolicies.length ? `Policy caps configured (${withPolicies.length})` : 'No policy limit configured (—)'}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Overload Warnings</div>
      <div class="kpi-val" style="color:${overloadTeachers.length ? '#dc2626' : '#16a34a'}">${withPolicies.length ? overloadTeachers.length : '—'}</div>
      <div class="kpi-sub">${!withPolicies.length ? 'No policy — limit not enforced' : (overloadTeachers.length ? 'Exceeds WorkloadPolicy cap' : 'All within policy limits')}</div>
    </div>
  </div>`;

  const facultyList = Array.from(facultyMap.keys()).filter(Boolean).sort((a, b) => a.localeCompare(b));

  return kpis +
    `<div class="panel">
      <div class="panel-head">
        <div>
          <h2>Weekly Workload, Prep &amp; Total Load by Faculty</h2>
          <p>Computed from ${state.env === 'development' ? 'active workspace drafts + other classes Production (ENV-8)' : 'live Production'} against department WorkloadPolicy.</p>
        </div>
      </div>
      <table class="table">
        <thead>
          <tr>
            <th>Faculty Name</th>
            <th>Workload</th>
            <th>Prep</th>
            <th>Total / Limit</th>
            <th>Theory / Lab</th>
            <th style="min-width:150px">Policy Progress</th>
            <th>Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          ${Array.from(facultyMap.entries()).sort((a, b) => b[1].totalLoad - a[1].totalLoad).map(([name, r]) => {
            const hasPol = Boolean(r.hasPolicy && r.allowedMax !== null);
            const capTxt = hasPol ? String(r.allowedMax) : '—';
            const pct = hasPol && r.allowedMax > 0
              ? Math.min(100, Math.round((r.totalLoad / r.allowedMax) * 100))
              : Math.min(100, Math.round((r.totalLoad / Math.max(1, maxTeacherLoad || 1)) * 100));
            const barClass = !hasPol ? 'green' : (r.overLimit ? 'red' : (!r.belowMin ? 'green' : 'amber'));
            return `<tr>
              <td>
                <b><re-icon icon="user"></re-icon> ${esc(name)}</b>
                <div style="font-size:11px;color:var(--tmu);margin-top:2px">
                  ${r.distinctSubjectsCount} prep(s) · ${esc(Array.from(r.sections).join(', ') || state.filterSection)}
                </div>
              </td>
              <td><b>${r.workload}</b>h</td>
              <td><span class="pill" style="font-size:11px;background:#f5f3ff;color:#6d28d9;border-color:#ddd6fe;">+${r.prepLoad}</span></td>
              <td><b style="font-size:15px;color:${r.overLimit ? '#dc2626' : 'var(--td)'}">${r.totalLoad}</b> <span style="font-size:11.5px;color:var(--tmu)">/ ${esc(capTxt)}</span></td>
              <td>
                <span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7;font-size:11px;font-weight:600">${r.theoryHours}h</span>
                <span class="pill warn" style="font-size:11px;font-weight:600">${r.labHours}h</span>
              </td>
              <td>
                <div class="analytics-progress-wrap" title="Total Load: ${r.totalLoad} / ${esc(capTxt)} · Dept Avg: ${deptAvg}">
                  <div class="analytics-progress-bar ${barClass}" style="width:${pct}%"></div>
                  ${hasPol ? `<div class="analytics-avg-marker" style="left:${avgMarkerPercent}%"></div>` : ''}
                </div>
              </td>
              <td>
                ${!hasPol
                  ? `<span class="pill" style="background:#f1f5f9;color:#475569">No Policy (—)</span>`
                  : (r.overLimit
                    ? `<span class="pill red" title="Exceeds WorkloadPolicy maximum (${capTxt})"><re-icon icon="alert-triangle"></re-icon> Overload (${r.totalLoad}/${capTxt})</span>`
                    : (!r.belowMin
                      ? `<span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7">Optimal (${r.totalLoad}/${capTxt})</span>`
                      : `<span class="pill" style="background:#f1f5f9;color:#475569">Below Min (${r.totalLoad}/${capTxt})</span>`))}
              </td>
              <td>
                <button type="button" class="btn-out view-fac-workload-btn" onclick="event.stopPropagation(); selectFaculty('${esc(name)}');" style="padding:4px 10px;font-size:11.5px">Inspect Load <re-icon icon="arrow-right"></re-icon></button>
              </td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>`;
}

function renderUnifiedClockHeaderHtml(segments, cornerTitle = 'Day / Clock Time', includeFreezeBtn = true) {
  const isFrozen = state.freezePanes !== false;
  return `<thead>
    <tr>
      <th>
        <div class="day-time-head">
          <span>${esc(cornerTitle)}</span>
          ${includeFreezeBtn ? `<button type="button" class="th-freeze-btn ${isFrozen ? 'active' : ''}" title="${isFrozen ? 'Header column frozen on scroll. Click to unfreeze' : 'Click to freeze header column on scroll'}">
            <re-icon icon="pin"></re-icon>
          </button>` : ''}
        </div>
      </th>
      ${(segments || []).map(seg => {
        const bothBreak = Boolean(seg.set1?.isBreak && seg.set2?.isBreak);
        return `<th class="${bothBreak ? 'break-col' : ''}" title="${esc(seg.timeLabel12h)} · Set 1: ${esc(seg.set1.label)} · Set 2: ${esc(seg.set2.label)}">
          <div class="period-head">
            <span class="p-name">${esc(seg.timeLabel24h)}</span>
            <span class="p-time">S1 ${esc(seg.set1.shortLabel)} · S2 ${esc(seg.set2.shortLabel)}</span>
          </div>
        </th>`;
      }).join('')}
    </tr>
  </thead>`;
}

function renderRoomWeeklyGrid(roomName, entries) {
  if (!window.TeacherTimetable || typeof window.TeacherTimetable.renderRoomMatrixHtml !== 'function') {
    return emptyState('Unified timeline matrix module not loaded', 'Reload the page to inspect Set 1 + Set 2 occupancy.');
  }

  const enriched = (entries || []).map(e => ({
    ...e,
    room: e.room || roomName,
    subjectName: formatSubjectDisplay(e.subject) || e.subject
  }));

  const matrixHtml = window.TeacherTimetable.renderRoomMatrixHtml({
    timingSets: TIMING_SETS,
    slots: enriched,
    days: getActiveDays().map(d => [d, d]),
    roomName,
    selectedSlot: null,
    roMode: true,
    timeFormat: '12h',
    theme: 'light',
    showLegend: true
  });

  return `<div class="ttx-room-view">${matrixHtml}</div>`;
}

function renderHallOccupancyMapSection(allEntries, roomsList) {
  if (!window.TeacherTimetable || typeof window.TeacherTimetable.renderRoomMatrixHtml !== 'function') {
    return '';
  }
  const activeDays = getActiveDays();
  const activeDay = state.hallMapDay && activeDays.includes(state.hallMapDay)
    ? state.hallMapDay
    : 'Monday';

  const hallDocs = (roomsList || []).map(r => {
    const master = (_masterData.rooms || []).find(mr => (mr.hallNo || mr.name || '').toLowerCase() === (r.name || '').toLowerCase());
    return {
      name: r.name,
      hallNo: r.name,
      capacity: master?.capacity ?? r.capacity ?? '—',
      type: master?.type || r.type || 'Classroom',
      building: master?.buildingName || r.building || 'Academic Block',
      status: master?.status || 'Available'
    };
  }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

  const dayTabsHtml = activeDays.map(d => `
    <button type="button" class="tt-hall-day-tab ${d === activeDay ? 'active' : ''}" data-day="${esc(d)}">${esc(d.slice(0, 3))}</button>
  `).join('');

  const enrichedSlots = (allEntries || []).map(e => ({
    ...e,
    subjectName: formatSubjectDisplay(e.subject) || e.subject
  }));

  const matrixHtml = hallDocs.length
    ? window.TeacherTimetable.renderRoomMatrixHtml({
        timingSets: TIMING_SETS,
        slots: enrichedSlots,
        rooms: hallDocs,
        day: activeDay,
        selectedSlot: null,
        roMode: true,
        timeFormat: '12h',
        theme: 'light',
        showLegend: true
      })
    : '<div style="text-align:center;padding:24px;color:var(--tmu);">No rooms configured.</div>';

  return `<div class="panel" style="margin-bottom:18px;">
    <div class="panel-head">
      <div>
        <h2><re-icon icon="grid"></re-icon> Hall Occupancy Map — ${esc(activeDay)} (Unified Clock Timeline)</h2>
        <p>Read-only Set 1 (Years I &amp; IV) and Set 2 (Years II &amp; III) occupancy auto-populated from scheduled slots (${state.env === 'development' ? 'Draft + other classes Production' : 'Live Production'}).</p>
      </div>
      <div class="tt-hall-day-tabs">${dayTabsHtml}</div>
    </div>
    <div class="panel-body">
      <div class="ttx-room-view">${matrixHtml}</div>
    </div>
  </div>`;
}

function renderRoomDropdownControl(selectedRoom, rooms, inline = false) {
  const isAll = !selectedRoom || selectedRoom === '__all__';
  const currentRoomLabel = isAll ? 'All Campus Classrooms & Laboratories' : selectedRoom;
  const currentRoomIsLab = !isAll && selectedRoom.toLowerCase().includes('lab');

  return `
    <div class="tt-custom-dropdown ${inline ? 'tt-room-header-dropdown' : ''}" id="tt-room-dropdown">

      <div class="tt-dropdown-trigger" id="tt-room-dropdown-trigger" onclick="event.stopPropagation(); toggleRoomDropdown(this);" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false" title="Click to search and select room or lab">
        <div class="tt-dropdown-trigger-left">
          <span class="tt-dropdown-trigger-icon">${isAll ? '<re-icon icon="building"></re-icon>' : (currentRoomIsLab ? '<re-icon icon="flask"></re-icon>' : '<re-icon icon="pin"></re-icon>')}</span>
          <span class="tt-dropdown-trigger-text" id="tt-selected-room-label">${esc(currentRoomLabel)}</span>
        </div>
        <div class="tt-dropdown-trigger-right">
          <span class="tt-dropdown-trigger-badge">${isAll ? `${rooms.length} Facilities` : (currentRoomIsLab ? 'Lab' : 'Hall')}</span>
          <span class="tt-dropdown-trigger-arrow">▾</span>
        </div>
      </div>

      <div class="tt-dropdown-menu" id="tt-room-dropdown-menu" role="listbox" style="display:none;">
        <div class="tt-dropdown-search-box">
          <span class="tt-dropdown-search-icon"><re-icon icon="search"></re-icon></span>
          <input type="text" class="tt-dropdown-search-input" id="tt-room-search-input" oninput="filterRoomDropdown(this.value, this)" placeholder="Search room or lab… (e.g. Lab 2, Hall 101)" autocomplete="off" spellcheck="false">
          <button type="button" class="tt-dropdown-search-clear" id="tt-room-search-clear" onclick="event.stopPropagation(); const si = this.closest('.tt-custom-dropdown').querySelector('.tt-dropdown-search-input'); if(si){ si.value=''; filterRoomDropdown('', si); si.focus(); }" style="display:none;" title="Clear search"><re-icon icon="x"></re-icon></button>
        </div>

        <div class="tt-dropdown-menu-header">
          <span class="tt-dropdown-menu-header-title" id="tt-room-dropdown-count-text">Available Facilities (${rooms.length})</span>
          <span class="tt-dropdown-menu-header-hint">Click or press Enter</span>
        </div>

        <div class="tt-dropdown-list" id="tt-room-options-list">
          <div class="tt-dropdown-item ${isAll ? 'selected' : ''}" data-value="__all__" onclick="event.stopPropagation(); selectRoom('__all__');" role="option" aria-selected="${isAll ? 'true' : 'false'}">
            <div class="tt-dropdown-item-left">
              <span class="tt-dropdown-item-dot" style="${isAll ? 'background:var(--gD,#1b5e20);' : ''}"></span>
              <span class="tt-dropdown-item-text" style="font-weight:700;"><re-icon icon="building"></re-icon> All Campus Classrooms &amp; Laboratories</span>
            </div>
            <div class="tt-dropdown-item-right">
              <span class="tt-dropdown-item-badge">All</span>
              <span class="tt-dropdown-item-check">${isAll ? '<re-icon icon="check"></re-icon>' : ''}</span>
            </div>
          </div>

          ${rooms.map(r => {
            const isSelected = !isAll && r.toLowerCase() === selectedRoom.toLowerCase();
            const rIsLab = r.toLowerCase().includes('lab');
            return `<div class="tt-dropdown-item ${isSelected ? 'selected' : ''}" data-value="${esc(r)}" onclick="event.stopPropagation(); selectRoom('${esc(r)}');" role="option" aria-selected="${isSelected ? 'true' : 'false'}">
              <div class="tt-dropdown-item-left">
                <span class="tt-dropdown-item-dot"></span>
                <span class="tt-dropdown-item-text">${rIsLab ? '<re-icon icon="flask"></re-icon>' : '<re-icon icon="pin"></re-icon>'} ${esc(r)}</span>
              </div>
              <div class="tt-dropdown-item-right">
                <span class="tt-dropdown-item-badge ${rIsLab ? 'warn' : ''}">${rIsLab ? 'Lab' : 'Hall'}</span>
                <span class="tt-dropdown-item-check">${isSelected ? '<re-icon icon="check"></re-icon>' : ''}</span>
              </div>
            </div>`;
          }).join('')}
        </div>

        <div class="tt-dropdown-empty" id="tt-room-dropdown-empty" style="display:none;">
          <span class="tt-dropdown-empty-icon"><re-icon icon="search"></re-icon></span>
          <div class="tt-dropdown-empty-title">No matching facilities found</div>
          <div class="tt-dropdown-empty-desc">No classroom or lab matches "<span id="tt-empty-room-query"></span>"</div>
        </div>
      </div>
    </div>`;
}

function renderRoomSelectorCard(selectedRoom, rooms, statPillsHtml = '') {
  return `
    <div class="tt-class-selector-card" id="tt-room-selector-card">
      <div class="tt-class-selector-left" onclick="event.stopPropagation(); toggleRoomDropdown(this);" style="cursor:pointer;" title="Click to search and select classroom or lab">
        <div class="tt-class-selector-icon"><re-icon icon="pin"></re-icon></div>
        <div class="tt-class-selector-details">
          <div class="tt-class-selector-label">Room &amp; Facility Matrix</div>
          <div class="tt-class-selector-sub">Filter individual classroom, laboratory or view campus-wide capacity</div>
        </div>
      </div>

      <div class="tt-class-selector-right">
        ${renderRoomDropdownControl(selectedRoom, rooms, false)}
        <div class="tt-faculty-stat-pills">
          ${statPillsHtml}
        </div>
      </div>
    </div>
  `;
}

function roomsView() {
  const allEntries = getAllClassesEntries();
  const roomMap = new Map();

  (_masterData.rooms || []).forEach(r => {
    const key = r.hallNo || r.name;
    roomMap.set(key, {
      name: key,
      capacity: r.capacity || '—',
      building: r.buildingId?.name || r.buildingName || r.block || 'Academic Block',
      type: r.type || (key.toLowerCase().includes('lab') ? 'Laboratory' : 'Lecture Hall'),
      hours: 0,
      busyMinutes: 0,
      sections: new Set()
    });
  });

  allEntries.forEach(e => {
    if (!e.room) return;
    if (!roomMap.has(e.room)) {
      roomMap.set(e.room, {
        name: e.room,
        capacity: '—',
        building: 'Academic Block',
        type: e.room.toLowerCase().includes('lab') ? 'Laboratory' : 'Lecture Hall',
        hours: 0,
        busyMinutes: 0,
        sections: new Set()
      });
    }
  });

  // Compute exact clock-time occupancy across both timing sets (TIM-2, FEAT-15)
  roomMap.forEach((r, key) => {
    if (window.TTViews && typeof window.TTViews.computeRoomClockStats === 'function') {
      const stats = window.TTViews.computeRoomClockStats(allEntries, key, _masterData.classes);
      r.hours = stats.equivalentPeriods;
      r.busyMinutes = stats.busyMinutes;
      r.sections = stats.sections;
    } else {
      const matching = allEntries.filter(e => e.room === key);
      r.hours = matching.reduce((s, e) => s + Number(e.duration || 1), 0);
      r.busyMinutes = r.hours * 45;
      r.sections = new Set(matching.map(e => e.section).filter(Boolean));
    }
  });

  const roomsList = Array.from(roomMap.values());
  const totalRooms = roomsList.length;
  const standardCapacity = Math.max(1, (PERIODS.filter(p => !BREAK_PERIODS.has(p[0])).length || 9) * 5); // 9 periods * 5 days = 45 periods/wk (TIM-2)
  const avgUtilization = totalRooms
    ? Math.round((roomsList.reduce((sum, r) => sum + Math.min(100, (r.hours / standardCapacity) * 100), 0) / totalRooms))
    : 0;

  const mostUtilized = [...roomsList].sort((a, b) => b.hours - a.hours)[0];
  const underutilizedCount = roomsList.filter(r => (r.hours / standardCapacity) < 0.3).length;

  const allRoomNames = roomsList.map(r => r.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  const labCount = roomsList.filter(r => (r.type || '').toLowerCase().includes('lab') || r.name.toLowerCase().includes('lab')).length;
  const hallCount = Math.max(0, totalRooms - labCount);

  const selectedRoom = state.selectedRoom || '__all__';
  const isAll = !selectedRoom || selectedRoom === '__all__';
  const targetRoom = isAll ? null : (roomsList.find(r => r.name.toLowerCase() === selectedRoom.toLowerCase()) || {
    name: selectedRoom,
    capacity: '—',
    building: 'Academic Block',
    type: selectedRoom.toLowerCase().includes('lab') ? 'Laboratory' : 'Lecture Hall',
    hours: allEntries.filter(e => e.room === selectedRoom).reduce((s, e) => s + Number(e.duration || 1), 0),
    busyMinutes: 0,
    sections: new Set(allEntries.filter(e => e.room === selectedRoom).map(e => e.section).filter(Boolean))
  });

  const targetRoomEntries = isAll ? [] : allEntries.filter(e => (e.room || '').toLowerCase() === selectedRoom.toLowerCase());

  const statPillsHtml = isAll ? `
    <span class="pill pri"><b>${totalRooms}</b> Facilities</span>
    <span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7;"><b>${labCount}</b> Labs</span>
    <span class="pill" style="background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe;"><b>${hallCount}</b> Lecture Halls</span>
    <span class="pill" style="background:#f5f3ff;color:#6d28d9;border-color:#ddd6fe;"><b>${avgUtilization}%</b> Avg Util</span>
  ` : `
    <span class="pill ${(targetRoom.type || '').toLowerCase().includes('lab') ? 'warn' : ''}">${(targetRoom.type || '').toLowerCase().includes('lab') ? '<re-icon icon="flask"></re-icon> Laboratory' : '<re-icon icon="pin"></re-icon> Lecture Hall'}</span>
    <span class="pill pri"><b>${targetRoom.hours}</b> hrs/wk Scheduled</span>
    <span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7;"><b>${esc(targetRoom.capacity)}</b> Seats</span>
    <span class="pill" style="background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe;"><b>${Math.min(100, Math.round((targetRoom.hours / standardCapacity) * 100))}%</b> Util</span>
  `;

  const kpis = isAll ? `<div class="kpi-grid">
    <div class="kpi">
      <div class="kpi-label">Academic Facilities</div>
      <div class="kpi-val">${totalRooms}</div>
      <div class="kpi-sub">Configured campus lecture halls &amp; labs</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Average Utilization</div>
      <div class="kpi-val" style="color:var(--gM,#388e3c)">${avgUtilization}%</div>
      <div class="kpi-sub">Based on ${standardCapacity} periods/wk operating capacity</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Highest Occupancy</div>
      <div class="kpi-val" style="font-size:16px">${mostUtilized ? `${esc(mostUtilized.name)} (${Math.round((mostUtilized.hours/standardCapacity)*100)}%)` : '—'}</div>
      <div class="kpi-sub">${mostUtilized ? `${mostUtilized.hours} hrs scheduled/wk` : ''}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Light / Underutilized</div>
      <div class="kpi-val" style="color:#3b82f6">${underutilizedCount}</div>
      <div class="kpi-sub">Available for rescheduling / labs</div>
    </div>
  </div>` : `<div class="kpi-grid">
    <div class="kpi">
      <div class="kpi-label">Facility Details</div>
      <div class="kpi-val" style="font-size:18px"><re-icon icon="pin"></re-icon> ${esc(targetRoom.name)}</div>
      <div class="kpi-sub">${esc(targetRoom.type)} · ${esc(targetRoom.building)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Weekly Scheduled Load</div>
      <div class="kpi-val" style="color:var(--td)">${targetRoom.hours} hrs/wk</div>
      <div class="kpi-sub">Allocated academic clock periods</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Room Capacity Utilization</div>
      <div class="kpi-val" style="color:var(--gM,#388e3c)">${Math.min(100, Math.round((targetRoom.hours / standardCapacity) * 100))}%</div>
      <div class="kpi-sub">Based on ${standardCapacity} weekly teaching periods</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Seating &amp; Cohorts</div>
      <div class="kpi-val" style="color:#3b82f6">${esc(targetRoom.capacity)} seats</div>
      <div class="kpi-sub">${targetRoom.sections.size} active section(s) assigned</div>
    </div>
  </div>`;

  const occupancyMapHtml = isAll ? renderHallOccupancyMapSection(allEntries, roomsList) : '';
  const topActionsHtml = `${renderRoomDropdownControl(selectedRoom, allRoomNames, true)}${button('Export Room Report (CSV)', 'btn-out', 'export-rooms-btn')}`;

  return heading('Facility Optimization', 'Room Allocations & Utilization', 'Clock-time occupancy across Set 1 & Set 2 academic lecture halls and laboratories', topActionsHtml, false) +
    occupancyMapHtml +
    (isAll ? `<div class="panel">
      <div class="panel-head">
        <div>
          <h2>Facility Utilization Matrix</h2>
          <p>Clock-time room occupancy and capacity utilization percentages across both timing sets.</p>
        </div>
      </div>
      <table class="table">
        <thead>
          <tr>
            <th>Room / Hall</th>
            <th>Type &amp; Building</th>
            <th>Seating Capacity</th>
            <th>Weekly Periods</th>
            <th style="min-width:160px">Utilization % (${standardCapacity}p Base)</th>
            <th>Active Sections</th>
            <th>Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          ${roomsList.sort((a, b) => b.hours - a.hours).map(r => {
            const utilPct = Math.min(100, Math.round((r.hours / standardCapacity) * 100));
            const barClass = utilPct > 70 ? 'red' : (utilPct >= 30 ? 'green' : 'amber');
            return `<tr>
              <td><b><re-icon icon="pin"></re-icon> ${esc(r.name)}</b></td>
              <td style="font-size:12px;color:var(--tmu)">${esc(r.type)} · ${esc(r.building)}</td>
              <td><b>${esc(r.capacity)}</b> seats</td>
              <td><b style="font-size:15px;color:var(--td)">${r.hours}</b> hrs/wk</td>
              <td>
                <div style="display:flex;align-items:center;gap:8px">
                  <div class="analytics-progress-wrap" style="flex:1">
                    <div class="analytics-progress-bar ${barClass}" style="width:${utilPct}%"></div>
                  </div>
                  <b style="font-size:11.5px;color:var(--td);width:35px">${utilPct}%</b>
                </div>
              </td>
              <td style="font-size:11.5px;color:var(--tmu)">
                ${esc(Array.from(r.sections).join(', ') || '—')}
              </td>
              <td>
                ${utilPct > 70
                  ? '<span class="pill red">High Load (&gt;70%)</span>'
                  : (utilPct >= 30
                    ? '<span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7">Optimal</span>'
                    : '<span class="pill" style="background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe">Underutilized</span>')}
              </td>
              <td>
                <button type="button" class="btn-out view-room-alloc-btn" onclick="event.stopPropagation(); selectRoom('${esc(r.name)}');" style="padding:4px 10px;font-size:11.5px">Inspect Schedule <re-icon icon="arrow-right"></re-icon></button>
              </td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>` : `<div class="panel">
      <div class="panel-head">
        <div>
          <h2>Weekly Clock-Time Allocation Schedule — <re-icon icon="pin"></re-icon> ${esc(targetRoom.name)}</h2>
          <p>Read-only Set 1 + Set 2 timeline for ${esc(targetRoom.name)} (${esc(targetRoom.type)}, ${esc(targetRoom.building)}) — auto-populated from scheduled slots.</p>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="pill pri"><b>${targetRoomEntries.length}</b> Scheduled Class(es)</span>
          <button type="button" class="btn-out" onclick="event.stopPropagation(); selectRoom('__all__');" style="padding:4px 12px;font-size:12px">← View All Facilities</button>
        </div>
      </div>
      <div class="panel-body">
        ${renderRoomWeeklyGrid(targetRoom.name, targetRoomEntries)}
      </div>
    </div>`);
}

function otherView() {
  const entries = activeEntries();
  if (state.view === 'faculty') return facultyScheduleView();
  if (state.view === 'rooms') return roomsView();
  if (state.view === 'overview') {
    const all = getAllClassesEntries();
    const list = state.search ? all.filter(entry =>
      [entry.subject, entry.teacher, entry.room, entry.section].some(v =>
        String(v).toLowerCase().includes(state.search.toLowerCase())
      )
    ) : all;
    return listView('Department Overview', 'Complete section entries in the current dataset', list);
  }
  if (state.view === 'attendance') return attendanceView();
  if (state.view === 'exports') {
    const curSec = state.filterSection || (SECTIONS.length ? SECTIONS[0] : 'Current Class');
    return heading('Data Export Center', 'Export Center', 'Download verified academic schedules, workload analytics, and facility audits in CSV, Excel, and PDF formats', button('<re-icon icon="printer"></re-icon> Print / Save PDF', 'btn-out', 'print-btn')) +
      renderClassSelectorBar() +
      `<div class="tt-export-cards-grid">
        <!-- CARD 1: Class / Section Timetable -->
        <div class="tt-export-card">
          <div class="tt-export-card-head">
            <div class="tt-export-card-icon" style="background:#e8f5e9;color:#1b5e20;">▦</div>
            <div>
              <h3>Class / Section Timetable</h3>
              <p>Weekly timetable schedule for <b>${esc(curSec)}</b> · <span class="pill ${state.env === 'development' ? 'warn' : 'pri'}" style="font-size:10px;padding:2px 6px;">${state.env === 'development' ? 'Draft' : 'Live'}</span></p>
            </div>
          </div>
          <div class="tt-export-card-desc">
            Complete period allocations with 12-hour timestamps, instructor assignments, room numbers, and course codes formatted for student distribution and LMS import.
          </div>
          <div class="tt-export-card-actions">
            <button type="button" class="btn-pri" id="export-btn"><re-icon icon="file-text"></re-icon> Export CSV (${state.env === 'development' ? 'Draft' : 'Live'})</button>
            <button type="button" class="btn-out" id="export-excel-btn"><re-icon icon="grid"></re-icon> Export Excel (.xls)</button>
            <button type="button" class="btn-out" id="print-btn"><re-icon icon="printer"></re-icon> Print / PDF</button>
          </div>
        </div>

        <!-- CARD 2: Department Master Schedule -->
        <div class="tt-export-card">
          <div class="tt-export-card-head">
            <div class="tt-export-card-icon" style="background:#e0f2fe;color:#0369a1;"><re-icon icon="folder"></re-icon></div>
            <div>
              <h3>Department Master Schedule</h3>
              <p>Consolidated timetable workbook across all sections · <span class="pill ${state.env === 'development' ? 'warn' : 'pri'}" style="font-size:10px;padding:2px 6px;">${state.env === 'development' ? 'Draft' : 'Live'}</span></p>
            </div>
          </div>
          <div class="tt-export-card-desc">
            Multi-class schedule compilation combining all registered sections into a unified spreadsheet for academic dean and HOD institutional record-keeping.
          </div>
          <div class="tt-export-card-actions">
            <button type="button" class="btn-pri" id="export-all-sections-btn"><re-icon icon="folder"></re-icon> Export All Sections (CSV)</button>
            ${(window.Guard && typeof window.Guard.isPageHidden === 'function' && window.Guard.isPageHidden('pageExport')) ? '' : '<button type="button" class="btn-out" onclick="window.location.href=\'/export/timetable\'"><re-icon icon="settings"></re-icon> Advanced Hub</button>'}
          </div>
        </div>

        <!-- CARD 3: Faculty Workload Analytics -->
        <div class="tt-export-card">
          <div class="tt-export-card-head">
            <div class="tt-export-card-icon" style="background:#f3e8ff;color:#7e22ce;"><re-icon icon="user"></re-icon></div>
            <div>
              <h3>Faculty Workload Analytics</h3>
              <p>Teaching load, contact hours &amp; distribution benchmarks · <span class="pill ${state.env === 'development' ? 'warn' : 'pri'}" style="font-size:10px;padding:2px 6px;">${state.env === 'development' ? 'Draft' : 'Live'}</span></p>
            </div>
          </div>
          <div class="tt-export-card-desc">
            Audited faculty work metrics showing weekly teaching hours, theory vs lab contact splits, and department average load benchmarks for UGC/AICTE compliance.
          </div>
          <div class="tt-export-card-actions">
            <button type="button" class="btn-pri" id="export-workload-csv-btn"><re-icon icon="user"></re-icon> Export Workload (CSV)</button>
          </div>
        </div>

        <!-- CARD 4: Room Utilization & Facility Report -->
        <div class="tt-export-card">
          <div class="tt-export-card-head">
            <div class="tt-export-card-icon" style="background:#fef3c7;color:#b45309;"><re-icon icon="building"></re-icon></div>
            <div>
              <h3>Room Utilization &amp; Facility Audit</h3>
              <p>Occupancy rates, weekly hours &amp; capacity analysis · <span class="pill ${state.env === 'development' ? 'warn' : 'pri'}" style="font-size:10px;padding:2px 6px;">${state.env === 'development' ? 'Draft' : 'Live'}</span></p>
            </div>
          </div>
          <div class="tt-export-card-desc">
            Campus-wide classroom and lab occupancy percentages, seat capacities, and weekly reserved hours to identify underutilized facilities and prevent double-booking.
          </div>
          <div class="tt-export-card-actions">
            <button type="button" class="btn-pri" id="export-rooms-csv-btn"><re-icon icon="building"></re-icon> Export Room Audit (CSV)</button>
            ${(window.Guard && typeof window.Guard.isPageHidden === 'function' && window.Guard.isPageHidden('pageRooms')) ? '' : '<button type="button" class="btn-out" onclick="window.location.href=\'/rooms\'"><re-icon icon="building2"></re-icon> Campus Facilities</button>'}
          </div>
        </div>

        <!-- CARD 5: Subject Distribution & Ratio Report -->
        <div class="tt-export-card">
          <div class="tt-export-card-head">
            <div class="tt-export-card-icon" style="background:#fce7f3;color:#be185d;"><re-icon icon="book-open"></re-icon></div>
            <div>
              <h3>Subject Distribution &amp; Ratio Report</h3>
              <p>Curriculum balance, lab-theory ratios &amp; weekly shares · <span class="pill ${state.env === 'development' ? 'warn' : 'pri'}" style="font-size:10px;padding:2px 6px;">${state.env === 'development' ? 'Draft' : 'Live'}</span></p>
            </div>
          </div>
          <div class="tt-export-card-desc">
            Detailed curriculum distribution analysis showing weekly theory vs practical contact hours, core subject weights, and lecture share percentages across all classes.
          </div>
          <div class="tt-export-card-actions">
            <button type="button" class="btn-pri" id="export-subjects-csv-btn"><re-icon icon="book-open"></re-icon> Export Subject Report (CSV)</button>
          </div>
        </div>

        <!-- CARD 6: Institutional Print & PDF Layout -->
        <div class="tt-export-card">
          <div class="tt-export-card-head">
            <div class="tt-export-card-icon" style="background:#f1f5f9;color:#334155;"><re-icon icon="printer"></re-icon></div>
            <div>
              <h3>Institutional Print &amp; PDF Layout</h3>
              <p>A4 Landscape notice-board ready schedule with letterhead · <span class="pill ${state.env === 'development' ? 'warn' : 'pri'}" style="font-size:10px;padding:2px 6px;">${state.env === 'development' ? 'Draft' : 'Live'}</span></p>
            </div>
          </div>
          <div class="tt-export-card-desc">
            High-fidelity formatted timetable ready for high-resolution printing or PDF export with verified Muster institutional header, signatures, and date stamps.
          </div>
          <div class="tt-export-card-actions">
            <button type="button" class="btn-pri" id="print-btn"><re-icon icon="printer"></re-icon> Print Official Timetable</button>
          </div>
        </div>
      </div>`;
  }

  if (state.view === 'approvals') {
    return approvalsView();
  }

  // ── EDITABLE BELL TIMING PRESETS (Templates removed per Item 9) ──
  if (state.view === 'presets') {
    const timingPresets = LAYOUT_PRESETS.filter(p => !p.isStructuralTemplate && (!p.grid || !p.grid.length));
    const fallbackPresets = timingPresets.length ? timingPresets : [
      { _id: 'default_1', name: 'Engineering Standard (Years I & IV)', description: 'Set 1 Timing with 3-period lab duration', timingSet: 'SET_1', defaultLabDuration: 3, workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] },
      { _id: 'default_2', name: 'Engineering Core (Years II & III)', description: 'Set 2 Timing with early morning break', timingSet: 'SET_2', defaultLabDuration: 3, workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] }
    ];

    return heading('Institutional Timing Presets', 'Bell Timing Presets', 'Standardized bell timings and working day schedules across departments', button('+ New Timing Preset', 'btn-pri', 'add-preset-btn')) +
      `<div class="panel">
        <div class="panel-head">
          <div>
            <h2>Configured Timing Presets</h2>
            <p>Presets define bell timing sets, working days, and default laboratory spans.</p>
          </div>
        </div>
        <table class="table">
          <thead>
            <tr>
              <th>Preset Name</th>
              <th>Timing Set</th>
              <th>Working Days</th>
              <th>Lab Duration</th>
              <th>Description</th>
              <th style="text-align:right;">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${fallbackPresets.map(p => `<tr>
              <td><b>${esc(p.name)}</b></td>
              <td><span class="pill">${esc(p.timingSet || 'SET_1')}</span></td>
              <td>${Array.isArray(p.workingDays) ? p.workingDays.slice(0, 3).join(', ') + (p.workingDays.length > 3 ? '…' : '') : 'Mon–Fri'}</td>
              <td>${esc(p.defaultLabDuration || 3)} periods</td>
              <td style="color:var(--tmu);font-size:12px">${esc(p.description || 'Standard institutional preset')}</td>
              <td style="text-align:right;">
                <div style="display:inline-flex;gap:6px">
                  <button class="btn-out edit-preset-btn" data-preset-id="${esc(p._id)}" style="padding:4px 12px;font-size:11.5px">Edit</button>
                  <button class="btn-out delete-preset-btn" data-preset-id="${esc(p._id)}" style="padding:4px 10px;font-size:11.5px;color:var(--danger,#dc2626)">Delete</button>
                </div>
              </td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }

  if (state.view === 'history') {
    return historyView();
  }

  return productionView();
}

// ── FACULTY-WISE SCHEDULE VIEW (Merged with Workload) ──
function facultyScheduleView() {
  state.workloadTab = 'schedule';
  return dashboardView();
}

function renderSingleFacultyPanel(selectedTeacher, teacherEntries) {
  return `<div class="panel">
    <div class="panel-head">
      <div>
        <h2>Weekly Teaching Matrix — <re-icon icon="user"></re-icon> ${esc(selectedTeacher)}</h2>
        <p>Complete weekly schedule of lectures and laboratory sessions for this instructor.</p>
      </div>
      <span class="pill pri">${teacherEntries.length} Teaching Slots</span>
    </div>
    <div class="panel-body">
      ${teacherEntries.length ? renderTeacherWeeklyGrid(teacherEntries) : emptyState(`No slots scheduled for ${esc(selectedTeacher)}`, 'This faculty member has no teaching allocations in the current active dataset.')}
    </div>
  </div>`;
}

function getActiveFacultyCard(triggerEl) {
  if (triggerEl) {
    const card = triggerEl.closest('#tt-faculty-selector-card, .tt-class-selector-card');
    if (card) return card;
  }
  const fullPage = document.getElementById('tt-full-page-container');
  if (fullPage && fullPage.style.display !== 'none') {
    const card = fullPage.querySelector('#tt-faculty-selector-card');
    if (card) return card;
  }
  const activePane = document.querySelector('.tt-tab-pane:not([hidden])');
  if (activePane) {
    const card = activePane.querySelector('#tt-faculty-selector-card');
    if (card) return card;
  }
  return document.getElementById('tt-faculty-selector-card');
}

function openFacultyDropdown(triggerEl) {
  const card = getActiveFacultyCard(triggerEl);
  const dd = card ? card.querySelector('#tt-faculty-dropdown') : document.getElementById('tt-faculty-dropdown');
  const menu = dd ? (dd.querySelector('.tt-dropdown-menu') || document.getElementById('tt-faculty-dropdown-menu')) : document.getElementById('tt-faculty-dropdown-menu');
  const trigger = dd ? (dd.querySelector('.tt-dropdown-trigger') || document.getElementById('tt-faculty-dropdown-trigger')) : document.getElementById('tt-faculty-dropdown-trigger');
  const searchInput = dd ? (dd.querySelector('.tt-dropdown-search-input') || document.getElementById('tt-faculty-search-input')) : document.getElementById('tt-faculty-search-input');
  if (!dd || !menu) return;

  closeCascadeDropdowns();
  if (typeof closeRoomDropdown === 'function') closeRoomDropdown();

  dd.classList.add('is-open');
  if (card) card.classList.add('dropdown-active');
  menu.style.display = 'block';
  if (trigger) trigger.setAttribute('aria-expanded', 'true');

  if (searchInput) {
    searchInput.value = '';
    filterFacultyDropdown('', searchInput);
    setTimeout(() => {
      try { searchInput.focus(); } catch (e) {}
    }, 30);
  }

  const activeItem = menu.querySelector('.tt-dropdown-item.selected');
  if (activeItem) {
    activeItem.scrollIntoView({ block: 'nearest' });
  }
}

function closeFacultyDropdown(triggerEl) {
  const card = getActiveFacultyCard(triggerEl);
  const dd = card ? card.querySelector('#tt-faculty-dropdown') : document.getElementById('tt-faculty-dropdown');
  if (dd) {
    dd.classList.remove('is-open');
    const menu = dd.querySelector('.tt-dropdown-menu') || document.getElementById('tt-faculty-dropdown-menu');
    if (menu) menu.style.display = 'none';
    const trigger = dd.querySelector('.tt-dropdown-trigger') || document.getElementById('tt-faculty-dropdown-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }
  if (card) card.classList.remove('dropdown-active');
}

function toggleFacultyDropdown(triggerEl) {
  const card = getActiveFacultyCard(triggerEl);
  const dd = card ? card.querySelector('#tt-faculty-dropdown') : document.getElementById('tt-faculty-dropdown');
  if (dd && dd.classList.contains('is-open')) {
    closeFacultyDropdown(triggerEl);
  } else {
    openFacultyDropdown(triggerEl);
  }
}

function filterFacultyDropdown(rawQuery, inputEl) {
  const q = String(rawQuery || '').trim().toLowerCase();
  const card = inputEl ? inputEl.closest('#tt-faculty-selector-card, .tt-class-selector-card') : getActiveFacultyCard();
  const dd = card ? card.querySelector('#tt-faculty-dropdown') : document.getElementById('tt-faculty-dropdown');
  if (!dd) return;

  const list = dd.querySelector('#tt-faculty-options-list');
  const emptyBox = dd.querySelector('#tt-faculty-dropdown-empty');
  const emptyQuerySpan = dd.querySelector('#tt-empty-faculty-query');
  const clearBtn = dd.querySelector('#tt-faculty-search-clear');
  const countText = dd.querySelector('#tt-faculty-dropdown-count-text');
  if (!list) return;

  const items = list.querySelectorAll('.tt-dropdown-item');
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  let matches = 0;

  items.forEach(item => {
    const val = (item.dataset.value || '').toLowerCase();
    const dept = (item.dataset.dept || '').toLowerCase();
    const searchData = (item.dataset.search || '').toLowerCase();
    const text = (item.textContent || '').toLowerCase();

    // Match if all query tokens appear in either the value, dept, dataset.search, or text
    const isMatch = tokens.length === 0 || tokens.every(token => 
      val.includes(token) || 
      dept.includes(token) || 
      searchData.includes(token) || 
      text.includes(token)
    );

    item.style.display = isMatch ? 'flex' : 'none';
    if (isMatch) matches++;
  });

  if (clearBtn) clearBtn.style.display = q ? 'flex' : 'none';
  if (countText) {
    const totalTeachers = Math.max(0, items.length - 1);
    countText.textContent = q ? `${matches} matching faculty` : `Available Faculty (${totalTeachers})`;
  }
  if (emptyBox) {
    emptyBox.style.display = matches === 0 ? 'flex' : 'none';
    if (emptyQuerySpan) emptyQuerySpan.textContent = rawQuery;
  }
}

function selectFaculty(val) {
  state.selectedFaculty = val || 'all';
  closeFacultyDropdown();
  render();
}
function selectWorkloadTab(tab) {
  state.workloadTab = tab;
  render();
}
window.selectWorkloadTab = selectWorkloadTab;
window.selectFacultyMember = selectFaculty;
window.selectFaculty = selectFaculty;
window.toggleFacultyDropdown = toggleFacultyDropdown;
window.openFacultyDropdown = openFacultyDropdown;
window.closeFacultyDropdown = closeFacultyDropdown;
window.filterFacultyDropdown = filterFacultyDropdown;

function renderTeacherWeeklyGrid(entries) {
  if (typeof TeacherTimetable !== 'undefined' && typeof TeacherTimetable.renderHtml === 'function') {
    const sets = (typeof TIMING_SETS !== 'undefined' && Array.isArray(TIMING_SETS) && TIMING_SETS.length)
      ? TIMING_SETS
      : TeacherTimetable.CANONICAL_TIMING_SETS;
    return TeacherTimetable.renderHtml({
      timingSets: sets,
      slots: entries,
      classes: (_masterData && _masterData.classes) || [],
      timeFormat: '12h',
      theme: 'light'
    });
  }

  const starts = new Map(entries.map(x => [`${x.day}:${x.period}`, x]));
  const occupied = new Set();
  const isFrozen = state.freezePanes !== false;

  let html = `<div class="timetable-wrap ${isFrozen ? 'frozen-panes' : ''}">
    <table class="tt-grid">
      <thead>
        <tr>
          <th>
            <div class="day-time-head">
              <span>Day / Period</span>
              <button type="button" class="th-freeze-btn ${isFrozen ? 'active' : ''}" title="${isFrozen ? 'Day & Timing frozen on scroll. Click to unfreeze' : 'Click to freeze Day & Timing headers on scroll'}">
                <re-icon icon="pin"></re-icon>
              </button>
            </div>
          </th>
          ${PERIODS.map(p => `<th>
            <div class="period-head">
              <span class="p-name">${esc(p[3] || p[0])}</span>
              <span class="p-time">${esc(format12h(p[1]))} – ${esc(format12h(p[2]))}</span>
            </div>
          </th>`).join('')}
        </tr>
      </thead>
      <tbody>`;

  getActiveDays().forEach(day => {
    html += `<tr>
      <td>
        <div class="day-label">${day}</div>
        <div class="day-date">Weekly Matrix</div>
      </td>`;

    let index = 0;
    while (index < PERIODS.length) {
      const period = PERIODS[index];
      if (BREAK_PERIODS.has(period[0])) {
        html += `<td class="break-cell">BREAK</td>`;
        index += 1;
        continue;
      }

      if (occupied.has(`${day}:${period[0]}`)) {
        index += 1;
        continue;
      }

      const entry = starts.get(`${day}:${period[0]}`);
      if (entry) {
        const span = Math.max(1, Math.min(Number(entry.duration || 1), PERIODS.length - index));
        const isLab = entry.type === 'Lab' || (entry.subject || '').toLowerCase().includes('lab');
        const endP = PERIODS[Math.min(PERIODS.length - 1, index + span - 1)] || period;
        const fbClock = (period && period[1] && endP && endP[2]) ? `${format12h(period[1])} – ${format12h(endP[2])}` : '';
        const fbHoverId = (typeof TTSlotHover !== 'undefined' && TTSlotHover && typeof TTSlotHover.register === 'function')
          ? TTSlotHover.register({
              ...entry,
              className: entry.className || entry.section || '',
              day,
              period: period[0],
              span,
              clockRange: fbClock,
              masters: _masterData
            })
          : '';
        const fbHoverAttr = fbHoverId ? ` data-slot-hover="${esc(fbHoverId)}"` : '';

        html += `<td colspan="${span}">
          <div class="faculty-slot-card"${fbHoverAttr} style="${isLab ? 'border-left:3px solid #d97706;' : 'border-left:3px solid var(--gM,#388e3c);'}">
            <div class="faculty-slot-sub"><b>${esc((() => {
              const s = entry.subject || entry.subjectName || 'Subject';
              if (/^[0-9a-fA-F]{24}$/.test(s)) {
                const m = (_masterData.subjects || []).find(sub => String(sub._id) === s);
                return m ? ([m.code || m.courseCode, m.shortForm || m.name].filter(Boolean).join(' ') || m.name) : 'Subject';
              }
              return s;
            })())}</b></div>
            <div class="faculty-slot-meta">
              <span class="faculty-slot-cls" style="font-size:11px;font-weight:700;color:var(--gD,#1b5e20);background:var(--gLt,#e8f5e9);padding:1px 6px;border-radius:4px;display:inline-flex;align-items:center;gap:3px;"><re-icon icon="chalkboard"></re-icon> ${esc(entry.className || entry.section || '')}</span>
              <span style="font-size:11px;color:var(--tmu);"><re-icon icon="pin"></re-icon> ${esc(entry.room)}</span>
              ${span > 1 ? `<span class="pill warn" style="font-size:9.5px;padding:1px 4px;">${span}p</span>` : ''}
            </div>
          </div>
        </td>`;

        for (let n = 0; n < span; n += 1) occupied.add(`${day}:${PERIODS[index + n]?.[0]}`);
        index += span;
        continue;
      }

      html += `<td><div style="text-align:center;color:var(--tmu);font-size:11.5px;opacity:0.4;">—</div></td>`;
      index += 1;
    }
    html += '</tr>';
  });

  html += `</tbody></table></div>`;
  return html;
}

// ── ROOM DROPDOWN HELPERS ──
function getActiveRoomCard(triggerEl) {
  if (triggerEl) {
    const card = triggerEl.closest('#tt-room-selector-card, .tt-class-selector-card, #tt-room-dropdown');
    if (card) return card;
  }
  const fullPage = document.getElementById('tt-full-page-container');
  if (fullPage && fullPage.style.display !== 'none') {
    const card = fullPage.querySelector('#tt-room-selector-card') || fullPage.querySelector('#tt-room-dropdown');
    if (card) return card;
  }
  const activePane = document.querySelector('.tt-tab-pane:not([hidden])');
  if (activePane) {
    const card = activePane.querySelector('#tt-room-selector-card') || activePane.querySelector('#tt-room-dropdown');
    if (card) return card;
  }
  return document.getElementById('tt-room-selector-card') || document.getElementById('tt-room-dropdown');
}

function openRoomDropdown(triggerEl) {
  const host = getActiveRoomCard(triggerEl);
  const dd = (host && host.id === 'tt-room-dropdown') ? host : (host ? host.querySelector('#tt-room-dropdown') : document.getElementById('tt-room-dropdown'));
  const menu = dd ? (dd.querySelector('.tt-dropdown-menu') || document.getElementById('tt-room-dropdown-menu')) : document.getElementById('tt-room-dropdown-menu');
  const trigger = dd ? (dd.querySelector('.tt-dropdown-trigger') || document.getElementById('tt-room-dropdown-trigger')) : document.getElementById('tt-room-dropdown-trigger');
  const searchInput = dd ? (dd.querySelector('.tt-dropdown-search-input') || document.getElementById('tt-room-search-input')) : document.getElementById('tt-room-search-input');
  if (!dd || !menu) return;

  closeCascadeDropdowns();
  if (typeof closeFacultyDropdown === 'function') closeFacultyDropdown();

  dd.classList.add('is-open');
  if (host && host !== dd) host.classList.add('dropdown-active');
  menu.style.display = 'block';
  if (trigger) trigger.setAttribute('aria-expanded', 'true');

  if (searchInput) {
    searchInput.value = '';
    filterRoomDropdown('', searchInput);
    setTimeout(() => {
      try { searchInput.focus(); } catch (e) {}
    }, 30);
  }

  const activeItem = menu.querySelector('.tt-dropdown-item.selected');
  if (activeItem) {
    activeItem.scrollIntoView({ block: 'nearest' });
  }
}

function closeRoomDropdown(triggerEl) {
  const host = getActiveRoomCard(triggerEl);
  const dd = (host && host.id === 'tt-room-dropdown') ? host : (host ? host.querySelector('#tt-room-dropdown') : document.getElementById('tt-room-dropdown'));
  if (dd) {
    dd.classList.remove('is-open');
    const menu = dd.querySelector('.tt-dropdown-menu') || document.getElementById('tt-room-dropdown-menu');
    if (menu) menu.style.display = 'none';
    const trigger = dd.querySelector('.tt-dropdown-trigger') || document.getElementById('tt-room-dropdown-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }
  if (host && host !== dd) host.classList.remove('dropdown-active');
}

function toggleRoomDropdown(triggerEl) {
  const host = getActiveRoomCard(triggerEl);
  const dd = (host && host.id === 'tt-room-dropdown') ? host : (host ? host.querySelector('#tt-room-dropdown') : document.getElementById('tt-room-dropdown'));
  if (dd && dd.classList.contains('is-open')) {
    closeRoomDropdown(triggerEl);
  } else {
    openRoomDropdown(triggerEl);
  }
}

function filterRoomDropdown(rawQuery, inputEl) {
  const q = String(rawQuery || '').trim().toLowerCase();
  const host = inputEl ? inputEl.closest('#tt-room-dropdown, #tt-room-selector-card, .tt-class-selector-card') : getActiveRoomCard();
  const dd = (host && host.id === 'tt-room-dropdown') ? host : (host ? host.querySelector('#tt-room-dropdown') : document.getElementById('tt-room-dropdown'));
  if (!dd) return;

  const list = dd.querySelector('#tt-room-options-list');
  const emptyBox = dd.querySelector('#tt-room-dropdown-empty');
  const emptyQuerySpan = dd.querySelector('#tt-empty-room-query');
  const clearBtn = dd.querySelector('#tt-room-search-clear');
  const countText = dd.querySelector('#tt-room-dropdown-count-text');
  if (!list) return;

  const items = list.querySelectorAll('.tt-dropdown-item');
  let matches = 0;
  items.forEach(item => {
    const val = (item.dataset.value || '').toLowerCase();
    const text = (item.innerText || '').toLowerCase();
    const isMatch = !q || val.includes(q) || text.includes(q);
    item.style.display = isMatch ? 'flex' : 'none';
    if (isMatch) matches++;
  });

  if (clearBtn) clearBtn.style.display = q ? 'flex' : 'none';
  if (countText) {
    countText.textContent = q ? `${matches} matching facilities` : `Available Facilities (${items.length - 1})`;
  }
  if (emptyBox) {
    emptyBox.style.display = matches === 0 ? 'flex' : 'none';
    if (emptyQuerySpan) emptyQuerySpan.textContent = rawQuery;
  }
}

function selectRoom(val) {
  state.selectedRoom = val || '__all__';
  closeRoomDropdown();
  render();
}
window.selectRoom = selectRoom;
window.toggleRoomDropdown = toggleRoomDropdown;
window.openRoomDropdown = openRoomDropdown;
window.closeRoomDropdown = closeRoomDropdown;
window.filterRoomDropdown = filterRoomDropdown;

// ── CONFLICT & HOD APPROVALS VIEW (Item 6) ──
function approvalsView() {
  if (!canAccessApprovals()) {
    return heading('Audit & Integrity', 'Conflict & Verification Center', 'Access Restricted', '') +
      `<div class="panel" style="padding:32px 20px;text-align:center;max-width:650px;margin:30px auto;border-radius:12px;box-shadow:0 4px 12px rgba(0,0,0,0.05);">
        <div style="font-size:40px;color:#dc2626;margin-bottom:14px;"><re-icon icon="shield-alert" size="44"></re-icon></div>
        <h3 style="font-size:17px;font-weight:700;color:var(--td);margin-bottom:8px;">Conflict & Approvals Portal Restricted</h3>
        <p style="color:var(--tmu);font-size:13.5px;line-height:1.55;margin:0 auto 20px;">
          Timetable verification requests, reviews, and conflict approvals are strictly accessible by <b>Timetable Coordinators</b> and <b>Department HoDs</b> only. System Administrators do not have access to this portal.
        </p>
        <button type="button" class="btn-pri" onclick="switchTab('grid')" style="font-weight:600;padding:8px 18px;border-radius:8px;">
          <re-icon icon="arrow-left"></re-icon> Back to Timetable Workspace
        </button>
      </div>`;
  }

  return heading('Audit & Integrity', 'Conflict & Verification Center', 'Review Department HoD approval status and publish approved schedules to live production', '') +
    `<div class="panel" id="tt-commit-approvals-panel" style="margin-bottom:18px;">
      <div class="panel-head">
        <div>
          <h2>Timetable Push Approvals &amp; Tracker</h2>
          <p>Per-HoD approval chips, daily 09:00 IST reminders, slot-pinned comments, and coordinator withdrawal.</p>
        </div>
        <div style="display:flex;gap:8px;">
          <button type="button" class="btn-out" id="refresh-commit-approvals-btn" style="padding:4px 12px;font-size:12px"><re-icon icon="refresh"></re-icon> Refresh</button>
        </div>
      </div>
      <div id="tt-commit-approvals-mount" style="padding:14px 16px;">
        ${state.loadingCommitApprovals ? '<div style="padding:20px;text-align:center;color:var(--tmu);font-size:12.5px;">Loading commit approvals…</div>' : ''}
      </div>
    </div>`;
}

function historyView() {
  state.historyTrack = state.env || 'production';
  const versions = state.versions || [];
  const isDev = state.historyTrack === 'development';
  return heading('Audit Trail', 'Version History', 'Immutable snapshots and development workspace drafts', button('↻ Refresh', 'btn-out', 'refresh-versions-btn')) +
    renderClassSelectorBar() +
    `<div class="panel">
      <div class="panel-head" style="flex-wrap:wrap;gap:12px;">
        <div>
          <h2>${isDev ? '<re-icon icon="settings"></re-icon> Development Drafts History' : '<re-icon icon="rocket"></re-icon> Live Production Publication Log'}</h2>
          <p>${isDev ? 'Working revisions and draft iterations saved in the development workspace.' : 'Audit trail of deployed semester timetables with one-click restore to draft editor.'}</p>
        </div>
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="pill ${isDev ? 'warn' : 'pri'}" style="font-weight:700;padding:6px 12px;font-size:12px;" title="Switch environment using the topbar toggle">
            ${isDev ? '<re-icon icon="settings"></re-icon> Development Mode' : '<re-icon icon="rocket"></re-icon> Live Production'}
          </span>
          <span class="pill pri">${versions.length} ${isDev ? 'draft' : 'snapshot'}${versions.length === 1 ? '' : 's'}</span>
        </div>
      </div>
      ${state.loadingVersions
        ? '<div style="text-align:center;padding:36px;color:var(--tmu);font-size:13px;">Syncing version records…</div>'
        : (!versions.length
          ? emptyState(
              isDev ? 'No Development Drafts Found' : 'No Publication History Found',
              isDev ? 'No saved draft revisions exist for this class. Save a timetable draft in Development mode to create one.' : 'Snapshot versions are automatically created whenever a coordinator publishes a draft timetable to production.'
            )
          : `${isDev ? '<div style="display:flex;justify-content:flex-end;padding:8px 16px 0;"><button type="button" class="btn-out" id="compare-versions-btn" disabled style="padding:4px 12px;font-size:11.5px;">Compare 2 selected versions</button></div>' : ''}<div style="overflow-x:auto;">
              <table class="table">
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>${isDev ? 'When' : 'Published Date'}</th>
                    <th>${isDev ? 'Who' : 'Published By'}</th>
                    <th>Class / Section</th>
                    <th>${isDev ? 'What changed' : 'Active Slots'}</th>
                    <th>${isDev ? 'Kind' : 'Change Summary'}</th>
                    <th style="text-align:right;">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${versions.map(v => {
                    const pubDate = isDev ? (v.startedAt || v.createdAt) : (v.publishedAt || v.updatedAt || v.createdAt);
                    const dateStr = pubDate ? new Date(pubDate).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
                    const slotCount = isDev ? 0 : ((v.snapshot?.grid || []).length);
                    const clsName = v.className || (v.snapshot?.className) || state.filterSection || 'Class';
                    const verLabel = isDev ? devVersionLabel(v) : (v.label || `v${v.snapshot?.version || 1}`);
                    const summaryOrStatus = isDev
                      ? (v.pinned ? '<span class="pill pri">Saved version</span>' : (v.source && v.source !== 'auto' ? `<span class="pill warn">${esc(v.source)}</span>` : '<span class="pill">Auto · 15 min</span>'))
                      : `<span style="font-size:12px;color:var(--tmu);max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-block;" title="${esc(v.changeSummary || '')}">${esc(v.changeSummary || 'Published from Development')}</span>`;

                    return `<tr>
                      <td>
                        <div style="display:flex;align-items:center;gap:8px;">
                          <span class="pill pri" style="font-weight:700;">${esc(verLabel)}</span>
                        </div>
                      </td>
                      <td style="font-size:12.5px;color:var(--td);">${esc(dateStr)}</td>
                      <td style="font-size:12.5px;"><b><re-icon icon="user"></re-icon> ${esc(isDev ? devAuthorsText(v) : (v.publishedBy || v.createdBy || 'Coordinator'))}</b></td>
                      <td><b>${esc(clsName)}</b></td>
                      <td><span class="pill" style="font-size:11px;">${isDev ? esc(devChangesText(v)) : slotCount + ' slots'}</span></td>
                      <td>${summaryOrStatus}</td>
                      <td style="text-align:right;">
                        <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;">
                          ${isDev ? `<label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;cursor:pointer;" title="Tick two versions to compare them"><input type="checkbox" class="compare-version-cb" data-version-id="${esc(v._id)}"> Compare</label>` : ''}
                          ${!isDev ? `<button class="btn-out inspect-version-btn" data-version-id="${esc(v._id)}" style="padding:4px 10px;font-size:11.5px;" title="Inspect timetable slots in this snapshot"><re-icon icon="eye"></re-icon> View</button>` : ''}
                          ${!isUserAdminOrPrincipalReadOnly() ? `<button class="btn-pri restore-version-btn" data-version-id="${esc(v._id)}" style="padding:4px 12px;font-size:11.5px;" title="Restore this version as working draft">↺ Restore to Draft</button>` : ''}
                        </div>
                      </td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>
            </div>`
        )}
    </div>`;
}

function attendanceView() {
  const d = state.attendanceInsights;
  const range = state.attendanceRange || 30;

  const rangeButtons = [7, 15, 30, 60].map(days => `
    <button type="button" class="att-range-btn ${range === days ? 'active' : ''}" data-days="${days}" style="padding:5px 12px;font-size:12px;font-weight:700;border:none;border-radius:6px;background:${range === days ? 'var(--gM, #2e7d32)' : 'transparent'};color:${range === days ? '#fff' : 'var(--td, #1a2e1a)'};cursor:pointer;transition:all .2s ease;">
      ${days}D
    </button>
  `).join('');

  const topButtons = `
    <div style="display:inline-flex;border-radius:8px;border:1px solid var(--br, rgba(27,94,32,0.15));background:#ffffff;padding:2px;">
      ${rangeButtons}
    </div>
    ${button('<re-icon icon="download"></re-icon> Export Student CSV', 'btn-out', 'export-attendance-csv')}
    ${button('↻ Refresh', 'btn-out', 'refresh-attendance-btn')}
  `;

  let contentHtml = '';

  if (state.loadingAttendance) {
    contentHtml = `<div class="panel" style="padding:48px 24px;text-align:center;">
      <div style="font-size:28px;margin-bottom:8px;"><re-icon icon="grid"></re-icon></div>
      <b style="font-size:15px;color:var(--td);">Analyzing Class Attendance Metrics…</b>
      <p style="font-size:12px;color:var(--tmu);margin-top:4px;">Aggregating sessions, student turnout patterns, method distributions, and period correlations.</p>
    </div>`;
  } else if (!d || !d.kpi || d.kpi.sessionCount === 0) {
    contentHtml = emptyState(
      'No Attendance Sessions Found',
      `No verified class sessions found for ${esc(state.filterSection || 'this class')} in the last ${range} days. Mark QR or manual attendance in Muster to populate live analytics.`
    );
  } else {
    const k = d.kpi;
    const isMeetingTarget = k.avgPercentage >= (k.minThreshold || 75);

    // KPI Cards
    const kpiHtml = `
      <div class="kpis" style="margin-bottom:20px;">
        <div class="kpi-card" style="border-left:4px solid ${isMeetingTarget ? 'var(--gM, #2e7d32)' : '#dc2626'};">
          <div class="kpi-val" style="color:${isMeetingTarget ? 'var(--gM, #2e7d32)' : '#dc2626'};">${k.avgPercentage}%</div>
          <div class="kpi-lbl">Class Average Turnout</div>
          <div style="font-size:11px;color:${isMeetingTarget ? '#166534' : '#991b1b'};margin-top:4px;font-weight:600;">
            ${isMeetingTarget ? '<re-icon icon="check"></re-icon> Meeting 75% target' : '<re-icon icon="alert-triangle"></re-icon> Below 75% requirement'}
          </div>
        </div>
        <div class="kpi-card" style="border-left:4px solid ${k.defaultersCount > 0 ? '#dc2626' : '#2e7d32'};">
          <div class="kpi-val" style="color:${k.defaultersCount > 0 ? '#dc2626' : 'var(--td)'};">${k.defaultersCount}</div>
          <div class="kpi-lbl">Defaulter Students</div>
          <div style="font-size:11px;color:var(--tmu);margin-top:4px;">Students with &lt; 75% attendance</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-val">${k.sessionCount}</div>
          <div class="kpi-lbl">Class Sessions Held</div>
          <div style="font-size:11px;color:var(--tmu);margin-top:4px;">${k.totalMarks} total student verifications</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-val" style="font-size:19px;">${esc(k.topMethod)}</div>
          <div class="kpi-lbl">Primary Capture Method</div>
          <div style="font-size:11px;color:var(--tmu);margin-top:4px;">Quick Pass · Live QR · Rep · Manual</div>
        </div>
      </div>
    `;

    // Method breakdown progress bars
    const totalM = d.methods.total || 1;
    const methodItems = [
      { label: 'Quick Pass (12-Char Code)', count: d.methods.quickPass, color: '#3b82f6', bg: '#eff6ff' },
      { label: 'Live Scan / QR (7-Layer)', count: d.methods.liveScan, color: '#10b981', bg: '#ecfdf5' },
      { label: 'Rep Share (Class Rep)', count: d.methods.repShare, color: '#8b5cf6', bg: '#f5f3ff' },
      { label: 'Manual Teacher Marking', count: d.methods.manual, color: '#f59e0b', bg: '#fffbeb' }
    ];

    const methodBarsHtml = methodItems.map(m => {
      const pct = Math.round((m.count / totalM) * 100);
      return `
        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:600;margin-bottom:4px;">
            <span style="color:var(--td);">${m.label}</span>
            <span style="color:var(--tmu);">${m.count} marks (${pct}%)</span>
          </div>
          <div style="width:100%;height:8px;background:${m.bg};border-radius:6px;overflow:hidden;border:1px solid rgba(0,0,0,.06);">
            <div style="width:${pct}%;height:100%;background:${m.color};border-radius:6px;transition:width .4s ease;"></div>
          </div>
        </div>
      `;
    }).join('');

    // Period-wise chart
    let lowestPeriod = null;
    let lowestPct = 101;
    const periodBars = (d.periodWise || []).map(p => {
      if (p.total > 0 && p.percentage < lowestPct) {
        lowestPct = p.percentage;
        lowestPeriod = p.period;
      }
      const barH = Math.max(10, Math.round((p.percentage / 100) * 110));
      const barColor = p.percentage >= 80 ? '#10b981' : (p.percentage >= 65 ? '#3b82f6' : '#ef4444');
      return `
        <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;" title="Period ${p.period}: ${p.percentage}% attendance (${p.present}/${p.total})">
          <div style="font-size:10px;font-weight:700;color:var(--tmu);">${p.total ? p.percentage + '%' : '—'}</div>
          <div style="width:100%;max-width:32px;height:${barH}px;background:${p.total ? barColor : 'var(--br,#e2e8f0)'};border-radius:5px 5px 0 0;transition:height .3s ease;"></div>
          <div style="font-size:11px;font-weight:700;color:var(--td);margin-top:2px;">P${p.period}</div>
        </div>
      `;
    }).join('');

    const periodInsightText = lowestPeriod
      ? `<re-icon icon="alert-triangle"></re-icon> Lowest turnout detected in <b>Period ${lowestPeriod} (${lowestPct}% average)</b>. Consider scheduling interactive sessions or tutorials earlier in the day.`
      : 'Consistent attendance distribution maintained across teaching periods.';

    // Consecutive alerts
    const alertsHtml = (d.consecutiveAlerts || []).length === 0
      ? `<div style="text-align:center;padding:24px;color:#10b981;font-weight:600;font-size:12.5px;"><re-icon icon="check"></re-icon> No consecutive absence patterns detected (all enrolled students are attending regularly).</div>`
      : `<div style="overflow-x:auto;">
          <table class="table">
            <thead>
              <tr>
                <th>Student Name</th>
                <th>Register No</th>
                <th>Consecutive Absences</th>
                <th>Overall Turnout</th>
                <th>Last Attended</th>
              </tr>
            </thead>
            <tbody>
              ${d.consecutiveAlerts.map(a => `
                <tr>
                  <td><b>${esc(a.name)}</b></td>
                  <td><code>${esc(a.regNo)}</code></td>
                  <td><span class="pill red" style="font-weight:800;">${a.consecutive} consecutive classes missed</span></td>
                  <td><b style="color:${a.percentage < 75 ? '#dc2626' : 'var(--td)'};">${a.percentage}%</b></td>
                  <td style="color:var(--tmu);font-size:12px;">${esc(a.lastAttended || '—')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>`;

    // Filter student summary by search
    const q = (state.attendanceSearch || '').toLowerCase().trim();
    const filteredStudents = (d.studentSummary || []).filter(s =>
      !q || (s.name && s.name.toLowerCase().includes(q)) || (s.regNo && s.regNo.toLowerCase().includes(q))
    );

    // Student roster table
    const rosterTableHtml = filteredStudents.length === 0
      ? `<div style="text-align:center;padding:24px;color:var(--tmu);font-size:12.5px;">No students matching "${esc(state.attendanceSearch)}".</div>`
      : `<div style="overflow-x:auto;">
          <table class="table">
            <thead>
              <tr>
                <th>Register No</th>
                <th>Student Name</th>
                <th>Sessions Held</th>
                <th>Attended</th>
                <th>Attendance %</th>
                <th style="min-width:140px;">Turnout Meter</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${filteredStudents.map(s => {
                const statusPill = s.status === 'good'
                  ? '<span class="pill pri">Good (≥85%)</span>'
                  : (s.status === 'warning' ? '<span class="pill warn">Warning (75–84%)</span>' : '<span class="pill red">Defaulter (&lt;75%)</span>');
                const meterColor = s.percentage >= 85 ? '#10b981' : (s.percentage >= 75 ? '#f59e0b' : '#ef4444');
                return `
                  <tr>
                    <td><code>${esc(s.regNo)}</code></td>
                    <td><b>${esc(s.name)}</b></td>
                    <td>${s.held}</td>
                    <td>${s.attended}</td>
                    <td><b style="color:${meterColor};font-size:13.5px;">${s.percentage}%</b></td>
                    <td>
                      <div style="width:100%;height:8px;background:var(--br,#e2e8f0);border-radius:4px;overflow:hidden;">
                        <div style="width:${s.percentage}%;height:100%;background:${meterColor};border-radius:4px;"></div>
                      </div>
                    </td>
                    <td>${statusPill}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>`;

    contentHtml = `
      ${kpiHtml}

      <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(360px, 1fr));gap:20px;margin-bottom:20px;">
        <!-- Card 1: Method Breakdown -->
        <div class="panel" style="margin-bottom:0;">
          <div class="panel-head">
            <div>
              <h2>Attendance Capture Methods</h2>
              <p>Breakdown across Quick Pass, Live QR, Rep Share, and Manual</p>
            </div>
          </div>
          <div class="panel-body" style="padding:18px 22px;">
            ${methodBarsHtml}
          </div>
        </div>

        <!-- Card 2: Period Turnout Comparison -->
        <div class="panel" style="margin-bottom:0;">
          <div class="panel-head">
            <div>
              <h2>Period-Wise Turnout (P1–P9)</h2>
              <p>Comparison of attendance percentages across time slots</p>
            </div>
          </div>
          <div class="panel-body" style="padding:18px 22px;">
            <div style="display:flex;align-items:flex-end;gap:6px;height:140px;padding-top:10px;border-bottom:1px solid var(--br,#e2e8f0);margin-bottom:12px;">
              ${periodBars}
            </div>
            <div style="font-size:11.5px;color:var(--td);line-height:1.4;">${periodInsightText}</div>
          </div>
        </div>
      </div>

      <!-- Consecutive Absence Alerts -->
      <div class="panel" style="margin-bottom:20px;">
        <div class="panel-head">
          <div>
            <h2><re-icon icon="alert-triangle"></re-icon> Consecutive Absence Alerts (3+ Missed Classes)</h2>
            <p>Students exhibiting chronic attendance gaps requiring advisor intervention</p>
          </div>
          <span class="pill ${d.consecutiveAlerts.length ? 'red' : 'pri'}">${d.consecutiveAlerts.length} Student${d.consecutiveAlerts.length === 1 ? '' : 's'}</span>
        </div>
        ${alertsHtml}
      </div>

      ${(function() {
        const ped = state.pedagogicalInsights;
        if (!ped || !Array.isArray(ped.matrix)) return '';
        const pDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const pNums = [1, 2, 3, 4, 5, 6, 7, 8, 9];
        let matrixRowsHtml = '';
        for (const dKey of pDays) {
          matrixRowsHtml += `<tr><td style="font-weight:700;padding:8px 12px;background:#f8fafc;border-bottom:1px solid #e2e8f0;">${dKey}</td>`;
          for (const p of pNums) {
            const cell = ped.matrix.find(m => m.day === dKey && m.period === p);
            let bg = '#f8fafc';
            let textColor = '#64748b';
            let valText = '—';
            if (cell && cell.avgAttendance !== null && cell.markedSessions > 0) {
              valText = `${cell.avgAttendance}%`;
              if (cell.level === 'high') {
                bg = '#dcfce7';
                textColor = '#166534';
              } else if (cell.level === 'medium') {
                bg = '#fef3c7';
                textColor = '#92400e';
              } else {
                bg = '#fee2e2';
                textColor = '#dc2626';
              }
            }
            matrixRowsHtml += `<td style="padding:8px;text-align:center;background:${bg};color:${textColor};font-weight:700;font-size:11px;border:1px solid #e2e8f0;" title="${dKey} Period ${p}: ${cell ? cell.markedSessions : 0} sessions, ${valText}">${valText}</td>`;
          }
          matrixRowsHtml += `</tr>`;
        }

        let recsHtml = '';
        if (Array.isArray(ped.recommendations) && ped.recommendations.length > 0) {
          recsHtml = `
            <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:14px 18px;margin-top:16px;">
              <div style="font-size:13px;font-weight:700;color:#92400e;margin-bottom:8px;display:flex;align-items:center;gap:6px;">
                <span>💡</span> Automated Timetable Optimization Recommendations
              </div>
              <ul style="margin:0;padding-left:18px;font-size:12px;color:#78350f;line-height:1.6;">
                ${ped.recommendations.map(r => `<li>${esc(r.suggestion)}</li>`).join('')}
              </ul>
            </div>
          `;
        }

        return `
          <div class="panel" style="margin-bottom:20px;">
            <div class="panel-head">
              <div>
                <h2>Period × Day Attendance Drop-off Heatmap</h2>
                <p>Systemic attendance turnout analysis across bell schedule periods and weekdays.</p>
              </div>
              ${ped.punctuality ? `
              <div style="display:flex;align-items:center;gap:12px;font-size:12px;">
                <span class="pill" style="background:#f0fdf4;color:#166534;border:1px solid #bbf7d0;">
                  ⏱ ${ped.punctuality.onTimeRate}% On-Time Starts
                </span>
                <span class="pill" style="background:#eff6ff;color:#1e40af;border:1px solid #bfdbfe;">
                  Avg Delay: ${ped.punctuality.avgDelayMinutes} min
                </span>
              </div>
              ` : ''}
            </div>
            <div style="overflow-x:auto;">
              <table class="data-table" style="width:100%;border-collapse:collapse;margin-top:8px;">
                <thead>
                  <tr style="background:#f1f5f9;">
                    <th style="padding:8px 12px;text-align:left;border-bottom:1px solid #cbd5e1;">Day</th>
                    ${pNums.map(p => `<th style="padding:8px;text-align:center;border-bottom:1px solid #cbd5e1;font-size:11px;">P${p}</th>`).join('')}
                  </tr>
                </thead>
                <tbody>
                  ${matrixRowsHtml}
                </tbody>
              </table>
            </div>
            ${recsHtml}
          </div>
        `;
      })()}

      <!-- Student Roster Table -->
      <div class="panel">
        <div class="panel-head">
          <div>
            <h2>Student Attendance Summary</h2>
            <p>Individual student turnout rates for ${esc(d.classInfo.name || state.filterSection || 'Class')}</p>
          </div>
          <span class="pill pri">${filteredStudents.length} Students</span>
        </div>
        ${rosterTableHtml}
      </div>
    `;
  }

  // Filter bar
  const filterBarHtml = `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:18px;flex-wrap:wrap;">
      <div style="display:flex;align-items:center;gap:8px;">
        <label style="font-size:12.5px;font-weight:700;color:var(--td);">Subject:</label>
        <div class="tt-custom-dropdown" id="att-subject-dropdown" style="min-width:220px;">
          <input type="hidden" id="att-subject-filter" value="${esc(state.attendanceSubject || '')}">
          <div class="tt-dropdown-trigger" id="att-subject-trigger" onclick="event.stopPropagation(); toggleAttSubjectDropdown(this);" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false" style="height:34px;padding:4px 10px;background:var(--cardBg,#fff);border:1px solid var(--br);border-radius:7px;cursor:pointer;" title="Filter by Subject">
            <div class="tt-dropdown-trigger-left" style="display:flex;align-items:center;gap:8px;overflow:hidden;">
              <span class="tt-dropdown-trigger-icon"><re-icon icon="book-open"></re-icon></span>
              <span class="tt-dropdown-trigger-text" id="att-selected-subject-label" style="font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(state.attendanceSubject || 'All Subjects')}</span>
            </div>
            <div class="tt-dropdown-trigger-right" style="display:flex;align-items:center;gap:6px;">
              <span class="tt-dropdown-trigger-badge">${state.attendanceSubject ? 'Filtered' : `${SUBJECTS.length} Subjects`}</span>
              <span class="tt-dropdown-trigger-arrow">▾</span>
            </div>
          </div>
          <div class="tt-dropdown-menu" id="att-subject-menu" role="listbox" style="display:none;min-width:240px;">
            <div class="tt-dropdown-search-box">
              <span class="tt-dropdown-search-icon"><re-icon icon="search"></re-icon></span>
              <input type="text" class="tt-dropdown-search-input" id="att-subject-search-input" oninput="filterAttSubjectDropdown(this.value, this)" placeholder="Search subjects…" autocomplete="off" spellcheck="false">
              <button type="button" class="tt-dropdown-search-clear" onclick="event.stopPropagation(); const si = this.closest('.tt-custom-dropdown').querySelector('.tt-dropdown-search-input'); if(si){ si.value=''; filterAttSubjectDropdown('', si); si.focus(); }" style="display:none;" title="Clear search"><re-icon icon="x"></re-icon></button>
            </div>
            <div class="tt-dropdown-list" id="att-subject-options-list">
              <div class="tt-dropdown-item ${!state.attendanceSubject ? 'selected' : ''}" data-value="" onclick="event.stopPropagation(); selectAttSubject('');" role="option">
                <div class="tt-dropdown-item-left">
                  <span class="tt-dropdown-item-dot"></span>
                  <span class="tt-dropdown-item-text" style="font-weight:700;">All Subjects</span>
                </div>
                <div class="tt-dropdown-item-right">
                  ${!state.attendanceSubject ? '<span class="tt-dropdown-item-check"><re-icon icon="check"></re-icon></span>' : ''}
                </div>
              </div>
              ${SUBJECTS.map(s => `
                <div class="tt-dropdown-item ${state.attendanceSubject === s ? 'selected' : ''}" data-value="${esc(s)}" onclick="event.stopPropagation(); selectAttSubject('${esc(s)}');" role="option">
                  <div class="tt-dropdown-item-left">
                    <span class="tt-dropdown-item-dot"></span>
                    <span class="tt-dropdown-item-text">${esc(s)}</span>
                  </div>
                  <div class="tt-dropdown-item-right">
                    ${state.attendanceSubject === s ? '<span class="tt-dropdown-item-check"><re-icon icon="check"></re-icon></span>' : ''}
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      </div>
      <div style="flex:1;min-width:220px;">
        <input type="text" id="att-student-search" class="search-input" placeholder="Search student by name or register no…" value="${esc(state.attendanceSearch)}" style="height:34px;padding:4px 12px;width:100%;border-radius:7px;">
      </div>
    </div>
  `;

  return heading(
    'Attendance Intelligence',
    'Class Attendance Analytics',
    'Real-time class turnout rates, method verification metrics, student alerts, and period correlations',
    topButtons
  ) + renderClassSelectorBar() + filterBarHtml + contentHtml;
}

function toggleAttSubjectDropdown(triggerEl) {
  const dd = triggerEl ? triggerEl.closest('#att-subject-dropdown') : document.getElementById('att-subject-dropdown');
  const isOpen = dd && dd.classList.contains('is-open');
  closeCascadeDropdowns();
  if (!isOpen && dd) {
    dd.classList.add('is-open');
    const menu = dd.querySelector('#att-subject-menu') || document.getElementById('att-subject-menu');
    if (menu) menu.style.display = 'block';
    const trigger = dd.querySelector('#att-subject-trigger') || document.getElementById('att-subject-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
    const sInput = dd.querySelector('#att-subject-search-input');
    if (sInput) {
      sInput.value = '';
      sInput.focus();
    }
  }
}

async function selectAttSubject(subj) {
  state.attendanceSubject = subj || '';
  closeCascadeDropdowns();
  await loadAttendanceInsights();
  render();
}

function filterAttSubjectDropdown(query, inputEl) {
  const dd = inputEl ? inputEl.closest('#att-subject-dropdown') : document.getElementById('att-subject-dropdown');
  if (!dd) return;
  const q = (query || '').toLowerCase().trim();
  const clearBtn = dd.querySelector('.tt-dropdown-search-clear');
  if (clearBtn) clearBtn.style.display = q ? 'block' : 'none';
  const items = dd.querySelectorAll('.tt-dropdown-item');
  items.forEach(item => {
    const text = item.textContent.toLowerCase();
    item.style.display = (!q || text.includes(q)) ? '' : 'none';
  });
}

// ── Department Subjects Curriculum Management View ──
async function loadSubjectsData() {
  try {
    state.loadingSubjects = true;
    state.loading = true;
    setLiveSyncStatus('loading', 'Loading..');
    const params = new URLSearchParams();
    if (state.subjectDeptFilter && state.subjectDeptFilter !== 'all') {
      params.set('deptId', state.subjectDeptFilter);
    }
    if (state.subjectRegFilter && state.subjectRegFilter !== 'all') {
      params.set('regulation', state.subjectRegFilter);
    }
    const q = params.toString();
    const data = await apiCall('GET', '/subjects' + (q ? `?${q}` : ''));
    state.subjectsList = Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('Failed to load subjects:', err);
    state.subjectsList = [];
    if (typeof dbToast === 'function') dbToast('Unable to load the timetable right now. Check your connection and try again.', 'error');
  } finally {
    state.loadingSubjects = false;
    state.loading = false;
  }
}

function renderSubjectSelectorCard() {
  const depts = _masterData.departments || [];
  const regs = _masterData.regulations || [];
  const subjects = state.subjectsList || [];

  const curDept = state.subjectDeptFilter || 'all';
  const curReg = state.subjectRegFilter || 'all';
  const curSubj = state.subjectFilter || 'all';
  const isAllSubj = !curSubj || curSubj === 'all';

  const foundDept = depts.find(d => String(d._id) === String(curDept));
  const deptLabel = curDept === 'all' ? 'All Departments' : (foundDept ? (foundDept.name || foundDept.code) : curDept);

  const foundReg = regs.find(r => (r.code || r) === curReg);
  const regLabel = curReg === 'all' ? 'All Regulations' : (foundReg ? (foundReg.name ? `${foundReg.code} - ${foundReg.name}` : foundReg.code || foundReg) : curReg);

  const foundSubj = isAllSubj ? null : subjects.find(s => (s.code && s.code === curSubj) || String(s._id) === curSubj);
  const subjDisplayLabel = isAllSubj ? 'All Subjects' : (foundSubj ? `${foundSubj.code || ''} ${foundSubj.shortName || foundSubj.name}`.trim() : curSubj);

  return `
    <div class="tt-class-selector-card" id="tt-subject-selector-card">
      <div class="tt-class-selector-left" onclick="event.stopPropagation(); toggleSubjectDropdown(this);" style="cursor:pointer;" title="Click to search and select curriculum subject">
        <div class="tt-class-selector-icon"><re-icon icon="book-open"></re-icon></div>
        <div class="tt-class-selector-details">
          <div class="tt-class-selector-label">Department Subjects Matrix</div>
          <div class="tt-class-selector-sub">Filter curriculum by department and regulation or search by course code</div>
        </div>
      </div>

      <div class="tt-class-selector-right">
        <div class="tt-cascade-flow">
          <!-- 1. DEPARTMENT CASCADE SELECTOR -->
          <div class="tt-cascade-dropdown" id="tt-subj-dept-dropdown">
            <div class="tt-cascade-trigger ${curDept !== 'all' ? 'has-filter' : ''}" id="tt-subj-dept-trigger" onclick="event.stopPropagation(); toggleSubjDeptDropdown(this);" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false" title="Filter by Department">
              <span class="tt-cascade-trigger-icon"><re-icon icon="building"></re-icon></span>
              <span class="tt-cascade-trigger-text" id="tt-selected-subj-dept-label">${esc(deptLabel)}</span>
              <span class="tt-cascade-trigger-arrow">▾</span>
            </div>
            <div class="tt-cascade-menu" id="tt-subj-dept-menu" role="listbox" style="display:none;">
              <div class="tt-cascade-menu-header">
                <span>Department</span>
                ${curDept !== 'all' ? '<button type="button" class="tt-cascade-reset" onclick="event.stopPropagation(); selectSubjectDept(\'all\');" data-action="reset-subj-dept">Reset</button>' : ''}
              </div>
              <div class="tt-cascade-list">
                <div class="tt-cascade-item ${curDept === 'all' ? 'selected' : ''}" data-value="all" onclick="event.stopPropagation(); selectSubjectDept('all');" role="option">
                  <span class="tt-cascade-item-dot"></span>
                  <span class="tt-cascade-item-name">All Departments</span>
                  ${curDept === 'all' ? '<span class="tt-cascade-item-check"><re-icon icon="check"></re-icon></span>' : ''}
                </div>
                ${depts.map(d => `
                  <div class="tt-cascade-item ${String(curDept) === String(d._id) ? 'selected' : ''}" data-value="${esc(d._id)}" onclick="event.stopPropagation(); selectSubjectDept('${esc(d._id)}');" role="option">
                    <span class="tt-cascade-item-dot"></span>
                    <div class="tt-cascade-item-details">
                      <span class="tt-cascade-item-name">${esc(d.name || d.code)}</span>
                      ${d.code && d.code !== d.name ? `<span class="tt-cascade-item-sub">${esc(d.code)}</span>` : ''}
                    </div>
                    ${String(curDept) === String(d._id) ? '<span class="tt-cascade-item-check"><re-icon icon="check"></re-icon></span>' : ''}
                  </div>
                `).join('')}
              </div>
            </div>
          </div>

          <!-- 2. REGULATION CASCADE SELECTOR -->
          <div class="tt-cascade-dropdown" id="tt-subj-reg-dropdown">
            <div class="tt-cascade-trigger ${curReg !== 'all' ? 'has-filter' : ''}" id="tt-subj-reg-trigger" onclick="event.stopPropagation(); toggleSubjRegDropdown(this);" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false" title="Filter by Academic Regulation">
              <span class="tt-cascade-trigger-icon"><re-icon icon="scroll"></re-icon></span>
              <span class="tt-cascade-trigger-text" id="tt-selected-subj-reg-label">${esc(regLabel)}</span>
              <span class="tt-cascade-trigger-arrow">▾</span>
            </div>
            <div class="tt-cascade-menu" id="tt-subj-reg-menu" role="listbox" style="display:none;">
              <div class="tt-cascade-menu-header">
                <span>Regulation</span>
                ${curReg !== 'all' ? '<button type="button" class="tt-cascade-reset" onclick="event.stopPropagation(); selectSubjectReg(\'all\');" data-action="reset-subj-reg">Reset</button>' : ''}
              </div>
              <div class="tt-cascade-list">
                <div class="tt-cascade-item ${curReg === 'all' ? 'selected' : ''}" data-value="all" onclick="event.stopPropagation(); selectSubjectReg('all');" role="option">
                  <span class="tt-cascade-item-dot"></span>
                  <span class="tt-cascade-item-name">All Regulations</span>
                  ${curReg === 'all' ? '<span class="tt-cascade-item-check"><re-icon icon="check"></re-icon></span>' : ''}
                </div>
                ${regs.map(r => {
                  const rCode = r.code || r;
                  const rName = r.name ? `${r.code} - ${r.name}` : rCode;
                  return `
                    <div class="tt-cascade-item ${curReg === rCode ? 'selected' : ''}" data-value="${esc(rCode)}" onclick="event.stopPropagation(); selectSubjectReg('${esc(rCode)}');" role="option">
                      <span class="tt-cascade-item-dot"></span>
                      <span class="tt-cascade-item-name">${esc(rName)}</span>
                      ${curReg === rCode ? '<span class="tt-cascade-item-check"><re-icon icon="check"></re-icon></span>' : ''}
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          </div>

          <!-- 3. SUBJECT SEARCHABLE DROPDOWN (Class Matrix Style) -->
          <div class="tt-custom-dropdown" id="tt-subj-dropdown">
            <input type="hidden" id="subject-filter-val" value="${esc(curSubj)}">
            
            <div class="tt-dropdown-trigger ${!isAllSubj ? 'has-filter' : ''}" id="tt-subj-dropdown-trigger" onclick="event.stopPropagation(); toggleSubjectDropdown(this);" tabindex="0" role="combobox" aria-haspopup="listbox" aria-expanded="false" title="Click to search and select curriculum subject">
              <div class="tt-dropdown-trigger-left">
                <span class="tt-dropdown-trigger-icon"><re-icon icon="book-open"></re-icon></span>
                <span class="tt-dropdown-trigger-text" id="tt-selected-subj-label">${esc(subjDisplayLabel)}</span>
              </div>
              <div class="tt-dropdown-trigger-right">
                <span class="tt-dropdown-trigger-badge">${subjects.length} ${subjects.length === 1 ? 'Subject' : 'Subjects'}</span>
                <span class="tt-dropdown-trigger-arrow">▾</span>
              </div>
            </div>

            <div class="tt-dropdown-menu" id="tt-subj-dropdown-menu" role="listbox" style="display:none;">
              <div class="tt-dropdown-search-box">
                <span class="tt-dropdown-search-icon"><re-icon icon="search"></re-icon></span>
                <input type="text" class="tt-dropdown-search-input" id="tt-subj-search-input" oninput="filterSubjectDropdown(this.value, this)" placeholder="Search subject code, name, or short code…" autocomplete="off" spellcheck="false">
                <button type="button" class="tt-dropdown-search-clear" id="tt-subj-search-clear" onclick="event.stopPropagation(); const si = this.closest('.tt-custom-dropdown').querySelector('.tt-dropdown-search-input'); if(si){ si.value=''; filterSubjectDropdown('', si); si.focus(); }" style="display:none;" title="Clear search"><re-icon icon="x"></re-icon></button>
              </div>

              <div class="tt-dropdown-menu-header">
                <span class="tt-dropdown-menu-header-title" id="tt-subj-dropdown-count-text">Available Subjects (${subjects.length})</span>
                <span class="tt-dropdown-menu-header-hint">Click or press Enter</span>
              </div>

              <div class="tt-dropdown-list" id="tt-subj-options-list">
                <!-- 'ALL' FEATURE OPTION -->
                <div class="tt-dropdown-item ${isAllSubj ? 'selected' : ''}" data-value="all" onclick="event.stopPropagation(); selectSubject('all');" role="option" aria-selected="${isAllSubj ? 'true' : 'false'}">
                  <div class="tt-dropdown-item-left">
                    <span class="tt-dropdown-item-dot"></span>
                    <span class="tt-dropdown-item-text" style="font-weight:700;"><re-icon icon="book-open"></re-icon> All Department Subjects</span>
                  </div>
                  <div class="tt-dropdown-item-right">
                    <span class="tt-dropdown-item-badge">All</span>
                    ${isAllSubj ? '<span class="tt-dropdown-item-check"><re-icon icon="check"></re-icon></span>' : ''}
                  </div>
                </div>

                ${subjects.map(s => {
                  const isSelected = !isAllSubj && (curSubj === s.code || curSubj === String(s._id));
                  return `<div class="tt-dropdown-item ${isSelected ? 'selected' : ''}" data-value="${esc(s.code || s._id)}" onclick="event.stopPropagation(); selectSubject('${esc(s.code || s._id)}');" role="option" aria-selected="${isSelected ? 'true' : 'false'}">
                    <div class="tt-dropdown-item-left">
                      <span class="tt-dropdown-item-dot"></span>
                      <div class="tt-dropdown-item-details">
                        <span class="tt-dropdown-item-name">${esc(s.code || '')} ${esc(s.name)}</span>
                        <span class="tt-dropdown-item-sub">${esc(s.shortName || '')} · ${esc(s.regulation || '')} · ${esc(s.type || 'Theory')} · ${s.credits ?? 3} Cr</span>
                      </div>
                    </div>
                    <div class="tt-dropdown-item-right">
                      ${isSelected ? '<span class="tt-dropdown-item-badge">Active</span>' : ''}
                      <span class="tt-dropdown-item-check">${isSelected ? '<re-icon icon="check"></re-icon>' : ''}</span>
                    </div>
                  </div>`;
                }).join('')}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function toggleSubjDeptDropdown(triggerEl) {
  const card = triggerEl ? triggerEl.closest('.tt-class-selector-card') : document.getElementById('tt-subject-selector-card');
  const dd = card ? card.querySelector('#tt-subj-dept-dropdown') : document.getElementById('tt-subj-dept-dropdown');
  const isOpen = dd && dd.classList.contains('is-open');
  closeCascadeDropdowns();
  if (!isOpen && dd) {
    if (card) card.classList.add('dropdown-active');
    dd.classList.add('is-open');
    const menu = dd.querySelector('.tt-cascade-menu') || document.getElementById('tt-subj-dept-menu');
    if (menu) menu.style.display = 'block';
    const trigger = dd.querySelector('.tt-cascade-trigger') || document.getElementById('tt-subj-dept-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
  }
}

function toggleSubjRegDropdown(triggerEl) {
  const card = triggerEl ? triggerEl.closest('.tt-class-selector-card') : document.getElementById('tt-subject-selector-card');
  const dd = card ? card.querySelector('#tt-subj-reg-dropdown') : document.getElementById('tt-subj-reg-dropdown');
  const isOpen = dd && dd.classList.contains('is-open');
  closeCascadeDropdowns();
  if (!isOpen && dd) {
    if (card) card.classList.add('dropdown-active');
    dd.classList.add('is-open');
    const menu = dd.querySelector('.tt-cascade-menu') || document.getElementById('tt-subj-reg-menu');
    if (menu) menu.style.display = 'block';
    const trigger = dd.querySelector('.tt-cascade-trigger') || document.getElementById('tt-subj-reg-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
  }
}

function toggleSubjectDropdown(triggerEl) {
  const card = triggerEl ? triggerEl.closest('.tt-class-selector-card') : document.getElementById('tt-subject-selector-card');
  const dd = card ? card.querySelector('#tt-subj-dropdown') : document.getElementById('tt-subj-dropdown');
  const isOpen = dd && dd.classList.contains('is-open');
  closeCascadeDropdowns();
  if (!isOpen && dd) {
    if (card) card.classList.add('dropdown-active');
    dd.classList.add('is-open');
    const menu = dd.querySelector('.tt-dropdown-menu') || document.getElementById('tt-subj-dropdown-menu');
    if (menu) menu.style.display = 'block';
    const trigger = dd.querySelector('.tt-dropdown-trigger') || document.getElementById('tt-subj-dropdown-trigger');
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
    const sInput = dd.querySelector('.tt-dropdown-search-input') || document.getElementById('tt-subj-search-input');
    if (sInput) {
      sInput.value = '';
      sInput.focus();
    }
  }
}

async function selectSubjectDept(deptId) {
  state.subjectDeptFilter = deptId || 'all';
  state.subjectFilter = 'all';
  closeCascadeDropdowns();
  await loadSubjectsData();
  const fullPage = document.getElementById('tt-full-page-container');
  if (fullPage && state.view === 'subjects') {
    fullPage.innerHTML = subjectsView();
    bindSubjectsView();
  }
}

async function selectSubjectReg(regVal) {
  state.subjectRegFilter = regVal || 'all';
  state.subjectFilter = 'all';
  closeCascadeDropdowns();
  await loadSubjectsData();
  const fullPage = document.getElementById('tt-full-page-container');
  if (fullPage && state.view === 'subjects') {
    fullPage.innerHTML = subjectsView();
    bindSubjectsView();
  }
}

function selectSubject(subjVal) {
  state.subjectFilter = (!subjVal || subjVal === 'all') ? 'all' : subjVal;
  closeCascadeDropdowns();
  const fullPage = document.getElementById('tt-full-page-container');
  if (fullPage && state.view === 'subjects') {
    fullPage.innerHTML = subjectsView();
    bindSubjectsView();
  }
}

function filterSubjectDropdown(query, inputEl) {
  const dd = inputEl ? inputEl.closest('#tt-subj-dropdown') : document.getElementById('tt-subj-dropdown');
  if (!dd) return;
  const q = (query || '').toLowerCase().trim();
  const clearBtn = dd.querySelector('.tt-dropdown-search-clear');
  if (clearBtn) clearBtn.style.display = q ? 'block' : 'none';
  const items = dd.querySelectorAll('.tt-dropdown-item');
  let matchCount = 0;
  items.forEach(item => {
    const isAllItem = item.dataset.value === 'all' || !item.dataset.value;
    if (isAllItem) {
      item.style.display = q ? 'none' : '';
      return;
    }
    const text = item.textContent.toLowerCase();
    const isMatch = !q || text.includes(q);
    item.style.display = isMatch ? '' : 'none';
    if (isMatch) matchCount++;
  });
  const countText = dd.querySelector('#tt-subj-dropdown-count-text');
  if (countText) {
    const totalSubjectItems = Math.max(0, items.length - 1);
    countText.textContent = q ? `Found Subjects (${matchCount})` : `Available Subjects (${totalSubjectItems})`;
  }
}

function subjectsView() {
  const depts = _masterData.departments || [];
  const regs = _masterData.regulations || [];
  const subjects = state.subjectsList || [];
  const q = (state.subjectSearch || '').toLowerCase().trim();
  const isSubjFiltered = Boolean(state.subjectFilter && state.subjectFilter !== 'all');
  const subjFilter = isSubjFiltered ? state.subjectFilter.toLowerCase().trim() : '';

  const filtered = subjects.filter(s => {
    if (isSubjFiltered) {
      const matchSubj = (s.code && s.code.toLowerCase() === subjFilter) || String(s._id).toLowerCase() === subjFilter;
      if (!matchSubj) return false;
    }
    if (q) {
      const match = (s.code && s.code.toLowerCase().includes(q)) ||
                    (s.name && s.name.toLowerCase().includes(q)) ||
                    (s.shortName && s.shortName.toLowerCase().includes(q));
      if (!match) return false;
    }
    return true;
  });

  const blendEnabled = typeof isBlendFeatureEnabled === 'function' ? isBlendFeatureEnabled() : true;
  const displaySubjects = [];
  filtered.forEach(s => {
    displaySubjects.push(s);
    if (blendEnabled && s.isBlend && s.type !== 'Lab') {
      const sCode = (s.courseCode || s.code || '').toUpperCase();
      const labId = s.labComponentId ? String(s.labComponentId._id || s.labComponentId) : '';
      const hasLabDoc = subjects.some(o => String(o._id) !== String(s._id) && o.type === 'Lab' && ((labId && String(o._id) === labId) || (sCode && (o.courseCode || o.code || '').toUpperCase() === sCode)));
      if (!hasLabDoc) {
        const baseShort = (s.shortName || s.shortForm || 'SUB').trim();
        const labShort = baseShort.endsWith('-L') ? baseShort : `${baseShort}-L`;
        const labSlots = Number(s.blendLabSlots) || 3;
        displaySubjects.push({
          ...s,
          _id: `${s._id}__blend_lab`,
          _parentBlendId: s._id,
          _isVirtualBlendLab: true,
          name: s.name && s.name.toLowerCase().includes('lab') ? s.name : `${s.name || 'Subject'} Lab`,
          shortName: labShort,
          shortForm: labShort,
          type: 'Lab',
          credits: 1,
          blockLength: 3,
          slotsMin: labSlots,
          slotsTarget: labSlots,
          slotsMax: labSlots
        });
      }
    }
  });

  const curDeptObj = depts.find(d => String(d._id) === String(state.subjectDeptFilter));
  const deptSummary = state.subjectDeptFilter === 'all' ? 'All Departments' : (curDeptObj?.name || curDeptObj?.code || 'Department');
  const regSummary = state.subjectRegFilter === 'all' ? 'All Regulations' : state.subjectRegFilter;
  const curSubjObj = isSubjFiltered ? subjects.find(s => (s.code && s.code.toLowerCase() === subjFilter) || String(s._id).toLowerCase() === subjFilter) : null;
  const subjBadgeLabel = curSubjObj ? `${curSubjObj.code ? curSubjObj.code + ' ' : ''}${curSubjObj.shortName || curSubjObj.name}`.trim() : state.subjectFilter;
  const viewMode = state.subjectViewMode === 'list' ? 'list' : 'grid';

  const renderGridCards = () => {
    const groups = new Map();
    displaySubjects.forEach(s => {
      const regKey = s.regulation ? `Regulation ${s.regulation}` : 'Unassigned Regulation';
      if (!groups.has(regKey)) groups.set(regKey, []);
      groups.get(regKey).push(s);
    });

    return `<div class="cs-pn">${Array.from(groups.entries()).map(([regTitle, items]) => `
      <section class="cs-grp">
        <h4 class="cs-gl">${esc(regTitle.toUpperCase())} &middot; ${items.length} SUBJECT${items.length === 1 ? '' : 'S'}</h4>
        <div class="cs-gd">
          ${items.map(s => {
            const dept = depts.find(d => String(d._id) === String(s.deptId?._id || s.deptId));
            const deptBadge = dept?.code || dept?.name || (typeof s.deptId === 'object' ? (s.deptId?.code || s.deptId?.name) : '') || 'DEPT';
            const typeVal = s.type || 'Theory';
            const isLab = typeVal === 'Lab';
            const editId = s._isVirtualBlendLab ? s._parentSubjId : s._id;
            const cr = s.credits ?? 3;
            const slotsTgt = s.slotsTarget || 5;
            const cat = (s.category || 'easy');
            const catLabel = cat.charAt(0).toUpperCase() + cat.slice(1);
            const iconSvg = isLab
              ? '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6"/><path d="M10 3v5l-5.5 9.5A2 2 0 0 0 6.2 21h11.6a2 2 0 0 0 1.7-3.5L14 8V3"/></svg>'
              : '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>';
            const shortTitle = s.shortName || s.shortForm || s.code || s.name || 'SUBJ';
            const chips = `<span class="${isLab ? 'cl' : 'ct'}">${esc(typeVal)}</span>` +
              (s.isBlend ? '<span class="cb">Blend</span>' : '') +
              `<span class="ct">${cr} Cr &middot; ${slotsTgt}/wk &middot; ${esc(catLabel)}</span>`;
            return `<article class="cs-sb${isLab ? ' lb' : ''} tt-edit-subj-btn" data-subj-id="${esc(editId)}" title="Click to edit ${esc(s.name)}">
              <div class="r1">
                <i class="tl">${iconSvg}</i>
                <div class="cs-sb-nm">
                  <div class="cd">${esc(s.code || s.courseCode || '—')}</div>
                  <h3>${esc(shortTitle)}</h3>
                </div>
                ${!s._isVirtualBlendLab ? `<button type="button" class="cs-del-btn tt-del-subj-btn" data-subj-id="${esc(s._id)}" title="Delete Subject" aria-label="Delete ${esc(s.name)}"><re-icon icon="trash-2" size="14"></re-icon></button>` : ''}
              </div>
              <p class="fn">${esc(s.name || 'Untitled Subject')}</p>
              <div class="cp">${chips}</div>
              <div class="as">${esc(deptBadge)} &middot; Edit Subject &rarr;</div>
            </article>`;
          }).join('')}
        </div>
      </section>`).join('')}
    </div>`;
  };

  return heading('Academic Curriculum', 'Department Subjects Management', 'Manage department-scoped subjects, curriculum regulations, short codes, and credits', button('+ Add Subject', 'btn-pri', 'tt-add-subj-btn')) +
    renderSubjectSelectorCard() +
    `<div class="panel tt-subj-catalog">
      <div class="panel-head">
        <div class="tt-subj-head-left">
          <h2>Department Subjects Catalog</h2>
          <span class="pill pri">${esc(deptSummary)}</span>
          <span class="pill">${esc(regSummary)}</span>
          ${isSubjFiltered ? `<span class="pill warn" style="cursor:pointer;" onclick="selectSubject('all')" title="Click to clear filter">Filtered: ${esc(subjBadgeLabel)} <re-icon icon="x"></re-icon></span>` : ''}
        </div>
        <div class="tt-subj-head-right">
          <input type="text" id="tt-subj-search" class="fc2" placeholder="Search code, short code, name…" value="${esc(state.subjectSearch || '')}">
          <div class="cs-vt${viewMode === 'list' ? ' is-list' : ''}" role="tablist" aria-label="Subject view mode">
            <span class="cs-vind" aria-hidden="true"></span>
            <button type="button" id="tt-subj-vt-grid" class="${viewMode === 'grid' ? 'act' : ''}" role="tab" aria-selected="${viewMode === 'grid'}" aria-label="Grid view" title="Grid view">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
            </button>
            <button type="button" id="tt-subj-vt-list" class="${viewMode === 'list' ? 'act' : ''}" role="tab" aria-selected="${viewMode === 'list'}" aria-label="List view" title="List view">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/></svg>
            </button>
          </div>
          <span class="pill pri">${displaySubjects.length} Subject${displaySubjects.length === 1 ? '' : 's'}</span>
        </div>
      </div>

      ${state.loadingSubjects
        ? '<div style="text-align:center;padding:36px;color:var(--tmu);font-size:13px;">Loading department subjects…</div>'
        : (!displaySubjects.length
          ? emptyState('No Subjects Found', 'No subjects configured under this department/regulation filter. Click "+ Add Subject" to create one.')
          : (viewMode === 'grid'
            ? renderGridCards()
            : `<div style="overflow-x:auto;">
              <table class="table">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Short Code</th>
                    <th>Subject Name</th>
                    <th>Department</th>
                    <th>Regulation</th>
                    <th>Type</th>
                    <th>Credits</th>
                    <th>Classes / Wk</th>
                    <th>Category</th>
                    <th style="text-align:right;">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${displaySubjects.map(s => {
                    const deptObj = depts.find(d => String(d._id) === String(s.deptId?._id || s.deptId));
                    const deptName = s.deptId?.name || s.deptId?.code || (deptObj ? deptObj.name || deptObj.code : '—');
                    const isLab = s.type === 'Lab' || (s.name && s.name.toLowerCase().includes('lab'));
                    const sCode = (s.courseCode || s.code || '').toUpperCase();
                    
                    // Counterpart mapping by same courseCode or populated ID (only when blend enabled)
                    let counterpartBadge = '';
                    if (blendEnabled && s.isBlend) {
                      if (s.type === 'Theory') {
                        const labCounterpart = s.labComponentId || subjects.find(o => String(o._id) !== String(s._id) && ((o.courseCode || o.code || '').toUpperCase() === sCode) && o.type === 'Lab');
                        if (labCounterpart) {
                          counterpartBadge = `<span class="pill" style="font-size:10px;background:#e0f2fe;color:#0369a1;margin-left:4px;" title="Mapped Lab: ${esc(labCounterpart.name || '')}">🔗 Lab: ${esc(labCounterpart.shortName || labCounterpart.shortForm || 'Lab')}</span>`;
                        } else {
                          counterpartBadge = `<span class="pill warn" style="font-size:10px;margin-left:4px;" title="No counterpart lab component found with code ${esc(sCode)}">⚠️ Lab unlinked</span>`;
                        }
                      } else if (s.type === 'Lab') {
                        const theoryCounterpart = s.theoryComponentId || subjects.find(o => String(o._id) !== String(s._parentBlendId || s._id) && ((o.courseCode || o.code || '').toUpperCase() === sCode) && o.type === 'Theory');
                        if (theoryCounterpart) {
                          counterpartBadge = `<span class="pill" style="font-size:10px;background:#eff6ff;color:#1d4ed8;margin-left:4px;" title="Mapped Theory: ${esc(theoryCounterpart.name || '')}">🔗 Theory: ${esc(theoryCounterpart.shortName || theoryCounterpart.shortForm || 'Theory')}</span>`;
                        }
                      }
                    }

                    const blendPill = (blendEnabled && s.isBlend)
                      ? `<span class="pill" style="font-size:10.5px;background:#f3e8ff;color:#7e22ce;font-weight:700;margin-left:6px;"><re-icon icon="git-merge" size="10"></re-icon> Blend (${s.blendTheorySlots || 0}T + ${s.blendLabSlots || 0}L)</span>`
                      : '';

                    const cat = s.category || 'easy';
                    const catCls = cat === 'hard' ? 'dan' : (cat === 'important' ? 'warn' : 'pri');
                    const catLabel = cat.charAt(0).toUpperCase() + cat.slice(1);

                    const blk = s.blockLength > 1 ? `<span class="pill" style="font-size:10px;background:#f1f5f9;color:#475569;margin-left:3px;">${s.blockLength}p blk</span>` : '';
                    const editTargetId = s._parentBlendId || s._id;

                    return `<tr>
                      <td><code>${esc(s.code || s.courseCode || '—')}</code></td>
                      <td><b>${esc(s.shortName || s.shortForm || '—')}</b></td>
                      <td>
                        <div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px;">
                          <b>${esc(s.name)}</b>
                          ${blendPill}
                          ${counterpartBadge}
                        </div>
                      </td>
                      <td style="font-size:12.5px;color:var(--tmu);">${esc(deptName)}</td>
                      <td><span class="pill" style="font-size:11px;font-weight:700;">${esc(s.regulation || '—')}</span></td>
                      <td><span class="pill ${isLab ? 'warn' : 'pri'}" style="font-size:11px;">${esc(s.type || (isLab ? 'Lab' : 'Theory'))}</span></td>
                      <td><b>${s.credits ?? 3}</b></td>
                      <td>
                        <div style="font-size:12px;">
                          <b>${s.slotsTarget ?? 5}</b> <span style="font-size:11px;color:var(--tmu);">(${s.slotsMin ?? 4}–${s.slotsMax ?? 7}/wk)</span>
                          ${blk}
                        </div>
                      </td>
                      <td><span class="pill ${catCls}" style="font-size:10.5px;">${esc(catLabel)}</span></td>
                      <td style="text-align:right;">
                        <div style="display:flex;align-items:center;justify-content:flex-end;gap:6px;">
                          <button type="button" class="btn-out tt-edit-subj-btn" data-subj-id="${esc(editTargetId)}" style="padding:4px 10px;font-size:11.5px;" title="Edit Subject"><re-icon icon="edit"></re-icon> Edit</button>
                          ${s._isVirtualBlendLab ? '' : `<button type="button" class="btn-out tt-del-subj-btn" data-subj-id="${esc(s._id)}" style="padding:4px 10px;font-size:11.5px;color:#dc2626;border-color:rgba(220,38,38,0.3);" title="Delete Subject"><re-icon icon="trash2"></re-icon> Delete</button>`}
                        </div>
                      </td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>
            </div>`))
        }
    </div>`;
}

function bindSubjectsView() {
  $('#tt-add-subj-btn')?.addEventListener('click', openTtAddSubjectModal);

  const setViewMode = (mode) => {
    if (state.subjectViewMode === mode) return;
    state.subjectViewMode = mode;
    const fullPage = document.getElementById('tt-full-page-container');
    if (fullPage && state.view === 'subjects') {
      fullPage.innerHTML = subjectsView();
      bindSubjectsView();
    }
  };
  $('#tt-subj-vt-grid')?.addEventListener('click', () => setViewMode('grid'));
  $('#tt-subj-vt-list')?.addEventListener('click', () => setViewMode('list'));

  $('#tt-subj-search')?.addEventListener('input', e => {
    state.subjectSearch = e.target.value;
    const fullPage = document.getElementById('tt-full-page-container');
    if (fullPage && state.view === 'subjects') {
      fullPage.innerHTML = subjectsView();
      bindSubjectsView();
      const sInput = document.getElementById('tt-subj-search');
      if (sInput) {
        sInput.focus();
        sInput.setSelectionRange(sInput.value.length, sInput.value.length);
      }
    }
  });

  document.querySelectorAll('.tt-edit-subj-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      if (e.target.closest('.tt-del-subj-btn')) return;
      const id = btn.dataset.subjId;
      if (id) openTtEditSubjectModal(id);
    });
  });

  document.querySelectorAll('.tt-del-subj-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.subjId;
      if (id) deleteTtSubject(id);
    });
  });
}

function validateTtSlotsOrder(changed) {
  const minEl = document.getElementById('tt-subj-slots-min');
  const tgtEl = document.getElementById('tt-subj-slots-target');
  const maxEl = document.getElementById('tt-subj-slots-max');
  if (!minEl || !tgtEl || !maxEl) return;

  let min = Math.max(1, Number(minEl.value) || 4);
  let tgt = Math.max(1, Number(tgtEl.value) || 5);
  let max = Math.max(1, Number(maxEl.value) || 7);

  if (changed === 'target') {
    if (min > tgt) min = tgt;
    if (max < tgt) max = tgt;
  } else if (changed === 'min') {
    if (min > tgt) tgt = min;
    if (max < tgt) max = tgt;
  } else if (changed === 'max') {
    if (max < tgt) tgt = max;
    if (min > tgt) min = tgt;
  }

  minEl.value = min;
  tgtEl.value = tgt;
  maxEl.value = max;
  updateTtSubjPreview();
}

function stepTtSubjVal(inputId, delta, minVal, maxVal, slotsOrderKey) {
  const el = document.getElementById(inputId);
  if (!el) return;
  const cur = Number(el.value);
  const next = Math.min(maxVal, Math.max(minVal, (Number.isFinite(cur) ? cur : minVal) + delta));
  el.value = String(next);
  if (slotsOrderKey) {
    validateTtSlotsOrder(slotsOrderKey);
  } else if (inputId === 'tt-subj-blend-theory' || inputId === 'tt-subj-blend-lab') {
    onTtBlendSlotsChange();
  } else {
    updateTtSubjPreview();
  }
}

function toggleTtBlendSwitch(forceState) {
  const chk = document.getElementById('tt-subj-blend-toggle');
  if (!chk) return;
  chk.checked = typeof forceState === 'boolean' ? forceState : !chk.checked;
  toggleBlendFields(chk.checked);
}

function updateTtSubjPreview() {
  const name = (document.getElementById('tt-subj-name')?.value || '').trim();
  const code = (document.getElementById('tt-subj-code')?.value || '').trim().toUpperCase();
  const shortCode = (document.getElementById('tt-subj-shortcode')?.value || '').trim().toUpperCase();
  const type = document.getElementById('tt-subj-type')?.value || 'Theory';
  const credits = document.getElementById('tt-subj-credits')?.value || '3';
  const reg = document.getElementById('tt-subj-reg')?.value || '—';
  const deptEl = document.getElementById('tt-subj-dept');
  const deptName = deptEl && deptEl.selectedIndex >= 0 ? deptEl.options[deptEl.selectedIndex].text : '—';
  const isBlend = document.getElementById('tt-subj-blend-toggle')?.checked === true;
  const tgt = type === 'Lab' ? '3' : (document.getElementById('tt-subj-slots-target')?.value || '5');

  const av = document.getElementById('tt-subj-preview-avatar');
  if (av) av.textContent = (shortCode || name || 'SJ').slice(0, 3).toUpperCase();
  const pName = document.getElementById('tt-subj-preview-name');
  if (pName) pName.textContent = name || 'New subject';
  const pCode = document.getElementById('tt-subj-preview-code');
  if (pCode) pCode.textContent = code ? (shortCode ? `${code} · ${shortCode}` : code) : 'Code pending';
  const pChip = document.getElementById('tt-subj-preview-chip');
  if (pChip) pChip.textContent = `${isBlend ? 'Blend' : type} · ${credits} cr`;
  const pDept = document.getElementById('tt-subj-preview-dept');
  if (pDept) pDept.textContent = deptName || '—';
  const pReg = document.getElementById('tt-subj-preview-reg');
  if (pReg) pReg.textContent = reg || '—';
  const pType = document.getElementById('tt-subj-preview-type');
  if (pType) pType.textContent = isBlend ? 'Blend (Theory + Lab)' : type;
  const pLoad = document.getElementById('tt-subj-preview-load');
  if (pLoad) pLoad.textContent = `${tgt} cls/wk`;
  const pShared = document.getElementById('tt-subj-preview-shared');
  if (pShared) pShared.textContent = isBlend ? (code || 'Shared') : '—';

  const sw = document.getElementById('tt-subj-blend-sw');
  if (sw) sw.classList.toggle('on', isBlend);

  const lead = document.getElementById('tt-subj-req-lead');
  const desc = document.getElementById('tt-subj-req-desc');
  if (lead && desc) {
    const missing = [];
    if (!deptEl?.value) missing.push('Department');
    if (!name) missing.push('Subject name');
    if (!code) missing.push('Course code');
    if (!shortCode) missing.push('Short code');
    if (missing.length === 0) {
      lead.textContent = 'Ready';
      desc.textContent = `All required fields filled (${code})`;
    } else {
      lead.textContent = `${missing.length} required`;
      desc.textContent = `Missing: ${missing.join(', ')}`;
    }
  }
}

function onTtSubjTypeChange() {
  const type = document.getElementById('tt-subj-type')?.value || 'Theory';
  const blkEl = document.getElementById('tt-subj-block-length');
  const crEl = document.getElementById('tt-subj-credits');
  const minEl = document.getElementById('tt-subj-slots-min');
  const tgtEl = document.getElementById('tt-subj-slots-target');
  const maxEl = document.getElementById('tt-subj-slots-max');
  const wlRow = document.getElementById('tt-subj-weekly-load-row');
  const blendRow = document.getElementById('tt-subj-blend-toggle-row');
  const blendChk = document.getElementById('tt-subj-blend-toggle');

  if (type === 'Lab') {
    if (wlRow) wlRow.style.display = 'none';
    if (blkEl) blkEl.value = '3';
    if (crEl && (Number(crEl.value) > 2)) crEl.value = '1';
    if (minEl) minEl.value = '3';
    if (tgtEl) tgtEl.value = '3';
    if (maxEl) maxEl.value = '3';
    if (blendRow) blendRow.style.display = 'none';
    if (blendChk) blendChk.checked = false;
    toggleBlendFields(false);
  } else {
    if (wlRow) wlRow.style.display = 'grid';
    if (blkEl && (Number(blkEl.value) > 1)) blkEl.value = '1';
    if (crEl && (Number(crEl.value) < 3)) crEl.value = '3';
    if (minEl && tgtEl && maxEl && minEl.value === '3' && tgtEl.value === '3' && maxEl.value === '3') {
      minEl.value = '4';
      tgtEl.value = '5';
      maxEl.value = '7';
    }
    if (blendRow) blendRow.style.display = isBlendFeatureEnabled() ? '' : 'none';
  }

  renderTtBlendMappingWrap();
  updateTtSubjPreview();
}

function onTtSubjCodeChange() {
  const cCode = (document.getElementById('tt-subj-code')?.value || '').trim().toUpperCase();
  const badge = document.getElementById('tt-subj-blend-code-badge');
  if (badge) badge.textContent = cCode || 'Shared Code';
  renderTtBlendMappingWrap();
  updateTtSubjPreview();
}

function onTtSubjShortCodeChange() {
  renderTtBlendMappingWrap();
  updateTtSubjPreview();
}

function onTtSubjNameChange() {
  renderTtBlendMappingWrap();
  updateTtSubjPreview();
}

function onTtBlendSlotsChange() {
  const t = Math.max(0, Number(document.getElementById('tt-subj-blend-theory')?.value) || 0);
  const l = Math.max(0, Number(document.getElementById('tt-subj-blend-lab')?.value) || 0);
  const total = t + l;
  const totEl = document.getElementById('tt-subj-blend-tot');
  if (totEl) totEl.textContent = String(total);
  const barEl = document.getElementById('tt-subj-blend-bar');
  if (barEl) {
    const cap = Math.max(total, 1);
    let bars = '';
    for (let i = 0; i < Math.min(t, 16); i++) bars += '<i class="t"></i>';
    for (let i = 0; i < Math.min(l, 16); i++) bars += '<i class="l"></i>';
    if (!bars && cap > 0) bars = '<i></i>';
    barEl.innerHTML = bars;
  }
  const hintEl = document.getElementById('tt-subj-blend-calc-hint');
  if (hintEl) {
    hintEl.innerHTML = `Total: <strong>${total}</strong> classes/week (${t} Theory + ${l} Lab)`;
  }

  const isBlend = document.getElementById('tt-subj-blend-toggle')?.checked === true;
  if (isBlend && total > 0) {
    const tgtEl = document.getElementById('tt-subj-slots-target');
    const minEl = document.getElementById('tt-subj-slots-min');
    const maxEl = document.getElementById('tt-subj-slots-max');
    if (tgtEl) tgtEl.value = total;
    if (minEl && Number(minEl.value) > total) minEl.value = total;
    if (maxEl && Number(maxEl.value) < total) maxEl.value = Math.max(total, total + 2);
  }
  updateTtSubjPreview();
}

function toggleBlendFields(isChecked) {
  const bf = document.getElementById('tt-subj-blend-fields');
  if (bf) bf.style.display = isChecked ? 'flex' : 'none';
  const sw = document.getElementById('tt-subj-blend-sw');
  if (sw) sw.classList.toggle('on', Boolean(isChecked));
  if (isChecked) {
    onTtBlendSlotsChange();
    renderTtBlendMappingWrap();
  } else {
    updateTtSubjPreview();
  }
}

function renderTtBlendMappingWrap(currentSub) {
  const wrap = document.getElementById('tt-subj-blend-mapping-wrap');
  if (!wrap) return;

  const curId = currentSub?._id || document.getElementById('tt-subj-id')?.value || '';
  const cCode = (document.getElementById('tt-subj-code')?.value || (currentSub ? (currentSub.courseCode || currentSub.code) : '') || '').trim().toUpperCase();
  const sForm = (document.getElementById('tt-subj-shortcode')?.value || (currentSub ? (currentSub.shortForm || currentSub.shortName) : '') || '').trim().toUpperCase();
  const name = (document.getElementById('tt-subj-name')?.value || (currentSub ? currentSub.name : '') || '').trim();
  const type = document.getElementById('tt-subj-type')?.value || 'Theory';

  const badge = document.getElementById('tt-subj-blend-code-badge');
  if (badge) badge.textContent = cCode || 'Shared Code';

  const allSubjects = state.subjectsList && state.subjectsList.length ? state.subjectsList : (_masterData.subjects || []);

  if (type === 'Theory') {
    // Find counterpart Lab component
    let mappedLab = null;
    if (currentSub && currentSub.labComponentId) {
      mappedLab = typeof currentSub.labComponentId === 'object'
        ? currentSub.labComponentId
        : allSubjects.find(s => String(s._id) === String(currentSub.labComponentId));
    }
    if (!mappedLab && cCode) {
      mappedLab = allSubjects.find(s => String(s._id) !== String(curId) &&
        ((s.courseCode && s.courseCode.toUpperCase() === cCode) || (s.code && s.code.toUpperCase() === cCode)) &&
        s.type === 'Lab');
    }

    if (mappedLab) {
      wrap.innerHTML = `
        <div style="background:#fff;border:1.5px solid #a855f7;border-radius:8px;padding:9px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <div>
            <div style="font-size:11px;font-weight:700;color:#7e22ce;display:flex;align-items:center;gap:5px;">
              <re-icon icon="link" size="13"></re-icon> Mapped Lab Component (Same Course Code: ${esc(cCode)})
            </div>
            <div style="font-size:12.5px;font-weight:600;color:var(--td);margin-top:2px;">
              ${esc(mappedLab.code || mappedLab.courseCode || cCode)} ${esc(mappedLab.shortName || mappedLab.shortForm || 'LAB')} — ${esc(mappedLab.name)}
            </div>
            <div style="font-size:11px;color:var(--tmu);margin-top:1px;">
              Lab Component · ${mappedLab.credits ?? 1} Cr · ${mappedLab.slotsTarget || mappedLab.blendLabSlots || 2} classes/wk · ${mappedLab.blockLength || 2} periods block
            </div>
          </div>
          <span class="pill pri" style="background:#f3e8ff;color:#7e22ce;font-size:11px;font-weight:700;">Linked</span>
        </div>
        <input type="hidden" id="tt-subj-mapped-lab-id" value="${esc(mappedLab._id)}">
      `;
    } else {
      const defaultLabShort = sForm ? (sForm.endsWith('-L') ? sForm : `${sForm}-L`) : (cCode ? `${cCode}-L` : 'LAB');
      const defaultLabName = name ? (name.toLowerCase().includes('lab') ? name : `${name} Lab`) : 'Course Lab';
      wrap.innerHTML = `
        <div style="background:#fff;border:1.5px dashed #c084fc;border-radius:8px;padding:10px 12px;">
          <label style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700;color:#7e22ce;cursor:pointer;">
            <input type="checkbox" id="tt-subj-auto-create-lab" checked onchange="document.getElementById('tt-subj-auto-lab-inputs').style.display = this.checked ? 'grid' : 'none'">
            <span>Auto-create counterpart Lab component with same Course Code (<code>${esc(cCode || 'PENDING')}</code>)</span>
          </label>
          <div id="tt-subj-auto-lab-inputs" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px;">
            <div>
              <label class="fl" style="font-size:11px;">Lab Short Code</label>
              <input type="text" class="fc2" id="tt-subj-lab-shortcode" value="${esc(defaultLabShort)}" style="font-size:12px;padding:5px 8px;">
            </div>
            <div>
              <label class="fl" style="font-size:11px;">Lab Subject Name</label>
              <input type="text" class="fc2" id="tt-subj-lab-name" value="${esc(defaultLabName)}" style="font-size:12px;padding:5px 8px;">
            </div>
          </div>
        </div>
        <input type="hidden" id="tt-subj-mapped-lab-id" value="">
      `;
    }
  } else if (type === 'Lab') {
    let mappedTheory = null;
    if (currentSub && currentSub.theoryComponentId) {
      mappedTheory = typeof currentSub.theoryComponentId === 'object'
        ? currentSub.theoryComponentId
        : allSubjects.find(s => String(s._id) === String(currentSub.theoryComponentId));
    }
    if (!mappedTheory && cCode) {
      mappedTheory = allSubjects.find(s => String(s._id) !== String(curId) &&
        ((s.courseCode && s.courseCode.toUpperCase() === cCode) || (s.code && s.code.toUpperCase() === cCode)) &&
        s.type === 'Theory');
    }

    if (mappedTheory) {
      wrap.innerHTML = `
        <div style="background:#fff;border:1.5px solid #3b82f6;border-radius:8px;padding:9px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <div>
            <div style="font-size:11px;font-weight:700;color:#1d4ed8;display:flex;align-items:center;gap:5px;">
              <re-icon icon="link" size="13"></re-icon> Mapped Theory Component (Same Course Code: ${esc(cCode)})
            </div>
            <div style="font-size:12.5px;font-weight:600;color:var(--td);margin-top:2px;">
              ${esc(mappedTheory.code || mappedTheory.courseCode || cCode)} ${esc(mappedTheory.shortName || mappedTheory.shortForm || 'THEORY')} — ${esc(mappedTheory.name)}
            </div>
            <div style="font-size:11px;color:var(--tmu);margin-top:1px;">
              Theory Component · ${mappedTheory.credits ?? 3} Cr · ${mappedTheory.slotsTarget || mappedTheory.blendTheorySlots || 4} classes/wk
            </div>
          </div>
          <span class="pill pri" style="font-size:11px;font-weight:700;">Linked</span>
        </div>
        <input type="hidden" id="tt-subj-mapped-theory-id" value="${esc(mappedTheory._id)}">
      `;
    } else {
      wrap.innerHTML = `
        <div style="background:#fff;border:1px solid var(--br);border-radius:8px;padding:8px 12px;font-size:12px;color:var(--tmu);">
          Course Code <code>${esc(cCode || '—')}</code> has no matching Theory component yet.
        </div>
        <input type="hidden" id="tt-subj-mapped-theory-id" value="">
      `;
    }
  } else {
    wrap.innerHTML = '';
  }

  // STF-1 & PER-11: Independent theory and lab faculty pickers for blended courses
  const isBlendActive = isBlendFeatureEnabled() && (document.getElementById('tt-subj-blend-toggle')?.checked === true || Boolean(currentSub?.isBlend));
  if (isBlendActive) {
    const teachers = _masterData.teachers || state.teachersList || [];
    const selectedTheoryTeacherId = String(currentSub?.theoryTeacherId?._id || currentSub?.theoryTeacherId || '');
    const selectedLabTeacherId = String(currentSub?.labTeacherId?._id || currentSub?.labTeacherId || '');

    const teacherOptions = (selectedId) => [
      '<option value="">Select Faculty...</option>',
      ...teachers.map(t => {
        const id = String(t._id || '');
        const tName = t.fullName || t.name || t.username;
        const dept = t.department || t.deptName || '';
        return `<option value="${esc(id)}" ${id === selectedId ? 'selected' : ''}>${esc(tName)}${dept ? ` (${esc(dept)})` : ''}</option>`;
      })
    ].join('');

    const facultyPickersHtml = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px;padding:10px 12px;background:var(--bg,#f8fafc);border:1px solid var(--br,#e2e8f0);border-radius:8px;">
        <div>
          <label class="fl" style="font-size:11px;font-weight:700;color:var(--td);">Theory Faculty (STF-1)</label>
          <select class="fc2" id="tt-subj-theory-faculty" style="font-size:12px;padding:5px 8px;width:100%;">
            ${teacherOptions(selectedTheoryTeacherId)}
          </select>
        </div>
        <div>
          <label class="fl" style="font-size:11px;font-weight:700;color:var(--td);">Lab Faculty (STF-1)</label>
          <select class="fc2" id="tt-subj-lab-faculty" style="font-size:12px;padding:5px 8px;width:100%;">
            ${teacherOptions(selectedLabTeacherId)}
          </select>
        </div>
      </div>
    `;
    wrap.innerHTML += facultyPickersHtml;
  }
}

function openTtAddSubjectModal() {
  const modal = document.getElementById('tt-subject-modal');
  if (!modal) return;
  const titleEl = document.getElementById('tt-subj-modal-title');
  if (titleEl) titleEl.textContent = 'Add subject';
  const subEl = document.getElementById('tt-subj-modal-sub');
  if (subEl) subEl.textContent = 'Create a department subject with credits, classification & blend schedule';
  const saveBtn = document.getElementById('tt-subj-save-btn');
  if (saveBtn) saveBtn.textContent = '+ Add Subject';
  document.getElementById('tt-subj-id').value = '';
  document.getElementById('tt-subj-name').value = '';
  document.getElementById('tt-subj-code').value = '';
  document.getElementById('tt-subj-shortcode').value = '';
  document.getElementById('tt-subj-type').value = 'Theory';
  document.getElementById('tt-subj-credits').value = '3';
  document.getElementById('tt-subj-category').value = 'easy';
  document.getElementById('tt-subj-block-length').value = '1';
  document.getElementById('tt-subj-slots-min').value = '4';
  document.getElementById('tt-subj-slots-target').value = '5';
  document.getElementById('tt-subj-slots-max').value = '7';

  const blendEnabled = isBlendFeatureEnabled();
  const wlRow = document.getElementById('tt-subj-weekly-load-row');
  if (wlRow) wlRow.style.display = 'grid';
  const blendRow = document.getElementById('tt-subj-blend-toggle-row');
  if (blendRow) blendRow.style.display = blendEnabled ? '' : 'none';
  const blendChk = document.getElementById('tt-subj-blend-toggle');
  if (blendChk) blendChk.checked = false;
  document.getElementById('tt-subj-blend-theory').value = '4';
  document.getElementById('tt-subj-blend-lab').value = '3';
  toggleBlendFields(false);

  // Populate depts
  const deptSelect = document.getElementById('tt-subj-dept');
  if (deptSelect) {
    let userObj = {};
    try { userObj = JSON.parse(sessionStorage.getItem('eams_user') || sessionStorage.getItem('user') || '{}') || {}; } catch (_) {}
    const userDeptName = (userObj.TTdeptName || userObj.department || '').trim().toLowerCase();
    const curDept = state.subjectDeptFilter;
    const matchDept = (_masterData.departments || []).find(d =>
      (curDept && curDept !== 'all' && String(d._id) === String(curDept)) ||
      (userDeptName && ((d.name && d.name.toLowerCase() === userDeptName) || (d.code && d.code.toLowerCase() === userDeptName)))
    );
    const selectedDeptId = matchDept ? String(matchDept._id) : (curDept !== 'all' ? curDept : '');
    deptSelect.innerHTML = (_masterData.departments || []).map(d =>
      `<option value="${esc(d._id)}" ${String(d._id) === selectedDeptId ? 'selected' : ''}>${esc(d.name || d.code)}</option>`
    ).join('');
  }

  // Populate regulations
  const regSelect = document.getElementById('tt-subj-reg');
  if (regSelect) {
    const regs = _masterData.regulations || [];
    regSelect.innerHTML = regs.map(r =>
      `<option value="${esc(r.code || r)}" ${state.subjectRegFilter === (r.code || r) ? 'selected' : ''}>${esc(r.name ? `${r.code} - ${r.name}` : r.code || r)}</option>`
    ).join('') || '<option value="">No regulations defined</option>';
  }

  renderTtBlendMappingWrap();
  updateTtSubjPreview();
  modal.style.display = 'flex';
  modal.classList.add('open');
}

function openTtEditSubjectModal(id) {
  const modal = document.getElementById('tt-subject-modal');
  if (!modal) return;
  const sub = (state.subjectsList || []).find(s => String(s._id) === String(id)) ||
              (_masterData.subjects || []).find(s => String(s._id) === String(id));
  if (!sub) return notify('Subject not found', 'warn');

  const titleEl = document.getElementById('tt-subj-modal-title');
  if (titleEl) titleEl.textContent = 'Edit subject';
  const subEl = document.getElementById('tt-subj-modal-sub');
  if (subEl) subEl.textContent = 'Update course code, credits, weekly load & blend configuration';
  const saveBtn = document.getElementById('tt-subj-save-btn');
  if (saveBtn) saveBtn.textContent = 'Save Changes';
  document.getElementById('tt-subj-id').value = sub._id;
  document.getElementById('tt-subj-name').value = sub.name || '';
  document.getElementById('tt-subj-code').value = sub.courseCode || sub.code || '';
  document.getElementById('tt-subj-shortcode').value = sub.shortForm || sub.shortName || '';
  document.getElementById('tt-subj-type').value = sub.type || 'Theory';
  document.getElementById('tt-subj-credits').value = sub.credits ?? 3;
  document.getElementById('tt-subj-category').value = sub.category || 'easy';
  document.getElementById('tt-subj-block-length').value = sub.blockLength ?? 1;
  document.getElementById('tt-subj-slots-min').value = sub.slotsMin ?? 4;
  document.getElementById('tt-subj-slots-target').value = sub.slotsTarget ?? 5;
  document.getElementById('tt-subj-slots-max').value = sub.slotsMax ?? 7;

  const blendEnabled = isBlendFeatureEnabled();
  const subIsLab = (sub.type || 'Theory') === 'Lab';
  const wlRow = document.getElementById('tt-subj-weekly-load-row');
  if (wlRow) wlRow.style.display = subIsLab ? 'none' : 'grid';
  const blendRow = document.getElementById('tt-subj-blend-toggle-row');
  if (blendRow) blendRow.style.display = (blendEnabled && !subIsLab) ? '' : 'none';
  const isBlend = blendEnabled && !subIsLab && Boolean(sub.isBlend);
  const blendChk = document.getElementById('tt-subj-blend-toggle');
  if (blendChk) blendChk.checked = isBlend;
  document.getElementById('tt-subj-blend-theory').value = sub.blendTheorySlots ?? 4;
  document.getElementById('tt-subj-blend-lab').value = sub.blendLabSlots ?? 3;
  toggleBlendFields(isBlend);

  const deptSelect = document.getElementById('tt-subj-dept');
  if (deptSelect) {
    const activeDeptId = String(sub.deptId?._id || sub.deptId || '');
    deptSelect.innerHTML = (_masterData.departments || []).map(d =>
      `<option value="${esc(d._id)}" ${String(d._id) === activeDeptId ? 'selected' : ''}>${esc(d.name || d.code)}</option>`
    ).join('');
  }

  const regSelect = document.getElementById('tt-subj-reg');
  if (regSelect) {
    const regs = _masterData.regulations || [];
    const activeReg = String(sub.regulation || '');
    regSelect.innerHTML = regs.map(r =>
      `<option value="${esc(r.code || r)}" ${String(r.code || r) === activeReg ? 'selected' : ''}>${esc(r.name ? `${r.code} - ${r.name}` : r.code || r)}</option>`
    ).join('') || '<option value="">No regulations defined</option>';
  }

  renderTtBlendMappingWrap(sub);
  updateTtSubjPreview();
  modal.style.display = 'flex';
  modal.classList.add('open');
}

function closeTtSubjectModal() {
  const modal = document.getElementById('tt-subject-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
}

async function saveTtSubject() {
  const id = document.getElementById('tt-subj-id')?.value;
  const name = document.getElementById('tt-subj-name')?.value.trim();
  const code = document.getElementById('tt-subj-code')?.value.trim().toUpperCase();
  const shortName = document.getElementById('tt-subj-shortcode')?.value.trim().toUpperCase();
  const deptId = document.getElementById('tt-subj-dept')?.value;
  const regulation = document.getElementById('tt-subj-reg')?.value;
  const type = document.getElementById('tt-subj-type')?.value || 'Theory';
  const credits = Number(document.getElementById('tt-subj-credits')?.value) || 3;
  const category = document.getElementById('tt-subj-category')?.value || 'easy';
  const isLabType = type === 'Lab';
  const blockLength = isLabType ? 3 : Math.max(1, Number(document.getElementById('tt-subj-block-length')?.value) || 1);
  const slotsMin = isLabType ? 3 : (Number(document.getElementById('tt-subj-slots-min')?.value) || 4);
  const slotsTarget = isLabType ? 3 : (Number(document.getElementById('tt-subj-slots-target')?.value) || 5);
  const slotsMax = isLabType ? 3 : (Number(document.getElementById('tt-subj-slots-max')?.value) || 7);

  const blendEnabled = isBlendFeatureEnabled();
  const isBlend = blendEnabled && !isLabType && (document.getElementById('tt-subj-blend-toggle')?.checked === true);
  const blendTheorySlots = Number(document.getElementById('tt-subj-blend-theory')?.value) || 0;
  const blendLabSlots = Number(document.getElementById('tt-subj-blend-lab')?.value) || 0;

  const mappedLabId = document.getElementById('tt-subj-mapped-lab-id')?.value || null;
  const mappedTheoryId = document.getElementById('tt-subj-mapped-theory-id')?.value || null;
  const autoCreateLab = document.getElementById('tt-subj-auto-create-lab')?.checked === true;
  const labShortCode = document.getElementById('tt-subj-lab-shortcode')?.value?.trim().toUpperCase();
  const labName = document.getElementById('tt-subj-lab-name')?.value?.trim();

  if (!name) return notify('Subject name is required', 'warn');
  if (!code) return notify('Subject code is required', 'warn');
  if (!shortName) return notify('Short code is required', 'warn');
  if (!deptId) return notify('Department is required', 'warn');
  if (!regulation) return notify('Regulation is required', 'warn');

  if (slotsMin > slotsTarget) {
    return notify(`Invalid slot bounds: Min classes/wk (${slotsMin}) cannot exceed Target classes/wk (${slotsTarget})`, 'warn');
  }
  if (slotsTarget > slotsMax) {
    return notify(`Invalid slot bounds: Target classes/wk (${slotsTarget}) cannot exceed Max classes/wk (${slotsMax})`, 'warn');
  }

  if (isBlend && (blendTheorySlots + blendLabSlots <= 0)) {
    return notify('Blend subject must have at least 1 Theory or Lab class allocated', 'warn');
  }

  const payload = {
    name,
    code,
    courseCode: code,
    shortName,
    shortForm: shortName,
    deptId,
    regulation,
    type,
    credits,
    category,
    blockLength,
    slotsMin,
    slotsTarget,
    slotsMax
  };
  if (blendEnabled) {
    payload.isBlend = isBlend;
    payload.blendTheorySlots = isBlend ? blendTheorySlots : 0;
    payload.blendLabSlots = isBlend ? blendLabSlots : 0;
    payload.labComponentId = isBlend ? mappedLabId : null;
    payload.theoryComponentId = isBlend ? mappedTheoryId : null;
    // The two pickers of a blend: who teaches its theory part and who its lab part (PER-11, STF-1)
    payload.theoryTeacherId = isBlend ? (document.getElementById('tt-subj-theory-faculty')?.value || null) : null;
    payload.labTeacherId = isBlend ? (document.getElementById('tt-subj-lab-faculty')?.value || null) : null;
    payload.autoCreateLab = isBlend && autoCreateLab;
    if (isBlend && autoCreateLab && labShortCode) payload.labShortCode = labShortCode;
    if (isBlend && autoCreateLab && labName) payload.labName = labName;
  } else if (!id) {
    payload.isBlend = false;
  }

  const btn = document.getElementById('tt-subj-save-btn');

  try {
    await withBtn(btn, {
      busy: 'Saving Subject…',
      done: 'Saved Subject',
      doneMs: 700,
      onDone: () => closeTtSubjectModal()
    }, async () => {
      if (id) {
        await apiCall('PUT', `/subjects/${id}`, payload);
      } else {
        await apiCall('POST', '/subjects', payload);
      }

      try {
        const refreshedMaster = await apiCall('GET', '/timetable/master-data');
        _masterData = refreshedMaster;
        window._masterData = _masterData;
        SUBJECTS = (_masterData.subjects || []).map(s => s.name).filter(Boolean);
      } catch (_) {}
      await loadSubjectsData();
      const fullPage = document.getElementById('tt-full-page-container');
      if (fullPage && state.view === 'subjects') {
        fullPage.innerHTML = subjectsView();
        bindSubjectsView();
      }
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Saving the subject didn’t work. Please try again in a moment.', 'error');
  }
}

async function deleteTtSubject(id) {
  const sub = (state.subjectsList || []).find(s => String(s._id) === String(id));
  const subName = sub ? `${sub.code} (${sub.name})` : 'this subject';
  const confFn = window.showConfirm || showConfirm;
  const ok = typeof confFn === 'function'
    ? await confFn(`Are you sure you want to delete ${subName}? This cannot be undone.`, 'Delete Subject', null, null, { danger: true, confirmText: 'Delete Subject' })
    : true;
  if (!ok) return;

  try {
    await apiCall('DELETE', `/subjects/${id}`);
    notify(`Subject deleted successfully`, 'success');
    try {
      const refreshedMaster = await apiCall('GET', '/timetable/master-data');
      _masterData = refreshedMaster;
      window._masterData = _masterData;
      SUBJECTS = (_masterData.subjects || []).map(s => s.name).filter(Boolean);
    } catch (_) {}
    await loadSubjectsData();
    const fullPage = document.getElementById('tt-full-page-container');
    if (fullPage && state.view === 'subjects') {
      fullPage.innerHTML = subjectsView();
      bindSubjectsView();
    }
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t delete the subject. Please try again.', 'error');
  }
}

window.openTtAddSubjectModal = openTtAddSubjectModal;
window.openTtEditSubjectModal = openTtEditSubjectModal;
window.closeTtSubjectModal = closeTtSubjectModal;
window.saveTtSubject = saveTtSubject;
window.deleteTtSubject = deleteTtSubject;
window.toggleBlendFields = toggleBlendFields;
window.validateTtSlotsOrder = validateTtSlotsOrder;
window.onTtSubjTypeChange = onTtSubjTypeChange;
window.onTtSubjCodeChange = onTtSubjCodeChange;
window.onTtSubjShortCodeChange = onTtSubjShortCodeChange;
window.onTtSubjNameChange = onTtSubjNameChange;
window.onTtBlendSlotsChange = onTtBlendSlotsChange;
window.stepTtSubjVal = stepTtSubjVal;
window.toggleTtBlendSwitch = toggleTtBlendSwitch;
window.updateTtSubjPreview = updateTtSubjPreview;
window.toggleSubjDeptDropdown = toggleSubjDeptDropdown;
window.toggleSubjRegDropdown = toggleSubjRegDropdown;
window.toggleSubjectDropdown = toggleSubjectDropdown;
window.selectSubjectDept = selectSubjectDept;
window.selectSubjectReg = selectSubjectReg;
window.selectSubject = selectSubject;
window.filterSubjectDropdown = filterSubjectDropdown;

// =========================================================================
// <re-icon icon="rocket"></re-icon> TIMETABLE DASHBOARD & COMMAND CENTER COCKPIT MODULE
// =========================================================================

let _cockpitPollInterval = null;

async function loadDashboardCockpit(force = false) {
  state.loadingDashboard = true;
  const currentEnv = state.env || 'development';
  try {
    const qDate = state.dashboardDate || todayIST();
    const qDept = state.dashboardDeptFilter || 'all';

    const now = Date.now();
    const cached = _cockpitCache && _cockpitCache[currentEnv];
    if (!force && cached && (now - (_cockpitCache.timestamp[currentEnv] || 0) < 60000)) {
      state.dashboardData = cached;
      state.loadingDashboard = false;
      prefetchCockpit(currentEnv === 'production' ? 'development' : 'production');
      return cached;
    }

    const res = await apiCall('GET', `/timetable/dashboard-cockpit?date=${encodeURIComponent(qDate)}&deptId=${encodeURIComponent(qDept)}&env=${currentEnv}`, undefined, { timeout: 15000, retries: 1 });
    if (res && res.ok && res.data) {
      state.dashboardData = res.data;
      if (!_cockpitCache) {
        _cockpitCache = { production: null, development: null, timestamp: { production: 0, development: 0 } };
      }
      _cockpitCache[currentEnv] = res.data;
      _cockpitCache.timestamp[currentEnv] = now;
      if (!state.nudgedAlerts) state.nudgedAlerts = new Set();
      // Prefetch opposite env in background
      prefetchCockpit(currentEnv === 'production' ? 'development' : 'production');
    } else {
      if (typeof dbToast === 'function') dbToast('Loading the timetable didn’t work. Wait a few seconds and try again.', 'error');
    }
  } catch (err) {
    console.error('[loadDashboardCockpit error]:', err);
    if (typeof dbToast === 'function') dbToast('Loading the timetable didn’t work. Wait a few seconds and try again.', 'error');
  } finally {
    state.loadingDashboard = false;
  }
}

function startCockpitPolling() {
  if (_cockpitPollInterval) clearInterval(_cockpitPollInterval);
  _cockpitPollInterval = setInterval(async () => {
    if (state.view === 'dashboard' && !document.hidden && !state.modalBusy) {
      const qDate = state.dashboardDate || todayIST();
      const qDept = state.dashboardDeptFilter || 'all';
      const currentEnv = state.env || 'development';
      try {
        const res = await apiCall('GET', `/timetable/dashboard-cockpit?date=${encodeURIComponent(qDate)}&deptId=${encodeURIComponent(qDept)}&env=${currentEnv}`, undefined, { timeout: 15000, retries: 0, background: true });
        if (res && res.ok && res.data && state.view === 'dashboard') {
          state.dashboardData = res.data;
          if (_cockpitCache) {
            _cockpitCache[currentEnv] = res.data;
            _cockpitCache.timestamp[currentEnv] = Date.now();
          }
          const fullPage = document.getElementById('tt-full-page-container');
          if (fullPage && !state.floorScrubDragging && !document.getElementById('tt-slot-inspector-modal') && !document.getElementById('tt-reassign-room-modal')) {
            fullPage.innerHTML = timetableCockpitView();
            bindDashboardCockpit();
          }
        }
      } catch (_) {}
    }
  }, 45000);
}

function dashParseMin(hhmm) {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function dashFmtMin(totalMin) {
  const m = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMin)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function dashShortTime(hhmm) {
  const m = dashParseMin(hhmm);
  if (m === null) return '';
  return dashFmtMin(m);
}

function dashShort12h(hhmm) {
  const m = dashParseMin(hhmm);
  if (m === null) return '';
  let h = Math.floor(m / 60);
  const min = String(m % 60).padStart(2, '0');
  const ampm = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return `${h}:${min} ${ampm}`;
}

function dashFormatHeaderDate(isoDate) {
  try {
    const d = isoDate ? new Date(`${isoDate}T00:00:00`) : new Date();
    if (isNaN(d.getTime())) return String(isoDate || '');
    return d.toLocaleDateString('en-US', { weekday: 'long', day: 'numeric', month: 'long' });
  } catch (_) {
    return String(isoDate || '');
  }
}

function dashInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'FA';
  return parts.slice(0, 2).map(p => p[0].toUpperCase()).join('');
}

function dashRoomBlockLabel(room) {
  const b = String(room?.buildingName || '').trim();
  if (b) return b;
  const h = String(room?.hallNo || '').trim();
  const m = h.match(/^([A-Za-z]+)\s*[- ]/);
  if (m) return `Block ${m[1].toUpperCase()}`;
  return 'Main Block';
}

function dashRoomFloorNum(room) {
  if (room && room.floor !== undefined && room.floor !== null && room.floor !== '') {
    const n = Number(room.floor);
    if (!Number.isNaN(n)) return Math.max(0, n);
  }
  const h = String(room?.hallNo || '').trim();
  const m = h.match(/(\d{3})\b/);
  if (m) return Math.floor(Number(m[1]) / 100);
  return 0;
}

function dashFloorLabel(n) {
  if (n <= 0) return 'Ground';
  if (n === 1) return '1st';
  if (n === 2) return '2nd';
  if (n === 3) return '3rd';
  return `${n}th`;
}

function dashNormalizedTimingSets() {
  const rawSets = (Array.isArray(TIMING_SETS) && TIMING_SETS.length)
    ? TIMING_SETS
    : [{
        code: 'SET_1',
        name: 'Timing Set 1',
        periods: (PERIODS || []).map((p, idx) => ({
          periodNumber: idx + 1,
          start: p[1],
          end: p[2],
          label: p[3] || `Period ${idx + 1}`,
          isBreak: false
        }))
      }];
  return rawSets.map((s, idx) => {
    const code = String(s.code || `SET_${idx + 1}`);
    const periods = (Array.isArray(s.periods) ? s.periods : [])
      .map((p, pIdx) => {
        const num = p.periodNumber !== undefined ? Number(p.periodNumber) : (p.number !== undefined ? Number(p.number) : (pIdx + 1));
        const startMin = dashParseMin(p.start);
        const endMin = dashParseMin(p.end);
        const isBreak = Boolean(p.isBreak === true || p.type === 'break' || p.type === 'lunch' || p.type === 'tea' || p.type === 'Interval' || num === 0);
        return {
          number: num,
          code: isBreak ? `BRK_${p.start || pIdx}` : `P${num}`,
          label: p.label || (isBreak ? (p.breakType && p.breakType !== 'None' ? p.breakType : 'Break') : `Period ${num}`),
          start: p.start || '',
          end: p.end || '',
          startMin: startMin ?? (8 * 60 + 30 + pIdx * 50),
          endMin: endMin ?? (9 * 60 + 20 + pIdx * 50),
          isBreak
        };
      })
      .filter(p => p.endMin > p.startMin)
      .sort((a, b) => a.startMin - b.startMin);
    const shortName = code === 'SET_1' ? 'Set 1' : (code === 'SET_2' ? 'Set 2' : (s.name || code));
    const years = Array.isArray(s.applicableYears) && s.applicableYears.length
      ? `YEARS ${s.applicableYears.join(' AND ')}`
      : (s.name || shortName);
    return {
      code,
      shortName,
      name: s.name || shortName,
      groupLabel: `${s.name || shortName}${years && !String(s.name || '').toLowerCase().includes('year') ? ` · ${years}` : ''}`.toUpperCase(),
      periods,
      teachingPeriods: periods.filter(p => !p.isBreak),
      breaks: periods.filter(p => p.isBreak)
    };
  });
}

function dashTimingSetForClass(classObj, sets) {
  if (typeof resolveTimingSetForClass === 'function' && classObj) {
    const picked = resolveTimingSetForClass(classObj.className || classObj.classId, sets);
    if (picked) return picked;
  }
  return sets[0] || null;
}

function buildDashboardCockpitModel(d) {
  const nowStr = dashShortTime(d.currentTimeStr) || '10:00';
  const nowMin = dashParseMin(nowStr) ?? (10 * 60);
  const sets = dashNormalizedTimingSets();

  // Compute global timeline clock window
  let minStart = 8 * 60 + 30;
  let maxEnd = 16 * 60 + 30;
  sets.forEach(s => {
    s.periods.forEach(p => {
      if (p.startMin < minStart) minStart = p.startMin;
      if (p.endMin > maxEnd) maxEnd = p.endMin;
    });
  });
  const spanMin = Math.max(60, maxEnd - minStart);
  const toPct = m => Math.max(0, Math.min(100, ((m - minStart) / spanMin) * 100));

  const hours = [];
  const firstHour = Math.ceil(minStart / 60);
  const lastHour = Math.floor(maxEnd / 60);
  for (let h = firstHour; h <= lastHour; h++) {
    hours.push({
      label: String(h).padStart(2, '0'),
      min: h * 60,
      pct: toPct(h * 60)
    });
  }

  // Per-set current period & status pill
  const setStatusList = sets.map(s => {
    const cur = s.teachingPeriods.find(p => nowMin >= p.startMin && nowMin < p.endMin) || null;
    const curBreak = !cur ? (s.breaks.find(b => nowMin >= b.startMin && nowMin < b.endMin) || null) : null;
    const next = s.teachingPeriods.find(p => p.startMin > nowMin) || null;
    const left = cur ? Math.max(0, cur.endMin - nowMin) : (curBreak ? Math.max(0, curBreak.endMin - nowMin) : 0);
    return { set: s, cur, curBreak, next, left };
  });

  const livePillsParts = setStatusList
    .filter(st => st.cur || st.curBreak)
    .map(st => st.cur
      ? `${st.set.shortName} · ${st.cur.code} · ${st.left} min left`
      : `${st.set.shortName} · ${st.curBreak.label} · ${st.left} min left`);
  const headerStatusOnly = livePillsParts.length
    ? livePillsParts.join(' · ')
    : (setStatusList[0]?.next ? `Next ${setStatusList[0].set.shortName} · ${setStatusList[0].next.code} at ${setStatusList[0].next.start}` : 'Outside class hours');
  const headerPillText = `${nowStr}  ${headerStatusOnly}`;

  // Group liveGrid classes by timing set and build real-clock blocks
  const uncoveredKeySet = new Set(
    (d.disruptions?.uncoveredSlots || []).map(us => `${String(us.classId)}_P${Number(us.periodNumber || us.period || 0)}`)
  );
  const classes = Array.isArray(d.liveGrid?.classes) ? d.liveGrid.classes : [];
  const groupsBySet = new Map();
  sets.forEach(s => groupsBySet.set(s.code, { set: s, rows: [] }));

  let endedSessions = 0;
  let markedEnded = 0;
  let runningTotal = 0;
  let runningUncovered = 0;

  classes.forEach(cls => {
    const setObj = dashTimingSetForClass(cls, sets) || sets[0];
    if (!setObj) return;
    if (!groupsBySet.has(setObj.code)) groupsBySet.set(setObj.code, { set: setObj, rows: [] });
    const periodMap = new Map(setObj.teachingPeriods.map(p => [p.code, p]));
    const blocks = [];
    const seenRoot = new Set();

    setObj.teachingPeriods.forEach(tp => {
      const slot = cls.periods ? cls.periods[tp.code] : null;
      if (!slot || slot.status === 'free' || !slot.subject || slot.subject === 'Free') return;

      const rootNum = Number(slot.spanRootPeriod || slot.period || tp.number);
      const rootKey = `P${rootNum}`;
      const isActiveNow = nowMin >= tp.startMin && nowMin < tp.endMin;
      const isEnded = nowMin >= tp.endMin;
      const isUncovered = uncoveredKeySet.has(`${String(cls.classId)}_P${tp.number}`);

      if (isEnded) {
        endedSessions++;
        if (slot.status === 'marked' || slot.isMarked) markedEnded++;
      }
      if (isActiveNow) {
        runningTotal++;
        if (isUncovered) runningUncovered++;
      }

      if (seenRoot.has(rootKey)) return;
      seenRoot.add(rootKey);

      const spanCount = Math.max(1, Number(slot.span || 1));
      const rootPeriod = periodMap.get(rootKey) || tp;
      const endNum = rootNum + spanCount - 1;
      const endPeriod = periodMap.get(`P${endNum}`) || rootPeriod;
      const blockStart = rootPeriod.startMin;
      const blockEnd = Math.max(blockStart + 15, endPeriod.endMin);
      const blockRunning = nowMin >= blockStart && nowMin < blockEnd;
      const blockEnded = nowMin >= blockEnd;

      let blkUncovered = false;
      for (let k = rootNum; k <= endNum; k++) {
        if (uncoveredKeySet.has(`${String(cls.classId)}_P${k}`)) { blkUncovered = true; break; }
      }

      let tone = 'upcoming';
      if (blkUncovered) tone = 'uncovered';
      else if (slot.status === 'marked' || slot.isMarked) tone = 'marked';
      else if (slot.isSubstituted || slot.status === 'substituted') tone = blockRunning ? 'running-sub' : 'sub';
      else if (blockRunning) tone = 'running';
      else if (blockEnded || slot.status === 'unmarked') tone = 'unmarked';
      else if (slot.status === 'cancelled') tone = 'unmarked';

      blocks.push({
        classId: cls.classId,
        className: cls.className,
        periodCode: rootKey,
        subject: slot.subject,
        shortSubject: formatSubjectDisplay(slot.subject) || slot.subject,
        teacher: slot.teacher || '',
        subTeacher: slot.substituteTeacher || '',
        room: slot.room || '',
        status: slot.status,
        isLab: Boolean(slot.isLab || spanCount > 1),
        isSubstituted: Boolean(slot.isSubstituted || slot.status === 'substituted'),
        isCombined: Boolean(slot.isCombined),
        combinedWith: Array.isArray(slot.combinedWith) ? slot.combinedWith.join(', ') : '',
        time: `${rootPeriod.start} - ${endPeriod.end}`,
        leftPct: toPct(blockStart),
        widthPct: Math.max(2.2, toPct(blockEnd) - toPct(blockStart)),
        tone
      });
    });

    groupsBySet.get(setObj.code).rows.push({
      classId: cls.classId,
      className: cls.className,
      deptCode: cls.deptCode || '',
      blocks
    });
  });

  const timelineGroups = Array.from(groupsBySet.values()).filter(g => g.rows.length > 0);

  // Merge _masterData.rooms + d.roomsMap into a full room catalog
  const masterRooms = Array.isArray(_masterData?.rooms) ? _masterData.rooms.filter(r => r && r.status !== 'Inactive') : [];
  const roomById = new Map();
  const roomByHall = new Map();

  const registerRoom = (raw, extra = {}) => {
    const hallNo = String(raw.hallNo || raw.name || '').trim();
    if (!hallNo) return;
    const id = String(raw.roomId || raw._id || '');
    const existing = (id && roomById.get(id)) || roomByHall.get(hallNo.toLowerCase());
    const merged = {
      ...(existing || {}),
      roomId: id || existing?.roomId || hallNo,
      hallNo,
      name: raw.name || existing?.name || hallNo,
      capacity: Number(raw.capacity || existing?.capacity || 60),
      buildingName: raw.buildingName || existing?.buildingName || '',
      floor: (raw.floor !== undefined && raw.floor !== null && raw.floor !== '') ? raw.floor : existing?.floor,
      type: raw.type || existing?.type || 'Theory',
      category: raw.category || existing?.category || 'Room',
      status: raw.status || existing?.status || 'Available',
      boardStatus: extra.boardStatus || raw.boardStatus || existing?.boardStatus || 'offline',
      statusReason: extra.statusReason || raw.statusReason || existing?.statusReason || '',
      affectedSlots: extra.affectedSlots ?? existing?.affectedSlots ?? 0,
      liveState: extra.liveState || existing?.liveState || 'free',
      liveClass: extra.liveClass || existing?.liveClass || '',
      liveSubject: extra.liveSubject || existing?.liveSubject || '',
      liveTeacher: extra.liveTeacher || existing?.liveTeacher || ''
    };
    merged.block = dashRoomBlockLabel(merged);
    merged.floorNum = dashRoomFloorNum(merged);
    merged.floorLabel = dashFloorLabel(merged.floorNum);
    if (id) roomById.set(id, merged);
    roomByHall.set(hallNo.toLowerCase(), merged);
  };

  masterRooms.forEach(r => registerRoom(r));
  (d.roomsMap?.freeNow || []).forEach(r => registerRoom(r, { liveState: 'free', boardStatus: r.boardStatus }));
  (d.roomsMap?.occupiedNow || []).forEach(r => registerRoom(r, { liveState: 'occupied', liveClass: r.className, liveSubject: r.subject, liveTeacher: r.teacher, boardStatus: r.boardStatus }));
  (d.roomsMap?.maintenance || []).forEach(r => registerRoom(r, { liveState: 'maintenance', status: 'Maintenance', statusReason: r.statusReason, affectedSlots: r.affectedSlots, boardStatus: r.boardStatus }));

  const allRooms = Array.from(roomByHall.values()).sort((a, b) => a.hallNo.localeCompare(b.hallNo, 'en', { numeric: true }));
  const roomsInUseCount = (d.roomsMap?.occupiedNow || []).length;
  const roomsFreeCount = (d.roomsMap?.freeNow || []).length;
  const roomsMaintCount = (d.roomsMap?.maintenance || []).length;
  const roomsTotalCount = Math.max(allRooms.length, roomsInUseCount + roomsFreeCount + roomsMaintCount);

  // Smart boards summary
  const ignoredSet = state.ignoredBoardIds instanceof Set ? state.ignoredBoardIds : new Set();
  const visibleBoardErrors = (d.smartBoardErrors || []).filter(b => !ignoredSet.has(String(b.boardId)));
  const errRoomSet = new Set((d.smartBoardErrors || []).map(b => String(b.roomHallNo || '').toLowerCase()));
  const boardDots = allRooms.map(r => {
    const hasErr = errRoomSet.has(r.hallNo.toLowerCase()) || r.boardStatus === 'offline';
    return { hallNo: r.hallNo, online: !hasErr };
  });
  const boardsOnline = boardDots.filter(b => b.online).length;
  const boardsOffline = boardDots.length - boardsOnline;

  // Needs you counts
  const uncoveredSlots = Array.isArray(d.disruptions?.uncoveredSlots) ? d.disruptions.uncoveredSlots : [];
  const unmarkedAlerts = canViewUnmarkedAlerts() && Array.isArray(d.unmarkedAlerts) ? d.unmarkedAlerts : [];
  const maintRooms = Array.isArray(d.roomsMap?.maintenance) ? d.roomsMap.maintenance : [];
  const totalNeedsCount = uncoveredSlots.length + unmarkedAlerts.length + maintRooms.length + visibleBoardErrors.length;

  // Candidate chips for uncovered slots from absentCoverage
  const quickCandidates = [];
  const seenCand = new Set();
  (Array.isArray(d.absentCoverage) ? d.absentCoverage : []).forEach(ac => {
    (ac.slots || []).forEach(sl => {
      if (sl.hasSubstitute) return;
      (sl.candidates || []).forEach(c => {
        const key = `${sl.classId}_${sl.periodNumber}_${c.teacherId}`;
        if (seenCand.has(key) || quickCandidates.length >= 3) return;
        seenCand.add(key);
        quickCandidates.push({
          ...c,
          classId: sl.classId,
          className: sl.className,
          periodNumber: sl.periodNumber,
          period: sl.period,
          subject: sl.subject,
          room: sl.room,
          origId: ac.teacherId,
          origName: ac.teacherName
        });
      });
    });
  });

  // Hero & KPI calculations
  const activeHeroStatus = setStatusList.find(st => st.cur) || setStatusList.find(st => st.curBreak) || null;
  const heroTitle = activeHeroStatus?.cur
    ? activeHeroStatus.cur.label
    : (activeHeroStatus?.curBreak ? activeHeroStatus.curBreak.label : (setStatusList[0]?.next ? `Before ${setStatusList[0].next.label}` : 'Outside hours'));
  const heroSub = setStatusList
    .filter(st => st.cur || st.curBreak)
    .map(st => `${st.set.shortName} ends at ${st.cur ? st.cur.end : st.curBreak.end}`)
    .join(' · ') || (setStatusList[0]?.next ? `First class starts at ${setStatusList[0].next.start}` : 'No active periods right now');

  const attPct = endedSessions > 0 ? Math.round((markedEnded / endedSessions) * 100) : 100;
  const effectiveRunningTotal = runningTotal || classes.length;
  const coveredClassesCount = Math.max(0, effectiveRunningTotal - runningUncovered);

  // Coming up (next 2 hours)
  const upcomingEvents = [];
  sets.forEach(s => {
    s.periods.forEach(p => {
      if (p.startMin > nowMin && p.startMin <= nowMin + 120) {
        const existing = upcomingEvents.find(ev => ev.startMin === p.startMin && ev.isBreak === p.isBreak && ev.number === p.number);
        if (existing) {
          existing.sets.push(s.shortName);
        } else {
          upcomingEvents.push({
            startMin: p.startMin,
            time: p.start,
            isBreak: p.isBreak,
            number: p.number,
            label: p.label,
            durationMin: p.endMin - p.startMin,
            sets: [s.shortName],
            warnings: []
          });
        }
      }
    });
  });
  upcomingEvents.sort((a, b) => a.startMin - b.startMin);
  upcomingEvents.forEach(ev => {
    if (ev.isBreak) return;
    const pCode = `P${ev.number}`;
    const uncovHere = uncoveredSlots.filter(us => Number(us.period) === ev.number || us.period === pCode).map(us => [us.className, 'has no teacher'].join(' '));
    const maintHallNames = new Set(maintRooms.map(mr => String(mr.hallNo || '').toLowerCase()));
    const maintHere = classes.filter(c => {
      const slot = c.periods && c.periods[pCode];
      return slot && slot.room && maintHallNames.has(String(slot.room).toLowerCase());
    });
    if (uncovHere.length) ev.warnings.push(...uncovHere.slice(0, 2));
    if (maintHere.length) ev.warnings.push(`Maintenance room hosts ${maintHere.length} class${maintHere.length === 1 ? '' : 'es'}`);
  });

  const depts = _masterData?.departments || [];
  const activeDeptObj = state.dashboardDeptFilter && state.dashboardDeptFilter !== 'all'
    ? depts.find(dp => String(dp._id) === String(state.dashboardDeptFilter))
    : null;

  return {
    d,
    nowStr,
    nowMin,
    headerDate: dashFormatHeaderDate(state.dashboardDate || d.targetDate || todayIST()),
    deptLabel: activeDeptObj ? activeDeptObj.name : 'All Departments',
    headerPillText,
    headerStatusOnly,
    sets,
    setStatusList,
    minStart,
    maxEnd,
    toPct,
    hours,
    timelineGroups,
    allRooms,
    roomsInUseCount,
    roomsFreeCount,
    roomsMaintCount,
    roomsTotalCount,
    boardDots,
    boardsOnline,
    boardsOffline,
    uncoveredSlots,
    unmarkedAlerts,
    maintRooms,
    visibleBoardErrors,
    totalNeedsCount,
    quickCandidates,
    endedSessions,
    markedEnded,
    attPct,
    effectiveRunningTotal,
    coveredClassesCount,
    runningUncovered,
    activeHeroStatus,
    heroTitle,
    heroSub,
    upcomingEvents: upcomingEvents.slice(0, 5)
  };
}

function renderDashboardHeader(vm) {
  const depts = _masterData?.departments || [];
  const activeTab = state.dashboardTab || 'desk';
  const isLive = Boolean(vm.activeHeroStatus && (vm.activeHeroStatus.cur || vm.activeHeroStatus.curBreak));
  return `
    <div class="tt-dash-hd">
      <div class="tt-dash-hd-left">
        <h1 class="tt-dash-title">Dashboard</h1>
        <p class="tt-dash-sub">
          <span>${esc(vm.headerDate)} &middot;</span>
          <select id="cockpit-dept-select" class="tt-dash-ghost-sel" aria-label="Filter by department">
            <option value="all" ${state.dashboardDeptFilter === 'all' ? 'selected' : ''}>All Departments</option>
            ${depts.map(dp => `<option value="${esc(dp._id)}" ${String(state.dashboardDeptFilter) === String(dp._id) ? 'selected' : ''}>${esc(dp.name)}</option>`).join('')}
          </select>
        </p>
      </div>

      <div class="tt-dash-hd-right">
        <span class="tt-dash-live-pill ${isLive ? '' : 'is-idle'}">
          <i class="tt-dash-live-dot" aria-hidden="true"></i>
          <b class="tt-dash-mono">${esc(vm.nowStr)}</b>
          <span>${esc(vm.headerStatusOnly)}</span>
        </span>
        <div class="tt-dash-seg" role="tablist" aria-label="Dashboard view mode">
          <button type="button" class="tt-dash-seg-btn ${activeTab === 'desk' ? 'is-active' : ''}" data-dash-tab="desk" role="tab" aria-selected="${activeTab === 'desk'}">Desk</button>
          <button type="button" class="tt-dash-seg-btn ${activeTab === 'brief' ? 'is-active' : ''}" data-dash-tab="brief" role="tab" aria-selected="${activeTab === 'brief'}">Brief</button>
          <button type="button" class="tt-dash-seg-btn ${activeTab === 'floor' ? 'is-active' : ''}" data-dash-tab="floor" role="tab" aria-selected="${activeTab === 'floor'}">Floor</button>
        </div>
      </div>
    </div>`;
}

function renderDashboardDesk(vm) {
  const ro = isUserAdminOrPrincipalReadOnly();
  const d = vm.d;
  const firstUncov = vm.uncoveredSlots[0] || null;
  const firstMaint = vm.maintRooms[0] || null;
  const firstBoard = vm.visibleBoardErrors[0] || null;
  const nowPct = vm.toPct(vm.nowMin);

  const uncovDesc = vm.uncoveredSlots.length
    ? vm.uncoveredSlots.slice(0, 2).map(us => `<b>${esc(us.className)} &middot; P${esc(us.period)}</b> ${esc(us.subject || '')}${us.teacher ? `, ${esc(us.teacher)} is on leave` : ''}.`).join(' ')
      + (vm.uncoveredSlots.length > 2 ? ` ${vm.uncoveredSlots.length - 2} more.` : '')
    : 'All scheduled classes have assigned faculty.';

  const attDesc = vm.unmarkedAlerts.length
    ? vm.unmarkedAlerts.slice(0, 2).map(ua => `<b>${esc(ua.className)} &middot; ${esc(ua.period)}</b> ${ua.endedMinutesAgo} min over.`).join(' ')
      + (vm.unmarkedAlerts.length > 2 ? ` ${vm.unmarkedAlerts.length - 2} more.` : '')
    : (canViewUnmarkedAlerts() ? 'All concluded periods have attendance submitted.' : 'Controller / HoD view for attendance nudges.');

  const maintDesc = firstMaint
    ? `<b>${esc(firstMaint.hallNo)}</b> has ${firstMaint.affectedSlots || 0} slot${firstMaint.affectedSlots === 1 ? '' : 's'} at risk today. ${esc(firstMaint.statusReason || 'Maintenance.')}`
    : 'All campus classrooms and labs are operational.';

  const boardDesc = firstBoard
    ? `<b>${esc(firstBoard.roomHallNo || firstBoard.boardName)}</b> ${esc(firstBoard.message || 'stopped reporting.')}`
    : 'All smart board kiosks are reporting healthy heartbeats.';

  const roomsTotal = Math.max(1, vm.roomsTotalCount);
  const inUsePct = Math.round((vm.roomsInUseCount / roomsTotal) * 100);
  const freePct = Math.round((vm.roomsFreeCount / roomsTotal) * 100);
  const maintPct = Math.max(0, 100 - inUsePct - freePct);

  const quickRooms = [
    ...vm.maintRooms.slice(0, 1).map(r => ({ hallNo: r.hallNo, kind: 'maint' })),
    ...vm.allRooms.filter(r => r.liveState !== 'maintenance').slice(0, 4).map(r => ({ hallNo: r.hallNo, kind: r.liveState }))
  ].slice(0, 4);
  const extraRoomsCount = Math.max(0, vm.allRooms.length - quickRooms.length);

  return `
    <div>
      <div class="tt-dash-eyebrow">NEEDS YOU &middot; ${vm.totalNeedsCount}</div>
      <div class="tt-dash-needs-grid">
        <article class="tt-dash-need-card ${vm.uncoveredSlots.length ? 'is-has-alert' : ''}">
          <div class="tt-dash-need-hd">
            <span class="tt-dash-need-ico ${vm.uncoveredSlots.length ? 'is-alert' : ''}"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/></svg></span>
            <h3>Uncovered periods</h3>
            <span class="tt-dash-cnt ${vm.uncoveredSlots.length ? 'is-alert' : ''}">${vm.uncoveredSlots.length}</span>
          </div>
          <p class="tt-dash-need-body">${uncovDesc}</p>
          <div class="tt-dash-need-ft">
            ${!ro ? vm.quickCandidates.slice(0, 2).map(c => `
              <button type="button" class="tt-dash-cand-chip btn-quick-assign-sub" data-class-id="${esc(c.classId)}" data-class-name="${esc(c.className)}" data-period-number="${c.periodNumber}" data-orig-id="${esc(c.origId)}" data-orig-name="${esc(c.origName)}" data-sub-id="${esc(c.teacherId)}" data-sub-name="${esc(c.teacherName)}" data-subject="${esc(c.subject)}" data-room="${esc(c.room)}">
                + ${esc(c.teacherName)}
              </button>`).join('') : ''}
            ${!ro ? `<button type="button" class="tt-dash-btn-pri ${firstUncov ? 'btn-open-sub-finder' : 'btn-expand-panel'}" ${firstUncov ? `data-class-id="${esc(firstUncov.classId)}" data-period="P${esc(firstUncov.period)}" data-day="${esc(d.currentDay)}" data-teacher="${esc(firstUncov.teacher)}" data-subject="${esc(firstUncov.subject)}"` : 'data-panel="absentCoverage"'}>Find substitute</button>` : ''}
          </div>
        </article>

        <article class="tt-dash-need-card ${vm.unmarkedAlerts.length ? 'is-has-alert' : ''}">
          <div class="tt-dash-need-hd">
            <span class="tt-dash-need-ico ${vm.unmarkedAlerts.length ? 'is-alert' : ''}"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9 2h6"/></svg></span>
            <h3>Attendance overdue</h3>
            <span class="tt-dash-cnt ${vm.unmarkedAlerts.length ? 'is-alert' : ''}">${vm.unmarkedAlerts.length}</span>
          </div>
          <p class="tt-dash-need-body">${attDesc}</p>
          <div class="tt-dash-need-ft">
            <button type="button" class="tt-dash-btn-pri" id="dash-nudge-all-btn" ${vm.unmarkedAlerts.length ? '' : 'disabled'}>Nudge all ${vm.unmarkedAlerts.length || ''}</button>
            <button type="button" class="tt-dash-btn-out btn-expand-panel" data-panel="unmarkedAlerts" ${canViewUnmarkedAlerts() ? '' : 'disabled'}>Review</button>
          </div>
        </article>

        <article class="tt-dash-need-card ${vm.maintRooms.length ? 'is-has-alert' : ''}">
          <div class="tt-dash-need-hd">
            <span class="tt-dash-need-ico ${vm.maintRooms.length ? 'is-alert' : ''}"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 7a4 4 0 1 1 3 3l-9 9a2 2 0 0 1-3-3z"/></svg></span>
            <h3>Hall in maintenance</h3>
            <span class="tt-dash-cnt ${vm.maintRooms.length ? 'is-alert' : ''}">${vm.maintRooms.length}</span>
          </div>
          <p class="tt-dash-need-body">${maintDesc}</p>
          <div class="tt-dash-need-ft">
            ${!ro ? `<button type="button" class="tt-dash-btn-pri" id="dash-reassign-maint-btn" ${vm.maintRooms.length ? `data-hall-no="${esc(firstMaint?.hallNo || '')}"` : ''}>${vm.maintRooms.length ? 'Reassign rooms' : 'View halls'}</button>` : ''}
          </div>
        </article>

        <article class="tt-dash-need-card ${vm.visibleBoardErrors.length ? 'is-has-alert' : ''}">
          <div class="tt-dash-need-hd">
            <span class="tt-dash-need-ico ${vm.visibleBoardErrors.length ? 'is-alert' : ''}"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg></span>
            <h3>Smart board offline</h3>
            <span class="tt-dash-cnt ${vm.visibleBoardErrors.length ? 'is-alert' : ''}">${vm.visibleBoardErrors.length}</span>
          </div>
          <p class="tt-dash-need-body">${boardDesc}</p>
          <div class="tt-dash-need-ft">
            <button type="button" class="tt-dash-btn-pri btn-expand-panel" data-panel="boardErrors">Open board log</button>
            <button type="button" class="tt-dash-btn-out" id="dash-ignore-boards-btn" ${vm.visibleBoardErrors.length ? '' : 'disabled'}>Ignore</button>
          </div>
        </article>
      </div>
    </div>

    <div class="tt-dash-desk-grid">
      <section class="tt-dash-card tt-dash-live-card">
        <div class="tt-dash-card-hd">
          <div class="tt-dash-card-title-grp">
            <span class="tt-dash-card-ico"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg></span>
            <div>
              <h2>Live class status</h2>
              <p>Every class on the real clock, so timing sets line up under one thread</p>
            </div>
          </div>
          <button type="button" class="tt-dash-btn-out btn-open-live-grid-modal" data-panel="liveGrid">Open full grid</button>
        </div>

        <div class="tt-dash-clock-wrap">
          <div class="tt-dash-clock-axis">
            <div class="tt-dash-cls-col"></div>
            <div class="tt-dash-track-col">
              ${vm.hours.map(h => `<span class="tt-dash-hr tt-dash-mono" style="left:${h.pct}%;">${esc(h.label)}</span>`).join('')}
              <span class="tt-dash-now-tag tt-dash-mono" style="left:${nowPct}%;">${esc(vm.nowStr)}</span>
            </div>
          </div>

          <div class="tt-dash-clock-body">
            <div class="tt-dash-needle-layer">
              <div class="tt-dash-cls-col"></div>
              <div class="tt-dash-track-col">
                ${vm.hours.map(h => `<span class="tt-dash-gridline" style="left:${h.pct}%;"></span>`).join('')}
                <span class="tt-dash-needle" style="left:${nowPct}%;"></span>
              </div>
            </div>

            ${vm.timelineGroups.length ? vm.timelineGroups.map(grp => `
              <div class="tt-dash-tset-hd">${esc(grp.set.groupLabel)}</div>
              ${grp.rows.map(row => `
                <div class="tt-dash-clock-row">
                  <button type="button" class="tt-dash-cls-name btn-open-class-matrix" data-class-id="${esc(row.classId)}" data-class-name="${esc(row.className)}" title="Open in Timetable Matrix">${esc(row.className)}</button>
                  <div class="tt-dash-track">
                    ${(grp.set.breaks || []).map(br => `<div class="tt-dash-brk" style="left:${vm.toPct(br.startMin)}%;width:${Math.max(0.8, vm.toPct(br.endMin) - vm.toPct(br.startMin))}%;" title="${esc(br.label || 'Break')}"></div>`).join('')}
                    ${row.blocks.map(b => `
                      <button type="button" class="tt-dash-blk is-${esc(b.tone)} btn-slot-inspect"
                        style="left:${b.leftPct}%;width:calc(${b.widthPct}% - 2px);"
                        data-class-id="${esc(b.classId)}"
                        data-class-name="${esc(b.className)}"
                        data-period="${esc(b.periodCode)}"
                        data-subject="${esc(b.subject)}"
                        data-teacher="${esc(b.teacher)}"
                        data-sub-teacher="${esc(b.subTeacher)}"
                        data-room="${esc(b.room)}"
                        data-status="${esc(b.status)}"
                        data-time="${esc(b.time)}"
                        data-is-combined="${b.isCombined ? 'true' : 'false'}"
                        data-combined-with="${esc(b.combinedWith)}"
                        title="${esc(b.className)} · ${esc(b.shortSubject)} (${esc(b.time)})">
                        <span class="tt-dash-blk-lbl">${esc(b.shortSubject)}</span>
                        ${b.isLab ? '<span class="tt-dash-blk-tag">LAB</span>' : ''}
                        ${b.isSubstituted ? '<span class="tt-dash-blk-tag is-sub">SUB</span>' : ''}
                      </button>`).join('')}
                  </div>
                </div>`).join('')}
            `).join('') : '<div class="tt-dash-empty">No class timetables found for the selected department.</div>'}
          </div>
        </div>

        <div class="tt-dash-legend">
          <span><i class="tt-lg is-marked"></i>Marked</span>
          <span><i class="tt-lg is-running"></i>Running</span>
          <span><i class="tt-lg is-unmarked"></i>Unmarked, overdue</span>
          <span><i class="tt-lg is-uncovered"></i>No teacher</span>
          <span><i class="tt-lg is-upcoming"></i>Upcoming</span>
          <span><i class="tt-lg-sub">SUB</i>Substituted</span>
        </div>
      </section>

      <aside class="tt-dash-rail">
        <div class="tt-dash-card tt-dash-rail-card">
          <div class="tt-dash-rail-hd">
            <span class="tt-dash-rail-ico"><svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 21v-6h6v6"/></svg></span>
            <b class="tt-dash-rail-title">Rooms now</b>
            <span class="tt-dash-rail-meta">${vm.roomsTotalCount} halls</span>
          </div>
          <div class="tt-dash-meter">
            <span class="is-use" style="flex:${Math.max(0, vm.roomsInUseCount)};"></span>
            <span class="is-free" style="flex:${Math.max(0, vm.roomsFreeCount)};"></span>
            <span class="is-maint" style="flex:${Math.max(0, vm.roomsMaintCount)};"></span>
          </div>
          <div class="tt-dash-meter-lbls">
            <span><b>${vm.roomsInUseCount}</b> in use</span>
            <span><b>${vm.roomsFreeCount}</b> free</span>
            <span><b>${vm.roomsMaintCount}</b> maintenance</span>
          </div>
          <div class="tt-dash-chip-row">
            ${quickRooms.map(r => `<button type="button" class="tt-dash-room-chip" data-jump-hall="${esc(r.hallNo)}">${esc(r.hallNo)}</button>`).join('')}
            ${extraRoomsCount > 0 ? `<button type="button" class="tt-dash-room-chip" data-dash-goto="floor">+${extraRoomsCount}</button>` : ''}
          </div>
        </div>

        <div class="tt-dash-card tt-dash-rail-card">
          <div class="tt-dash-rail-hd">
            <span class="tt-dash-rail-ico"><svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg></span>
            <b class="tt-dash-rail-title">Smart boards</b>
            <span class="tt-dash-rail-meta">${vm.boardDots.length} boards</span>
          </div>
          <div class="tt-dash-dots-row" aria-label="Smart board status overview">
            ${vm.boardDots.slice(0, 20).map(b => `<span class="tt-dash-bdot ${b.online ? 'is-on' : 'is-off'}" title="${esc(b.hallNo)}: ${b.online ? 'Online' : 'Offline'}"></span>`).join('')}
          </div>
          <p class="tt-dash-rail-note">
            <b>${vm.boardsOnline} online</b>, ${vm.boardsOffline} offline.${firstBoard ? ` ${esc(firstBoard.roomHallNo || firstBoard.boardName)}, ${esc(firstBoard.message || 'offline')}.` : ''}
          </p>
        </div>

        <div class="tt-dash-card tt-dash-rail-card">
          <div class="tt-dash-rail-hd">
            <span class="tt-dash-rail-ico"><svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/></svg></span>
            <b class="tt-dash-rail-title">Today's events</b>
            <span class="tt-dash-rail-meta">live</span>
          </div>
          <div class="tt-dash-events">
            ${(d.eventTicker || []).length ? d.eventTicker.slice(0, 5).map(ev => `
              <div class="tt-dash-ev-row">
                <span class="tt-dash-ev-time tt-dash-mono">${esc(ev.time)}</span>
                <span class="tt-dash-ev-txt"><b>${esc(ev.action)}</b> &middot; ${esc(ev.actor || ev.details || '')}</span>
              </div>`).join('') : '<div class="tt-dash-rail-note">No recent events logged today.</div>'}
          </div>
        </div>
      </aside>
    </div>`;
}

function renderDashboardBrief(vm) {
  const ro = isUserAdminOrPrincipalReadOnly();
  const d = vm.d;
  const firstUncov = vm.uncoveredSlots[0] || null;
  const firstMaint = vm.maintRooms[0] || null;
  const nowPct = vm.toPct(vm.nowMin);
  const absentList = Array.isArray(d.absentCoverage) ? d.absentCoverage : [];
  const totalSlotsSum = vm.endedSessions || 0;
  const coveredPct = vm.effectiveRunningTotal > 0 ? Math.round((vm.coveredClassesCount / vm.effectiveRunningTotal) * 100) : 100;
  const hallsPct = vm.roomsTotalCount > 0 ? Math.round((vm.roomsInUseCount / vm.roomsTotalCount) * 100) : 0;
  const allRows = vm.timelineGroups.flatMap(g => g.rows || []);
  const shownRows = allRows.slice(0, 14);
  const moreRowsCount = Math.max(0, allRows.length - shownRows.length);

  return `
    <section class="tt-dash-brief-hero">
      <div class="tt-dash-hero-left">
        <div class="tt-dash-hero-live">
          <span class="tt-dash-hero-dot" aria-hidden="true"></span>
          <span>${vm.activeHeroStatus ? 'LIVE' : 'STATUS'} &middot; ${esc(dashShort12h(vm.nowStr))}</span>
        </div>
        <h2 class="tt-dash-hero-title">${esc(vm.heroTitle)}</h2>
        <div class="tt-dash-hero-sub">${esc(vm.heroSub)}</div>

        <div class="tt-dash-hero-track-wrap">
          <div class="tt-dash-hero-track">
            <div class="tt-dash-hero-fill" style="width:${nowPct}%;"></div>
            ${vm.hours.map(h => `<span class="tt-dash-hero-tick" style="left:${h.pct}%;"></span>`).join('')}
            <span class="tt-dash-hero-knob" style="left:${nowPct}%;"></span>
          </div>
          <div class="tt-dash-hero-times tt-dash-mono">
            <span>${esc(dashFmtMin(vm.minStart))}</span>
            <span>${esc(dashFmtMin(vm.maxEnd))}</span>
          </div>
        </div>

        <p class="tt-dash-hero-summary">
          <b>${vm.coveredClassesCount} of ${vm.effectiveRunningTotal} classes</b> are running.
          ${vm.uncoveredSlots.length || vm.unmarkedAlerts.length
            ? `<span class="is-coral">${vm.uncoveredSlots.length} period${vm.uncoveredSlots.length === 1 ? '' : 's'} have no teacher and ${vm.unmarkedAlerts.length} attendance sheet${vm.unmarkedAlerts.length === 1 ? ' is' : 's are'} overdue.</span>`
            : 'All running classes are covered and attendance is up to date.'}
        </p>
      </div>

      <div class="tt-dash-hero-kpis">
        <div class="tt-dash-hkpi">
          <div class="tt-dash-hkpi-val"><strong>${vm.attPct}%</strong><span>attendance marked</span></div>
          <div class="tt-dash-hbar"><span style="width:${vm.attPct}%;"></span></div>
          <div class="tt-dash-hkpi-sub">${vm.markedEnded} of ${totalSlotsSum} sessions that have ended</div>
        </div>
        <div class="tt-dash-hkpi">
          <div class="tt-dash-hkpi-val"><strong>${vm.coveredClassesCount} / ${vm.effectiveRunningTotal}</strong><span>classes covered</span></div>
          <div class="tt-dash-hbar"><span style="width:${coveredPct}%;"></span></div>
          <div class="tt-dash-hkpi-sub">${vm.runningUncovered} have no teacher</div>
        </div>
        <div class="tt-dash-hkpi">
          <div class="tt-dash-hkpi-val"><strong>${vm.roomsInUseCount} / ${vm.roomsTotalCount}</strong><span>halls in use</span></div>
          <div class="tt-dash-hbar"><span style="width:${hallsPct}%;"></span></div>
          <div class="tt-dash-hkpi-sub">${vm.roomsFreeCount} free, ${vm.roomsMaintCount} in maintenance</div>
        </div>
      </div>
    </section>

    <div class="tt-dash-brief-cols">
      <section class="tt-dash-card">
        <div class="tt-dash-card-hd is-compact">
          <h2>Needs you</h2>
          <span class="tt-dash-cnt ${vm.totalNeedsCount ? 'is-alert' : ''}">${vm.totalNeedsCount}</span>
        </div>
        <div class="tt-dash-brief-needs">
          <div class="tt-dash-bneed-row">
            <span class="tt-dash-bdot ${vm.uncoveredSlots.length ? 'is-alert' : ''}"></span>
            <div class="tt-dash-bneed-txt">
              <b>${vm.uncoveredSlots.length} period${vm.uncoveredSlots.length === 1 ? '' : 's'} have no teacher</b>
              <span>${vm.uncoveredSlots.length ? vm.uncoveredSlots.slice(0, 2).map(u => `${esc(u.className)} P${esc(u.period)}`).join(' · ') : 'All periods covered'}</span>
            </div>
            ${!ro ? `<button type="button" class="tt-dash-pill-btn is-pri ${firstUncov ? 'btn-open-sub-finder' : 'btn-expand-panel'}" ${firstUncov ? `data-class-id="${esc(firstUncov.classId)}" data-period="P${esc(firstUncov.period)}" data-day="${esc(d.currentDay)}" data-teacher="${esc(firstUncov.teacher)}" data-subject="${esc(firstUncov.subject)}"` : 'data-panel="absentCoverage"'}>Find substitute</button>` : ''}
          </div>
          <div class="tt-dash-bneed-row">
            <span class="tt-dash-bdot ${vm.unmarkedAlerts.length ? 'is-alert' : ''}"></span>
            <div class="tt-dash-bneed-txt">
              <b>${vm.unmarkedAlerts.length} attendance sheet${vm.unmarkedAlerts.length === 1 ? '' : 's'} overdue</b>
              <span>${vm.unmarkedAlerts[0] ? `Oldest is ${esc(vm.unmarkedAlerts[0].className)} ${esc(vm.unmarkedAlerts[0].period)}, ${vm.unmarkedAlerts[0].endedMinutesAgo} min over` : 'All submitted'}</span>
            </div>
            <button type="button" class="tt-dash-pill-btn is-pri" id="dash-nudge-all-btn" ${vm.unmarkedAlerts.length ? '' : 'disabled'}>Nudge all</button>
          </div>
          <div class="tt-dash-bneed-row">
            <span class="tt-dash-bdot ${vm.maintRooms.length ? 'is-alert' : ''}"></span>
            <div class="tt-dash-bneed-txt">
              <b>${firstMaint ? `Hall ${esc(firstMaint.hallNo)} is in maintenance` : 'All halls operational'}</b>
              <span>${firstMaint ? `${firstMaint.affectedSlots || 0} slots at risk` : '0 slots at risk'}</span>
            </div>
            ${!ro ? `<button type="button" class="tt-dash-pill-btn is-pri" id="dash-reassign-maint-btn" data-hall-no="${esc(firstMaint?.hallNo || '')}">${firstMaint ? 'Reassign' : 'Halls'}</button>` : ''}
          </div>
          <div class="tt-dash-bneed-row">
            <span class="tt-dash-bdot ${vm.visibleBoardErrors.length ? 'is-alert' : ''}"></span>
            <div class="tt-dash-bneed-txt">
              <b>${vm.visibleBoardErrors.length ? 'Smart board offline' : 'Smart boards online'}</b>
              <span>${vm.visibleBoardErrors[0] ? `${esc(vm.visibleBoardErrors[0].roomHallNo || vm.visibleBoardErrors[0].boardName)} · ${esc(vm.visibleBoardErrors[0].errorCode || 'Offline')}` : 'All kiosks healthy'}</span>
            </div>
            <button type="button" class="tt-dash-pill-btn is-out btn-expand-panel" data-panel="boardErrors">Open log</button>
          </div>
        </div>
      </section>

      <section class="tt-dash-card">
        <div class="tt-dash-card-hd is-compact">
          <h2>Who's out today</h2>
          <span class="tt-dash-rail-meta">${absentList.length} faculty</span>
        </div>
        <div class="tt-dash-out-list">
          ${absentList.length ? absentList.slice(0, 5).map(ac => {
            const slots = Array.isArray(ac.slots) ? ac.slots : [];
            const covered = slots.filter(s => s.hasSubstitute).length;
            return `
              <div class="tt-dash-out-item">
                <span class="tt-dash-out-av">${esc(dashInitials(ac.teacherName))}</span>
                <div class="tt-dash-out-mid">
                  <div class="tt-dash-out-info">
                    <b>${esc(ac.teacherName)}</b>
                    <span>${esc(ac.leaveType || 'Leave')} &middot; ${slots.length} period${slots.length === 1 ? '' : 's'}</span>
                  </div>
                  <div class="tt-dash-seg-bar">
                    ${slots.length ? slots.map(sl => `<span class="${sl.hasSubstitute ? 'is-ok' : 'is-bad'}" title="${esc(sl.className)} ${esc(sl.period)}: ${sl.hasSubstitute ? 'Covered' : 'Uncovered'}"></span>`).join('') : '<span class="is-ok"></span>'}
                  </div>
                </div>
                <span class="tt-dash-out-cnt ${covered < slots.length ? 'is-warn' : ''}">${covered} of ${slots.length}</span>
              </div>`;
          }).join('') : '<div class="tt-dash-rail-note">All faculty are present today.</div>'}
        </div>
        <div class="tt-dash-card-foot-note">The bar shows each period: green is covered, coral has no substitute yet.</div>
      </section>

      <section class="tt-dash-card">
        <div class="tt-dash-card-hd is-compact">
          <h2>Coming up</h2>
          <span class="tt-dash-rail-meta">next 2 hours</span>
        </div>
        <div class="tt-dash-coming-list">
          ${vm.upcomingEvents.length ? vm.upcomingEvents.map(ev => `
            <div class="tt-dash-coming-item">
              <span class="tt-dash-coming-node" aria-hidden="true"></span>
              <div class="tt-dash-coming-body">
                <div class="tt-dash-coming-row">
                  <span class="tt-dash-coming-time tt-dash-mono">${esc(ev.time)}</span>
                  <span class="tt-dash-coming-lbl">${esc(ev.isBreak ? `${ev.sets.join(' & ')} break, ${ev.durationMin} minutes` : `${ev.label} starts (${ev.sets.join(' & ')})`)}</span>
                </div>
                ${ev.warnings.length ? `<div class="tt-dash-coming-warn">${esc(ev.warnings.join(' · '))}</div>` : ''}
              </div>
            </div>`).join('') : '<div class="tt-dash-rail-note">No upcoming period transitions in the next 2 hours.</div>'}
        </div>
      </section>
    </div>

    ${allRows.length ? `
      <section class="tt-dash-card tt-dash-allcls-card">
        <div class="tt-dash-allcls-hd">
          <b>All ${allRows.length} classes</b>
          <span>Coral needs a look</span>
        </div>
        <div class="tt-dash-allcls-chips">
          ${shownRows.map(r => {
            const hasAlert = (r.blocks || []).some(b => b.tone === 'uncovered' || b.tone === 'unmarked');
            return `<button type="button" class="tt-dash-cls-pill ${hasAlert ? 'is-alert' : ''} btn-open-class-matrix" data-class-id="${esc(r.classId)}" data-class-name="${esc(r.className)}"><i aria-hidden="true"></i>${esc(r.className)}</button>`;
          }).join('')}
          ${moreRowsCount > 0 ? `<button type="button" class="tt-dash-cls-pill" data-dash-goto="desk"><i aria-hidden="true"></i>+ ${moreRowsCount} more</button>` : ''}
        </div>
        <button type="button" class="tt-dash-btn-out" data-dash-goto="desk">Open the Desk</button>
      </section>
    ` : ''}`;
}

function computeFloorSnapshot(vm) {
  const scrubStr = state.floorScrubTime || vm.nowStr;
  const scrubMin = dashParseMin(scrubStr) ?? vm.nowMin;
  const isNow = !state.floorScrubTime;
  const classes = Array.isArray(vm.d.liveGrid?.classes) ? vm.d.liveGrid.classes : [];

  // Index hall usage at scrubMin
  const usedAtTime = new Map();
  const hallScheduleMap = new Map();
  classes.forEach(cls => {
    const setObj = dashTimingSetForClass(cls, vm.sets) || vm.sets[0];
    if (!setObj) return;
    setObj.teachingPeriods.forEach(tp => {
      const slot = cls.periods && cls.periods[tp.code];
      if (!slot || slot.status === 'free' || !slot.subject || slot.subject === 'Free' || !slot.room) return;
      const roomKey = String(slot.room).trim().toLowerCase();
      if (!hallScheduleMap.has(roomKey)) hallScheduleMap.set(roomKey, []);
      hallScheduleMap.get(roomKey).push({
        time: tp.start,
        endTime: tp.end,
        startMin: tp.startMin,
        endMin: tp.endMin,
        period: tp.code,
        periodNumber: tp.number,
        classId: cls.classId,
        className: cls.className,
        subject: formatSubjectDisplay(slot.subject) || slot.subject,
        teacher: slot.teacher || '',
        isLab: Boolean(slot.isLab)
      });
      if (scrubMin >= tp.startMin && scrubMin < tp.endMin) {
        usedAtTime.set(roomKey, {
          className: cls.className,
          subject: formatSubjectDisplay(slot.subject) || slot.subject,
          teacher: slot.teacher || '',
          isLab: Boolean(slot.isLab)
        });
      }
    });
  });

  const halls = vm.allRooms.map(r => {
    const k = r.hallNo.toLowerCase();
    const isMaint = r.status === 'Maintenance' || r.status === 'Temporarily Unavailable';
    const occ = usedAtTime.get(k) || null;
    const sched = (hallScheduleMap.get(k) || []).slice().sort((a, b) => a.startMin - b.startMin);
    let tileState = 'free';
    if (isMaint) tileState = 'maintenance';
    else if (occ) tileState = (occ.isLab || r.type === 'Lab') ? 'lab' : 'inuse';
    return { ...r, tileState, occ, sched };
  });

  const blocks = Array.from(new Set(halls.map(h => h.block)));
  if (!state.floorBlock || !blocks.includes(state.floorBlock)) {
    const maintHall = halls.find(h => h.tileState === 'maintenance');
    state.floorBlock = maintHall ? maintHall.block : (blocks[0] || '');
  }
  const blockHalls = halls.filter(h => h.block === state.floorBlock);
  const floors = Array.from(new Set(blockHalls.map(h => h.floorNum))).sort((a, b) => a - b);
  if (state.floorLevel === '' || !floors.includes(Number(state.floorLevel))) {
    const maintFloor = blockHalls.find(h => h.tileState === 'maintenance');
    state.floorLevel = maintFloor ? String(maintFloor.floorNum) : (floors.length ? String(floors[0]) : '0');
  }
  const visibleHalls = blockHalls.filter(h => String(h.floorNum) === String(state.floorLevel));

  let selectedHall = halls.find(h => h.hallNo === state.floorSelectedHall) || null;
  if (!selectedHall) {
    selectedHall = visibleHalls.find(h => h.tileState === 'maintenance') || visibleHalls[0] || halls[0] || null;
    if (selectedHall) state.floorSelectedHall = selectedHall.hallNo;
  }

  // Candidate rooms for reassigning a maintenance hall's slots at risk
  let candidates = [];
  if (selectedHall && selectedHall.tileState === 'maintenance' && selectedHall.sched.length) {
    const riskSlots = selectedHall.sched;
    candidates = halls
      .filter(h => h.tileState !== 'maintenance' && h.hallNo !== selectedHall.hallNo)
      .map(h => {
        const freeSlots = riskSlots.filter(rs => !h.sched.some(hs => hs.startMin < rs.endMin && hs.endMin > rs.startMin));
        const sameFloor = h.block === selectedHall.block && h.floorNum === selectedHall.floorNum;
        const capOk = h.capacity >= selectedHall.capacity;
        return {
          ...h,
          freeCount: freeSlots.length,
          totalRisk: riskSlots.length,
          allFree: freeSlots.length === riskSlots.length,
          bestFit: freeSlots.length === riskSlots.length && capOk,
          hint: `${h.capacity} seats · ${sameFloor ? 'same floor' : (h.block === selectedHall.block ? `${h.floorLabel} floor` : h.block)}`
        };
      })
      .filter(c => c.freeCount > 0)
      .sort((a, b) => (b.bestFit - a.bestFit) || (b.freeCount - a.freeCount) || (b.capacity - a.capacity))
      .slice(0, 3);
  }

  return {
    scrubStr,
    scrubMin,
    isNow,
    halls,
    blocks,
    floors,
    visibleHalls,
    selectedHall,
    candidates,
    visibleInUse: visibleHalls.filter(h => h.tileState === 'inuse' || h.tileState === 'lab').length,
    visibleFree: visibleHalls.filter(h => h.tileState === 'free').length,
    visibleMaint: visibleHalls.filter(h => h.tileState === 'maintenance').length
  };
}

function renderDashboardFloor(vm) {
  const ro = isUserAdminOrPrincipalReadOnly();
  const fl = computeFloorSnapshot(vm);
  const sel = fl.selectedHall;
  const scrubPct = vm.toPct(fl.scrubMin);
  const firstUncov = vm.uncoveredSlots[0] || null;
  const otherNeedsCount = vm.uncoveredSlots.length + vm.unmarkedAlerts.length + vm.visibleBoardErrors.length;
  const topCand = fl.candidates[0] || null;

  return `
    <div class="tt-dash-floor-grid">
      <div class="tt-dash-floor-left">
        <section class="tt-dash-card">
          <div class="tt-dash-floor-hd">
            <div class="tt-dash-card-title-grp">
              <span class="tt-dash-card-ico"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 21v-6h6v6"/></svg></span>
              <div>
                <h2>Halls</h2>
                <p id="tt-floor-sub">${esc(state.floorBlock || 'Block')} &middot; ${esc(dashFloorLabel(Number(state.floorLevel || 0)))} floor &middot; at ${esc(fl.scrubStr)}</p>
              </div>
            </div>
            <div class="tt-dash-floor-filters">
              <div class="tt-dash-pill-grp" role="group" aria-label="Campus blocks">
                ${fl.blocks.map(b => `<button type="button" class="tt-dash-fbtn ${state.floorBlock === b ? 'is-active' : ''}" data-floor-block="${esc(b)}">${esc(b)}</button>`).join('')}
              </div>
              <div class="tt-dash-pill-grp" role="group" aria-label="Building floors">
                ${fl.floors.map(fn => `<button type="button" class="tt-dash-fbtn ${String(state.floorLevel) === String(fn) ? 'is-active' : ''}" data-floor-level="${fn}">${esc(dashFloorLabel(fn))}</button>`).join('')}
              </div>
            </div>
          </div>

          <div class="tt-dash-halls-grid" id="tt-floor-halls-grid">
            ${fl.visibleHalls.length ? fl.visibleHalls.map(h => {
              const isSel = sel && sel.hallNo === h.hallNo;
              const topTag = h.tileState === 'maintenance' ? 'Out' : (h.tileState === 'lab' ? 'Lab' : (h.tileState === 'inuse' ? 'In use' : 'Free'));
              const bottomTxt = h.tileState === 'maintenance'
                ? 'Maintenance'
                : (h.occ ? [h.occ.className, h.occ.subject].join(' · ') : `Free · ${h.capacity} seats`);
              return `
                <button type="button" class="tt-dash-hall-tile is-${h.tileState} ${isSel ? 'is-selected' : ''}" data-select-hall="${esc(h.hallNo)}">
                  <div class="tt-dash-hall-top">
                    <strong>${esc(h.hallNo)}</strong>
                    <span>${esc(topTag)}</span>
                  </div>
                  <div class="tt-dash-hall-bot">${esc(bottomTxt)}</div>
                </button>`;
            }).join('') : '<div class="tt-dash-empty">No halls configured for this block and floor.</div>'}
          </div>

          <div class="tt-dash-floor-ft">
            <div class="tt-dash-floor-counts">
              <span><b>${fl.visibleInUse}</b> in use</span>
              <span><b>${fl.visibleFree}</b> free</span>
              <span><b>${fl.visibleMaint}</b> in maintenance</span>
            </div>
            <span class="tt-dash-rail-meta">Click a hall to see its day</span>
          </div>
        </section>

        <section class="tt-dash-card">
          <div class="tt-dash-card-hd">
            <div class="tt-dash-card-title-grp">
              <span class="tt-dash-card-ico"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></span>
              <div>
                <h2>Time</h2>
                <p>Drag the thread to see the halls at another time</p>
              </div>
            </div>
            <div class="tt-dash-time-ctrls">
              <button type="button" class="tt-dash-btn-out" id="tt-floor-now-btn" ${fl.isNow ? 'disabled' : ''}>Back to now</button>
              <button type="button" class="tt-dash-step-btn" id="tt-floor-prev-btn" aria-label="Previous period"><svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button>
              <button type="button" class="tt-dash-step-btn" id="tt-floor-next-btn" aria-label="Next period"><svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>
            </div>
          </div>

          <div class="tt-dash-scrubber-wrap">
            <div class="tt-dash-scrub-axis">
              <div class="tt-dash-scrub-lblcol"></div>
              <div class="tt-dash-scrub-trackcol">
                ${vm.hours.map(h => `<span class="tt-dash-hr tt-dash-mono" style="left:${h.pct}%;">${esc(h.label)}</span>`).join('')}
              </div>
            </div>
            <div class="tt-dash-scrub-body" id="tt-floor-scrub-area">
              <div class="tt-dash-scrub-needle-layer">
                <div class="tt-dash-scrub-lblcol"></div>
                <div class="tt-dash-scrub-trackcol" id="tt-floor-scrub-track">
                  <span class="tt-dash-scrub-knob" style="left:${scrubPct}%;" title="${esc(fl.scrubStr)}"></span>
                  <span class="tt-dash-scrub-needle" style="left:${scrubPct}%;"></span>
                </div>
              </div>
              ${vm.sets.map(s => `
                <div class="tt-dash-scrub-row">
                  <div class="tt-dash-scrub-lblcol">${esc(s.shortName)}</div>
                  <div class="tt-dash-scrub-bars">
                    ${s.teachingPeriods.map(p => {
                      const active = fl.scrubMin >= p.startMin && fl.scrubMin < p.endMin;
                      const past = p.endMin <= fl.scrubMin;
                      return `<span class="tt-dash-sbar ${active ? 'is-now' : (past ? 'is-past' : '')}" style="left:${vm.toPct(p.startMin)}%;width:calc(${Math.max(1.5, vm.toPct(p.endMin) - vm.toPct(p.startMin))}% - 2px);" title="${esc(p.label)} (${esc(p.start)}–${esc(p.end)})"></span>`;
                    }).join('')}
                  </div>
                </div>`).join('')}
            </div>
          </div>
        </section>
      </div>

      <aside class="tt-dash-floor-rail" id="tt-floor-inspector">
        <section class="tt-dash-card">
          ${sel ? `
            <div class="tt-dash-insp-eyebrow">SELECTED HALL</div>
            <div class="tt-dash-insp-head">
              <h2>${esc(sel.hallNo)}</h2>
              <span class="tt-dash-insp-status is-${sel.tileState}">${sel.tileState === 'maintenance' ? 'Maintenance' : (sel.tileState === 'free' ? 'Free' : 'In use')}</span>
            </div>
            <div class="tt-dash-insp-sub">${esc(sel.block)} &middot; ${esc(sel.floorLabel)} floor &middot; ${sel.capacity} seats</div>

            ${sel.tileState === 'maintenance' ? `
              <div class="tt-dash-insp-warn">
                <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 7a4 4 0 1 1 3 3l-9 9a2 2 0 0 1-3-3z"/></svg>
                <span>${esc(sel.statusReason || 'Scheduled maintenance')}. <b>${sel.sched.length} slot${sel.sched.length === 1 ? '' : 's'} today</b> ${sel.sched.length === 1 ? 'is' : 'are'} in this hall.</span>
              </div>
              <div class="tt-dash-insp-sec">SLOTS AT RISK</div>
              <div class="tt-dash-risk-list">
                ${sel.sched.length ? sel.sched.map(rs => `
                  <div class="tt-dash-risk-row">
                    <span class="tt-dash-mono">${esc(rs.time)}</span>
                    <b>${esc(rs.className)} &middot; ${esc(rs.subject)} &middot; ${esc(rs.period)}</b>
                  </div>`).join('') : '<div class="tt-dash-rail-note">No classes scheduled in this hall today.</div>'}
              </div>
              ${fl.candidates.length ? `
                <div class="tt-dash-insp-sec">MOVE THEM TO</div>
                <div class="tt-dash-move-list">
                  ${fl.candidates.map((c, idx) => `
                    <button type="button" class="tt-dash-move-card ${idx === 0 ? 'is-best' : ''}" data-pick-move-hall="${esc(c.hallNo)}">
                      <span class="tt-dash-move-hall">${esc(c.hallNo)}</span>
                      <div class="tt-dash-move-info">
                        <b>${c.allFree ? `Free for all ${c.totalRisk}` : `Free for ${c.freeCount} of ${c.totalRisk}`}</b>
                        <span>${esc(c.hint)}</span>
                      </div>
                      ${c.bestFit ? '<span class="tt-dash-best-pill">Best fit</span>' : ''}
                    </button>`).join('')}
                </div>
                ${!ro && topCand ? `
                  <div class="tt-dash-insp-actions">
                    <button type="button" class="tt-dash-btn-pri is-wide" id="tt-floor-reassign-all-btn" data-from-hall="${esc(sel.hallNo)}" data-to-hall="${esc(topCand.hallNo)}">Reassign all ${sel.sched.length} to ${esc(topCand.hallNo)}</button>
                    <button type="button" class="tt-dash-btn-out" id="tt-floor-per-slot-btn" data-hall-no="${esc(topCand.hallNo)}">Per slot</button>
                  </div>` : ''}
              ` : ''}
            ` : `
              <div class="tt-dash-insp-sec">TODAY'S SCHEDULE</div>
              <div class="tt-dash-risk-list">
                ${sel.sched.length ? sel.sched.map(rs => `
                  <div class="tt-dash-risk-row ${fl.scrubMin >= rs.startMin && fl.scrubMin < rs.endMin ? 'is-active' : ''}">
                    <span>${esc(rs.time)}</span>
                    <b>${esc(rs.className)} &middot; ${esc(rs.subject)} &middot; ${esc(rs.period)}</b>
                  </div>`).join('') : '<div class="tt-dash-rail-note">No sessions scheduled in this hall today.</div>'}
              </div>
              ${!ro ? `
                <div class="tt-dash-insp-actions">
                  <button type="button" class="tt-dash-btn-pri is-wide" id="tt-floor-assign-here-btn" data-hall-no="${esc(sel.hallNo)}">Assign class to ${esc(sel.hallNo)}</button>
                </div>` : ''}
            `}
          ` : '<div class="tt-dash-rail-note">Select a hall tile to inspect its schedule.</div>'}
        </section>

        <section class="tt-dash-card">
          <div class="tt-dash-card-hd is-compact">
            <h2>Also needs you</h2>
            <span class="tt-dash-cnt ${otherNeedsCount ? 'is-alert' : ''}">${otherNeedsCount}</span>
          </div>
          <div class="tt-dash-also-list">
            <div class="tt-dash-also-row">
              <span class="tt-dash-bdot ${vm.uncoveredSlots.length ? 'is-alert' : ''}"></span>
              <div><b>${vm.uncoveredSlots.length} periods have no teacher</b><span>${vm.uncoveredSlots[0] ? `${esc(vm.uncoveredSlots[0].className)} P${esc(vm.uncoveredSlots[0].period)}` : 'All covered'}</span></div>
              ${!ro ? `<button type="button" class="tt-dash-pill-btn is-out ${firstUncov ? 'btn-open-sub-finder' : 'btn-expand-panel'}" ${firstUncov ? `data-class-id="${esc(firstUncov.classId)}" data-period="P${esc(firstUncov.period)}" data-day="${esc(vm.d.currentDay)}" data-teacher="${esc(firstUncov.teacher)}" data-subject="${esc(firstUncov.subject)}"` : 'data-panel="absentCoverage"'}>Open</button>` : ''}
            </div>
            <div class="tt-dash-also-row">
              <span class="tt-dash-bdot ${vm.unmarkedAlerts.length ? 'is-alert' : ''}"></span>
              <div><b>${vm.unmarkedAlerts.length} attendance sheets overdue</b><span>${vm.unmarkedAlerts[0] ? `Oldest ${vm.unmarkedAlerts[0].endedMinutesAgo} min` : 'Up to date'}</span></div>
              <button type="button" class="tt-dash-pill-btn is-out" id="dash-nudge-all-btn" ${vm.unmarkedAlerts.length ? '' : 'disabled'}>Nudge</button>
            </div>
            <div class="tt-dash-also-row">
              <span class="tt-dash-bdot ${vm.visibleBoardErrors.length ? 'is-alert' : ''}"></span>
              <div><b>${vm.visibleBoardErrors.length ? 'Smart board offline' : 'Smart boards online'}</b><span>${vm.visibleBoardErrors[0] ? esc(vm.visibleBoardErrors[0].roomHallNo || vm.visibleBoardErrors[0].boardName) : 'All healthy'}</span></div>
              <button type="button" class="tt-dash-pill-btn is-out btn-expand-panel" data-panel="boardErrors">Log</button>
            </div>
          </div>
        </section>
      </aside>
    </div>`;
}

function timetableCockpitView() {
  if (state.view !== 'dashboard') {
    return '';
  }
  if (state.loadingDashboard && !state.dashboardData) {
    return `<div class="tt-dash-wrap" style="text-align:center;padding:80px 20px;">
      <div style="font-size:32px;margin-bottom:12px;"><re-icon icon="bolt"></re-icon></div>
      <h2 style="color:var(--gD,#1b5e20);margin:0 0 8px 0;">Loading Academic Operations Dashboard…</h2>
      <p style="color:var(--tmu,#5a7a5a);font-size:13px;margin:0;">Aggregating live schedules, attendance records, room telemetry, and disruptions</p>
    </div>`;
  }

  const d = state.dashboardData || {
    serverTime: new Date().toISOString(),
    currentTimeStr: '10:00',
    currentDay: 'Monday',
    targetDate: state.dashboardDate,
    currentPeriod: null,
    nextPeriod: null,
    disruptions: { cancelledCount: 0, substitutedCount: 0, roomChangedCount: 0, uncoveredCount: 0, slotsAtRiskCount: 0, uncoveredSlots: [] },
    liveGrid: { classes: [] },
    absentCoverage: [],
    unmarkedAlerts: [],
    roomsMap: { freeNow: [], occupiedNow: [], maintenance: [] },
    smartBoardErrors: [],
    eventTicker: []
  };

  const vm = buildDashboardCockpitModel(d);
  const activeTab = state.dashboardTab || 'desk';
  let bodyHtml = '';
  if (activeTab === 'brief') bodyHtml = renderDashboardBrief(vm);
  else if (activeTab === 'floor') bodyHtml = renderDashboardFloor(vm);
  else bodyHtml = renderDashboardDesk(vm);

  return `
    <div class="tt-dash-wrap">
      ${renderDashboardHeader(vm)}
      ${bodyHtml}
    </div>`;
}

function renderCockpitCalendarWidget() {
  const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const yr = state.cockpitCalYear || new Date().getFullYear();
  const mth = state.cockpitCalMonth !== undefined ? state.cockpitCalMonth : new Date().getMonth();

  const firstDay = new Date(yr, mth, 1).getDay(); // Sun=0, Mon=1
  const daysInMonth = new Date(yr, mth + 1, 0).getDate();
  const todayIso = todayIST();
  const selectedIso = state.dashboardDate || todayIso;

  // Monday-based offset (Mon=0, Tue=1, ..., Sun=6)
  const offset = (firstDay + 6) % 7;

  let daysHtml = '';
  // Empty padding cells
  for (let i = 0; i < offset; i++) {
    daysHtml += `<div class="tt-cal-day" style="opacity:0.15;cursor:default;"></div>`;
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const isoDate = `${yr}-${String(mth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const isToday = isoDate === todayIso;
    const isSelected = isoDate === selectedIso;
    daysHtml += `
      <div class="tt-cal-day ${isToday ? 'today' : ''} ${isSelected ? 'selected' : ''} btn-cockpit-cal-date" data-date="${isoDate}">
        ${d}
      </div>
    `;
  }

  return `
    <div class="tt-cal-container">
      <div class="tt-cal-head">
        <button type="button" class="tt-cockpit-action-btn" id="btn-cockpit-cal-prev">« Prev</button>
        <div class="tt-cal-title">${monthNames[mth]} ${yr}</div>
        <button type="button" class="tt-cockpit-action-btn" id="btn-cockpit-cal-next">Next »</button>
      </div>
      <div class="tt-cal-grid">
        <div class="tt-cal-dow">Mo</div>
        <div class="tt-cal-dow">Tu</div>
        <div class="tt-cal-dow">We</div>
        <div class="tt-cal-dow">Th</div>
        <div class="tt-cal-dow">Fr</div>
        <div class="tt-cal-dow">Sa</div>
        <div class="tt-cal-dow">Su</div>
        ${daysHtml}
      </div>
      <div style="font-size:11px;color:var(--tmu,#5a7a5a);text-align:center;margin-top:10px;">
        Selected: <b>${selectedIso}</b> • Click any date to view historical or future timetable state
      </div>
    </div>
  `;
}

/**
 * Special Module Popup Window: Live Class Status Matrix & Period Intelligence
 * High-density command matrix modal with real-time filters, KPI bar, slot inspection, and period focus.
 */
function openLiveGridModal(d) {
  d = d || state.dashboardData || {
    liveGrid: { classes: [] },
    currentPeriod: null
  };
  const classes = d.liveGrid?.classes || [];
  const curPeriod = d.currentPeriod;
  const curPCode = curPeriod ? (curPeriod.code || `P${curPeriod.number}`) : null;

  // Clean any previous instance
  const existing = document.getElementById('tt-cockpit-detail-modal');
  if (existing) existing.remove();

  const periodsList = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9'];

  // Global slot metrics
  let totalSlots = 0;
  let markedCount = 0;
  let unmarkedCount = 0;
  let substitutedCount = 0;
  let cancelledCount = 0;
  let labCount = 0;

  classes.forEach(c => {
    periodsList.forEach(pCode => {
      const s = c.periods ? c.periods[pCode] : null;
      if (s && s.status !== 'free' && s.subject && s.subject !== 'Free') {
        totalSlots++;
        if (s.status === 'marked' || s.isMarked) markedCount++;
        else if (s.status === 'unmarked') unmarkedCount++;
        else if (s.status === 'substituted') substitutedCount++;
        else if (s.status === 'cancelled') cancelledCount++;
        if (s.isLab) labCount++;
      }
    });
  });

  const markedPct = totalSlots > 0 ? Math.round((markedCount / totalSlots) * 100) : 100;

  // Modal active state
  let activePeriod = 'all';
  let activeStatus = 'all';
  let searchQuery = '';
  let viewMode = 'matrix'; // 'matrix' or 'cards'

  const modal = document.createElement('div');
  modal.id = 'tt-cockpit-detail-modal';
  modal.className = 'modal-bg open';
  modal.style.display = 'flex';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');

  modal.innerHTML = `
    <div class="modal modal-cockpit-window" id="tt-live-grid-modal-card">
      <div class="modal-hd">
        <div>
          <span class="modal-eyebrow">ACADEMIC OPERATIONS COMMAND MATRIX</span>
          <h2 class="modal-title" style="display:flex;align-items:center;gap:8px;">
            <re-icon icon="grid" size="20"></re-icon> Live Class Status Matrix &amp; Period Intelligence
          </h2>
          <div class="modal-sub">
            Real-time schedule tracking, teacher attendance verification, substitute coverage, and room allocations across periods P1–P9.
          </div>
        </div>
        <button type="button" class="modal-close" id="btn-close-live-grid-modal" aria-label="Close dialog">
          <re-icon icon="x" size="18"></re-icon>
        </button>
      </div>

      <div class="modal-body">
        <!-- Top KPI Intelligence Bar -->
        <div class="tt-modal-kpi-bar">
          <div class="tt-modal-kpi-chip highlight">
            <span class="tt-modal-kpi-val">
              ${curPeriod ? `${esc(curPeriod.label || curPeriod.code)} • ${curPeriod.timeRemainingMinutes}m left` : 'Outside Timetable Hours'}
            </span>
            <span class="tt-modal-kpi-lbl">Current Active Period</span>
          </div>
          <div class="tt-modal-kpi-chip">
            <span class="tt-modal-kpi-val">${classes.length} Classes</span>
            <span class="tt-modal-kpi-lbl">Tracked Cohorts</span>
          </div>
          <div class="tt-modal-kpi-chip highlight">
            <span class="tt-modal-kpi-val" style="color:#1b5e20;">${markedCount} Marked (${markedPct}%)</span>
            <span class="tt-modal-kpi-lbl">Verified Attendance</span>
          </div>
          <div class="tt-modal-kpi-chip ${unmarkedCount > 0 ? 'warn' : ''}">
            <span class="tt-modal-kpi-val" style="color:${unmarkedCount > 0 ? '#b45309' : '#1a2e1a'};">${unmarkedCount} Pending</span>
            <span class="tt-modal-kpi-lbl">Unmarked / Running</span>
          </div>
          <div class="tt-modal-kpi-chip ${substitutedCount > 0 ? 'purple' : ''}">
            <span class="tt-modal-kpi-val" style="color:${substitutedCount > 0 ? '#7e22ce' : '#1a2e1a'};">${substitutedCount} Active</span>
            <span class="tt-modal-kpi-lbl">Substitutions</span>
          </div>
          <div class="tt-modal-kpi-chip ${cancelledCount > 0 ? 'danger' : ''}">
            <span class="tt-modal-kpi-val" style="color:${cancelledCount > 0 ? '#dc2626' : '#1a2e1a'};">${cancelledCount} Cancelled</span>
            <span class="tt-modal-kpi-lbl">Disruptions</span>
          </div>
        </div>

        <!-- Filter & Control Toolbar -->
        <div class="tt-modal-toolbar">
          <div class="tt-modal-search-box">
            <re-icon icon="search" size="14" style="color:var(--tmu,#5a7a5a);"></re-icon>
            <input type="text" id="tt-modal-search-input" placeholder="Search class, subject, teacher, room..." autocomplete="off">
          </div>

          <div class="tt-modal-period-pills" id="tt-modal-period-pills-wrap">
            <button type="button" class="tt-modal-period-pill active" data-period="all">All Periods (P1–P9)</button>
            ${periodsList.map(pCode => {
              const isLive = curPeriod && curPeriod.code === pCode;
              return `<button type="button" class="tt-modal-period-pill" data-period="${pCode}">${pCode}${isLive ? ' • LIVE' : ''}</button>`;
            }).join('')}
          </div>

          <div style="display:flex;align-items:center;gap:8px;">
            <select class="fc2" id="tt-modal-status-select" style="font-size:11.5px;padding:5px 8px;border-radius:8px;">
              <option value="all">All Statuses</option>
              <option value="marked">Marked Only</option>
              <option value="unmarked">Pending / Unmarked</option>
              <option value="substituted">Substituted</option>
              <option value="cancelled">Cancelled</option>
              <option value="lab">Laboratory</option>
              <option value="free">Free / Open</option>
            </select>

            <div class="tt-modal-view-toggle">
              <button type="button" class="tt-modal-view-btn active" id="btn-view-matrix" title="Matrix View"><re-icon icon="table" size="13"></re-icon> Matrix</button>
              <button type="button" class="tt-modal-view-btn" id="btn-view-cards" title="Period Detail Cards"><re-icon icon="grid" size="13"></re-icon> Cards</button>
            </div>
          </div>
        </div>

        <!-- Legend -->
        <div class="tt-live-grid-legend" style="margin-top:-4px;padding:2px 0;">
          <span class="tt-legend-item"><span class="tt-legend-dot" style="background:#1b5e20;"></span> <span class="status-dot green"></span> Marked</span>
          <span class="tt-legend-item"><span class="tt-legend-dot" style="background:#d97706;"></span> <span class="status-dot amber"></span> Running / Unmarked</span>
          <span class="tt-legend-item"><span class="tt-legend-dot" style="background:#7e22ce;"></span> <span class="status-dot purple"></span> Substituted</span>
          <span class="tt-legend-item"><span class="tt-legend-dot" style="background:#dc2626;"></span> <span class="status-dot red"></span> Cancelled</span>
          <span class="tt-legend-item"><span class="tt-legend-dot" style="background:#2563eb;"></span> <span class="status-dot blue"></span> Laboratory</span>
          <span class="tt-legend-item"><span class="tt-legend-dot" style="background:#9ca3af;"></span> <span class="status-dot gray"></span> Free / Upcoming</span>
        </div>

        <div id="tt-modal-content-container" style="flex:1;overflow-y:auto;min-height:220px;"></div>
      </div>

      <div class="modal-ft">
        <div style="font-size:11.5px;color:var(--tmu,#5a7a5a);display:flex;align-items:center;gap:6px;">
          <span class="status-dot green"></span> Live telemetry synced with Smart Board terminals &amp; biometric logs.
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <button type="button" class="btn-out" id="btn-modal-refresh-data"><re-icon icon="rotate-cw" size="13"></re-icon> Refresh Live</button>
          <button type="button" class="btn-out" id="btn-modal-jump-matrix"><re-icon icon="calendar" size="13"></re-icon> Open Matrix Editor</button>
          <button type="button" class="btn-pri" id="btn-modal-close-ft">Close</button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  function renderModalBody() {
    const container = modal.querySelector('#tt-modal-content-container');
    if (!container) return;

    const q = (searchQuery || '').trim().toLowerCase();

    // Filter classes matching query
    const filteredClasses = classes.filter(cls => {
      if (!q) return true;
      if ((cls.className || '').toLowerCase().includes(q)) return true;
      if ((cls.deptCode || '').toLowerCase().includes(q)) return true;
      // Check any slot
      return Object.values(cls.periods || {}).some(s =>
        (s.subject || '').toLowerCase().includes(q) ||
        (s.teacher || '').toLowerCase().includes(q) ||
        (s.substituteTeacher || '').toLowerCase().includes(q) ||
        (s.room || '').toLowerCase().includes(q)
      );
    });

    if (viewMode === 'cards') {
      const targetPCode = activePeriod !== 'all' ? activePeriod : (curPCode || 'P1');
      container.innerHTML = `
        <div style="margin-bottom:10px;font-size:12.5px;font-weight:700;color:var(--td,#1a2e1a);display:flex;align-items:center;justify-content:space-between;">
          <span>Detailed Breakdown for Period <b>${targetPCode}</b></span>
          <span style="font-size:11.5px;font-weight:normal;color:var(--tmu,#5a7a5a);">${filteredClasses.length} Cohort(s)</span>
        </div>
        ${filteredClasses.length === 0 ? `
          <div style="padding:40px;text-align:center;color:var(--tmu,#5a7a5a);">No matching classes found for the selected criteria.</div>
        ` : `
          <div class="tt-focus-cards-grid">
            ${filteredClasses.map(cls => {
              const slot = (cls.periods && cls.periods[targetPCode]) || { status: 'free', subject: 'Free' };
              const pillClass = `status-pill-${slot.status || 'free'}`;
              const isCombined = Boolean(slot.isCombined || slot.type === 'Combined' || (Array.isArray(slot.combinedWith) && slot.combinedWith.length > 0));
              const combList = Array.isArray(slot.combinedWith) ? slot.combinedWith : [];
              const combListStr = combList.join(', ');
              return `
                <div class="tt-focus-card">
                  <div class="tt-focus-card-hd">
                    <div>
                      <div class="tt-focus-card-class">${esc(cls.className)}</div>
                      <div style="font-size:11px;color:var(--tmu,#5a7a5a);">${esc(cls.deptCode || cls.deptName || '')}</div>
                    </div>
                    <div style="display:flex;align-items:center;gap:4px;">
                      ${isCombined ? `<span class="pill comb" style="font-size:10px;padding:2px 6px;background:#ede9fe;color:#6d28d9;border:1px solid #ddd6fe;font-weight:700;">Comb</span>` : ''}
                      <span class="tt-slot-cell-pill ${pillClass} ${isCombined ? 'is-combined' : ''}" style="min-width:auto;cursor:default;">
                        ${slot.status === 'marked' ? '● Marked' : (slot.status === 'unmarked' ? '● Pending' : (slot.status === 'substituted' ? '● Substituted' : (slot.status === 'cancelled' ? '● Cancelled' : (slot.isLab ? '● Lab' : '● Free'))))}
                      </span>
                    </div>
                  </div>

                  <div class="tt-focus-card-meta">
                    <div>
                      <div style="font-size:10px;font-weight:700;color:var(--tmu,#5a7a5a);">COURSE / SUBJECT</div>
                      <div style="font-weight:700;color:var(--td,#1a2e1a);">${esc(formatSubjectDisplay(slot.subject) || slot.subject || 'Free Period')}</div>
                    </div>
                    <div>
                      <div style="font-size:10px;font-weight:700;color:var(--tmu,#5a7a5a);">ROOM ALLOCATION</div>
                      <div style="font-weight:600;">${slot.room ? esc(slot.room) : 'Unassigned'}</div>
                    </div>
                    <div style="grid-column:1/-1;">
                      <div style="font-size:10px;font-weight:700;color:var(--tmu,#5a7a5a);">INSTRUCTOR &amp; COVERAGE</div>
                      <div style="font-weight:600;">
                        ${slot.substituteTeacher ? `
                          <span style="color:#1e3a8a;">${esc(slot.teacher || slot.substituteTeacher)}</span>
                          <span class="pill pri" style="font-size:10px;margin-left:4px;" title="Original instructor: ${esc(slot.originalTeacher || 'Faculty')}">Sub for ${esc(slot.originalTeacher || 'Faculty')}</span>
                        ` : (slot.teacher ? esc(slot.teacher) : 'Unassigned')}
                      </div>
                    </div>
                    ${isCombined && combListStr ? `
                    <div style="grid-column:1/-1;margin-top:2px;">
                      <div style="font-size:10px;font-weight:700;color:#6d28d9;">COMBINED WITH</div>
                      <div style="font-weight:600;font-size:11.5px;color:#4c1d95;">${esc(combListStr)}</div>
                    </div>
                    ` : ''}
                  </div>

                  <div class="tt-focus-card-ft">
                    <button type="button" class="btn-out btn-slot-inspect" data-class-id="${esc(cls.classId)}" data-class-name="${esc(cls.className)}" data-period="${esc(targetPCode)}" data-subject="${esc(slot.subject)}" data-teacher="${esc(slot.teacher)}" data-sub-teacher="${esc(slot.substituteTeacher || '')}" data-room="${esc(slot.room)}" data-status="${esc(slot.status)}" data-time="${esc(slot.time || '')}" data-is-combined="${isCombined ? 'true' : 'false'}" data-combined-with="${esc(combListStr)}" style="padding:4px 10px;font-size:11.5px;">
                      Inspect Period
                    </button>
                    <button type="button" class="btn-out btn-open-class-matrix" data-class-id="${esc(cls.classId)}" data-class-name="${esc(cls.className)}" style="padding:4px 10px;font-size:11.5px;">
                      Matrix Editor
                    </button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      `;
    } else {
      // Matrix View
      container.innerHTML = `
        <div class="tt-live-table-wrap" style="max-height:calc(88vh - 250px);">
          <table class="tt-live-table">
            <thead>
              <tr>
                <th style="text-align:left;min-width:140px;">Class / Section</th>
                ${periodsList.map(pCode => {
                  const isColActive = curPeriod && curPeriod.code === pCode;
                  const isFilterActive = activePeriod === pCode;
                  return `<th class="${isColActive ? 'col-current-period' : ''} ${isFilterActive ? 'col-filter-active' : ''}">
                    ${pCode} ${isColActive ? '<span class="pill pri" style="font-size:9px;padding:1px 5px;margin-left:2px;">LIVE</span>' : ''}
                  </th>`;
                }).join('')}
              </tr>
            </thead>
            <tbody>
              ${filteredClasses.length === 0 ? `
                <tr><td colspan="10" style="padding:30px;color:var(--tmu,#5a7a5a);">No matching classes found.</td></tr>
              ` : filteredClasses.map(cls => `
                <tr>
                  <td class="col-class-name btn-open-class-matrix" data-class-id="${esc(cls.classId)}" data-class-name="${esc(cls.className)}" title="Click to open full timetable in Editor">
                    ${esc(cls.className)}
                    <span style="font-size:10px;color:var(--tmu,#6b7280);display:block;font-weight:normal;">${esc(cls.deptCode || '')}</span>
                  </td>
                  ${periodsList.map(pCode => {
                    const slot = (cls.periods && cls.periods[pCode]) || { status: 'free', subject: 'Free' };
                    const isColActive = curPeriod && curPeriod.code === pCode;
                    const pillClass = `status-pill-${slot.status || 'free'}`;
                    const isCombined = Boolean(slot.isCombined || slot.type === 'Combined' || (Array.isArray(slot.combinedWith) && slot.combinedWith.length > 0));
                    const combList = Array.isArray(slot.combinedWith) ? slot.combinedWith : [];
                    const combListStr = combList.join(', ');
                    const combTag = isCombined ? `<span class="slot-comb-tag" title="Combined Class: ${esc(combListStr || 'Multiple sections')}">Comb</span>` : '';

                    // Check status filter
                    if (activeStatus !== 'all') {
                      if (activeStatus === 'marked' && !(slot.status === 'marked' || slot.isMarked)) return `<td class="${isColActive ? 'col-current-period' : ''}"><div style="opacity:0.25;font-size:11px;">—</div></td>`;
                      if (activeStatus === 'unmarked' && slot.status !== 'unmarked') return `<td class="${isColActive ? 'col-current-period' : ''}"><div style="opacity:0.25;font-size:11px;">—</div></td>`;
                      if (activeStatus === 'substituted' && slot.status !== 'substituted') return `<td class="${isColActive ? 'col-current-period' : ''}"><div style="opacity:0.25;font-size:11px;">—</div></td>`;
                      if (activeStatus === 'cancelled' && slot.status !== 'cancelled') return `<td class="${isColActive ? 'col-current-period' : ''}"><div style="opacity:0.25;font-size:11px;">—</div></td>`;
                      if (activeStatus === 'lab' && !slot.isLab) return `<td class="${isColActive ? 'col-current-period' : ''}"><div style="opacity:0.25;font-size:11px;">—</div></td>`;
                      if (activeStatus === 'free' && slot.status !== 'free') return `<td class="${isColActive ? 'col-current-period' : ''}"><div style="opacity:0.25;font-size:11px;">—</div></td>`;
                    }

                    return `
                      <td class="${isColActive ? 'col-current-period' : ''}">
                        <div class="tt-slot-cell-pill ${pillClass} ${isCombined ? 'is-combined' : ''} btn-slot-inspect" data-class-id="${esc(cls.classId)}" data-class-name="${esc(cls.className)}" data-period="${esc(pCode)}" data-subject="${esc(slot.subject)}" data-teacher="${esc(slot.teacher)}" data-sub-teacher="${esc(slot.substituteTeacher || '')}" data-room="${esc(slot.room)}" data-status="${esc(slot.status)}" data-time="${esc(slot.time || '')}" data-is-combined="${isCombined ? 'true' : 'false'}" data-combined-with="${esc(combListStr)}" title="Click to inspect period">
                          <div style="display:flex;align-items:center;justify-content:center;gap:3px;max-width:100%;overflow:hidden;">
                            <b style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(formatSubjectDisplay(slot.subject) || slot.subject || 'Free')}</b>
                            ${combTag}
                          </div>
                          <span style="font-size:10px;opacity:0.85;">${slot.room ? esc(slot.room) : ''}${slot.substituteTeacher ? ` (Sub)` : ''}</span>
                        </div>
                      </td>
                    `;
                  }).join('')}
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    container.querySelectorAll('.btn-slot-inspect').forEach(el => {
      el.addEventListener('click', e => {
        e.stopPropagation();
        openCockpitSlotInspector(el.dataset);
      });
    });

    // Bind class clicks inside modal content
    container.querySelectorAll('.btn-open-class-matrix').forEach(el => {
      el.addEventListener('click', e => {
        e.stopPropagation();
        modal.remove();
        const cId = el.dataset.classId;
        const cName = el.dataset.className;
        if (cName || cId) {
          state.filterSection = cName || cId;
          switchTab('grid');
        }
      });
    });
  }

  // Initial render of modal body
  renderModalBody();

  // Search input
  modal.querySelector('#tt-modal-search-input')?.addEventListener('input', e => {
    searchQuery = e.target.value;
    renderModalBody();
  });

  // Period pills
  modal.querySelectorAll('.tt-modal-period-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      modal.querySelectorAll('.tt-modal-period-pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      activePeriod = btn.dataset.period;
      renderModalBody();
    });
  });

  // Status select
  modal.querySelector('#tt-modal-status-select')?.addEventListener('change', e => {
    activeStatus = e.target.value;
    renderModalBody();
  });

  // View toggle
  const btnMatrix = modal.querySelector('#btn-view-matrix');
  const btnCards = modal.querySelector('#btn-view-cards');

  btnMatrix?.addEventListener('click', () => {
    viewMode = 'matrix';
    btnMatrix.classList.add('active');
    btnCards.classList.remove('active');
    renderModalBody();
  });

  btnCards?.addEventListener('click', () => {
    viewMode = 'cards';
    btnCards.classList.add('active');
    btnMatrix.classList.remove('active');
    renderModalBody();
  });

  // Refresh live data
  modal.querySelector('#btn-modal-refresh-data')?.addEventListener('click', async () => {
    const btn = modal.querySelector('#btn-modal-refresh-data');
    if (btn) btn.innerHTML = '<re-icon icon="rotate-cw" size="13"></re-icon> Refreshing..';
    await loadDashboardCockpit();
    openLiveGridModal(state.dashboardData);
    notify('Live Grid matrix updated.', 'success');
  });

  // Jump to Matrix Editor
  modal.querySelector('#btn-modal-jump-matrix')?.addEventListener('click', () => {
    modal.remove();
    switchTab('grid');
  });

  // Close handlers
  function closeModalWindow() {
    modal.remove();
    document.removeEventListener('keydown', handleEsc);
  }

  function handleEsc(e) {
    if (e.key === 'Escape') {
      const topInspector = document.getElementById('tt-slot-inspector-modal');
      if (topInspector) return; // let slot inspector handle it first
      closeModalWindow();
    }
  }

  modal.querySelector('#btn-close-live-grid-modal')?.addEventListener('click', closeModalWindow);
  modal.querySelector('#btn-modal-close-ft')?.addEventListener('click', closeModalWindow);

  modal.addEventListener('click', e => {
    if (e.target === modal) closeModalWindow();
  });

  document.addEventListener('keydown', handleEsc);
}

/**
 * Special Module Popup Window for other Cockpit Panels
 * (Disruptions, Absent Coverage, Unmarked Alerts, Room Telemetry, Smart Board Errors, Audit Stream, Calendar)
 */
function openCockpitPanelModal(panelKey, d) {
  if (panelKey === 'unmarkedAlerts' && !canViewUnmarkedAlerts()) {
    if (typeof notify === 'function') notify('Unmarked-Attendance Alerts are restricted to Controller views only.', 'warn');
    return;
  }

  d = d || state.dashboardData || {};
  const curPeriod = d.currentPeriod;

  const existing = document.getElementById('tt-cockpit-detail-modal');
  if (existing) existing.remove();

  let eyebrow = 'ACADEMIC OPERATIONS';
  let title = 'Detailed View';
  let sub = 'Panel detailed inspection';
  let bodyHtml = '';

  if (panelKey === 'disruptions') {
    eyebrow = "TODAY'S DISRUPTIONS & AT-RISK SLOTS";
    title = 'Disruptions & Maintenance Workbench';
    sub = 'Active schedule disruptions, absent faculty periods, and maintenance room relocations.';
    bodyHtml = `
      <div class="tt-disruption-ribbon" style="margin-bottom:14px;">
        <div class="tt-disruption-stat ${d.disruptions?.uncoveredCount > 0 ? 'stat-danger' : ''}">
          <div class="tt-disruption-stat-val">${d.disruptions?.uncoveredCount || 0}</div>
          <div class="tt-disruption-stat-lbl">Uncovered Periods</div>
        </div>
        <div class="tt-disruption-stat ${d.disruptions?.slotsAtRiskCount > 0 ? 'stat-warning' : ''}">
          <div class="tt-disruption-stat-val">${d.disruptions?.slotsAtRiskCount || 0}</div>
          <div class="tt-disruption-stat-lbl">Slots At Risk (Maint.)</div>
        </div>
        <div class="tt-disruption-stat">
          <div class="tt-disruption-stat-val">${d.disruptions?.substitutedCount || 0}</div>
          <div class="tt-disruption-stat-lbl">Substituted</div>
        </div>
        <div class="tt-disruption-stat">
          <div class="tt-disruption-stat-val">${d.disruptions?.cancelledCount || 0}</div>
          <div class="tt-disruption-stat-lbl">Cancelled</div>
        </div>
        <div class="tt-disruption-stat">
          <div class="tt-disruption-stat-val">${d.disruptions?.roomChangedCount || 0}</div>
          <div class="tt-disruption-stat-lbl">Room Relocated</div>
        </div>
      </div>
      <div class="tt-disruption-items-list">
        ${(d.disruptions?.uncoveredSlots || []).length === 0 && (d.disruptions?.slotsAtRiskCount || 0) === 0 ? `
          <div style="padding:28px;text-align:center;color:var(--tmu,#5a7a5a);font-size:13px;">
            <re-icon icon="check"></re-icon> Zero uncovered periods or facility clashes today. All scheduled classes have verified instructors and available rooms.
          </div>
        ` : `
          ${(d.disruptions?.uncoveredSlots || []).map(us => `
            <div class="tt-disruption-item item-uncovered" style="margin-bottom:10px;">
              <div>
                <b>${esc(us.className || 'Class')} • Period ${esc(us.period)}</b> — ${esc(us.subject || 'Subject')}
                <div style="font-size:11.5px;color:#991b1b;margin-top:2px;">
                  <re-icon icon="siren"></re-icon> Instructor <b>${esc(us.teacher || 'Faculty')}</b> is absent. No substitute assigned yet!
                </div>
              </div>
              ${!isUserAdminOrPrincipalReadOnly() ? `<button type="button" class="btn-pri btn-open-sub-finder" data-class-id="${esc(us.classId)}" data-period="${esc(us.period)}" data-day="${esc(d.currentDay)}" data-teacher="${esc(us.teacher)}" data-subject="${esc(us.subject)}"><re-icon icon="bolt"></re-icon> Find Substitute</button>` : ''}
            </div>
          `).join('')}

          ${(d.roomsMap?.maintenance || []).filter(r => r.affectedSlots > 0).map(mr => `
            <div class="tt-disruption-item" style="border-left-color:#d97706;background:#fffbeb;margin-bottom:10px;">
              <div>
                <b>Facility ${esc(mr.hallNo)} in Maintenance</b> (${mr.affectedSlots} slots at risk)
                <div style="font-size:11.5px;color:#92400e;margin-top:2px;">Reason: ${esc(mr.statusReason || 'Scheduled repair')}</div>
              </div>
              ${!isUserAdminOrPrincipalReadOnly() ? `<button type="button" class="btn-out btn-emergency-reassign-trigger" data-room-from="${esc(mr.hallNo)}"><re-icon icon="settings"></re-icon> Reassign</button>` : ''}
            </div>
          `).join('')}
        `}
      </div>
    `;
  } else if (panelKey === 'absentCoverage') {
    eyebrow = 'FACULTY LEAVE & COVERAGE';
    title = 'Absent-Teacher Coverage Board';
    sub = 'Faculty leaves recorded for today, affected timetable periods, and candidate substitute reassignments.';
    bodyHtml = `
      <div style="display:flex;flex-direction:column;gap:12px;">
        ${(d.absentCoverage || []).length === 0 ? `
          <div style="padding:36px;text-align:center;color:var(--tmu,#5a7a5a);font-size:13px;">
            <re-icon icon="check"></re-icon> 100% faculty attendance recorded for today. No substitute reassignments needed.
          </div>
        ` : d.absentCoverage.map(ac => `
          <div class="tt-absent-item-card" style="margin-bottom:6px;">
            <div class="tt-absent-header">
              <span class="tt-absent-name">${esc(ac.teacherName)}</span>
              <span class="pill warn" style="font-size:11px;">${esc(ac.leaveType)}</span>
            </div>
            <div style="font-size:11.5px;color:var(--tmu,#6b7280);margin-bottom:8px;">
              Reason: ${esc(ac.reason || 'Leave')} • ${ac.uncoveredCount} uncovered period(s)
            </div>
            ${(ac.slots || []).map(sl => `
              <div class="tt-slot-assign-row">
                <div>
                  <b>${esc(sl.className)} (${esc(sl.period)})</b>: ${esc(sl.subject)} in ${esc(sl.room || 'Room')}
                </div>
                <div>
                  ${sl.hasSubstitute ? `
                    <span class="pill pri" style="font-size:10.5px;"><re-icon icon="check"></re-icon> Sub: ${esc(sl.substituteTeacher)}</span>
                  ` : `
                    <div class="tt-candidate-chips">
                      <span style="font-size:10.5px;color:#dc2626;font-weight:700;">Uncovered</span>
                      ${!isUserAdminOrPrincipalReadOnly() ? `${(sl.candidates || []).slice(0, 3).map(c => `
                        <button type="button" class="tt-candidate-chip btn-quick-assign-sub" data-class-id="${esc(sl.classId)}" data-class-name="${esc(sl.className)}" data-period-number="${sl.periodNumber}" data-orig-id="${esc(ac.teacherId)}" data-orig-name="${esc(ac.teacherName)}" data-sub-id="${esc(c.teacherId)}" data-sub-name="${esc(c.teacherName)}" data-subject="${esc(sl.subject)}" data-room="${esc(sl.room)}" title="1-Click Assign Substitute">
                          + ${esc(c.teacherName)}
                        </button>
                      `).join('')}
                      <button type="button" class="btn-out btn-open-sub-finder" data-class-id="${esc(sl.classId)}" data-period="${esc(sl.period)}" data-day="${esc(d.currentDay)}" data-teacher="${esc(ac.teacherName)}" data-subject="${esc(sl.subject)}" style="padding:2px 7px;font-size:10.5px;"><re-icon icon="bolt"></re-icon> Finder</button>` : ''}
                    </div>
                  `}
                </div>
              </div>
            `).join('')}
          </div>
        `).join('')}
      </div>
    `;
  } else if (panelKey === 'unmarkedAlerts') {
    eyebrow = 'ATTENDANCE MONITOR';
    title = 'Unmarked-Attendance Alerts & Teacher Nudge';
    sub = 'Concluded class periods where teacher attendance verification is overdue.';
    bodyHtml = `
      <div style="display:flex;flex-direction:column;gap:10px;">
        ${(d.unmarkedAlerts || []).length === 0 ? `
          <div style="padding:40px;text-align:center;color:var(--tmu,#5a7a5a);font-size:13px;">
            <re-icon icon="check"></re-icon> Excellent! All concluded periods have attendance submitted and verified.
          </div>
        ` : d.unmarkedAlerts.map(ua => {
          const alertKey = `${ua.classId}_${ua.periodNumber}_${ua.teacherTrackId}`;
          const isNudged = state.nudgedAlerts && state.nudgedAlerts.has(alertKey);
          return `
            <div class="tt-alert-card ${ua.isSeverelyDelayed ? 'severe' : ''}" style="margin-bottom:0;">
              <div>
                <div style="font-weight:700;color:var(--td,#1a2e1a);font-size:13.5px;">${esc(ua.className)} • ${esc(ua.periodLabel)} (${esc(ua.periodTime)})</div>
                <div style="color:var(--tmu,#6b7280);font-size:12px;margin-top:2px;">
                  <b>${esc(ua.subject)}</b> in ${esc(ua.room || 'Room')} — Faculty: <b>${esc(ua.teacherName)}</b>
                </div>
                <div style="margin-top:4px;">
                  <span class="pill ${ua.isSeverelyDelayed ? 'alert' : 'warn'}" style="font-size:11px;"><re-icon icon="alert-triangle"></re-icon> ${ua.endedMinutesAgo}m overdue</span>
                </div>
              </div>
              <div>
                <button type="button" class="tt-nudge-btn ${isNudged ? 'nudged' : ''}" data-class-name="${esc(ua.className)}" data-period="${esc(ua.period)}" data-track-id="${esc(ua.teacherTrackId)}" data-subject="${esc(ua.subject)}" data-teacher="${esc(ua.teacherName)}" data-alert-key="${alertKey}" ${isNudged ? 'disabled' : ''}>
                  ${isNudged ? '<re-icon icon="check"></re-icon> Nudged' : '<re-icon icon="bolt"></re-icon> Nudge Teacher'}
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  } else if (panelKey === 'roomsMap') {
    eyebrow = 'ROOM OCCUPANCY & TELEMETRY';
    title = `Live Room & Emergency Map (${curPeriod ? esc(curPeriod.code) : 'Current'})`;
    sub = 'Campus hall availability, occupancy, and Smart Board kiosk heartbeat monitoring.';
    bodyHtml = `
      <div style="display:flex;gap:12px;margin-bottom:12px;font-size:12px;font-weight:600;">
        <span style="color:#16a34a;"><span class="status-dot green"></span> ${(d.roomsMap?.freeNow || []).length} Free</span>
        <span style="color:#dc2626;"><span class="status-dot red"></span> ${(d.roomsMap?.occupiedNow || []).length} Occupied</span>
        <span style="color:#d97706;"><re-icon icon="settings"></re-icon> ${(d.roomsMap?.maintenance || []).length} Maintenance</span>
      </div>
      <div class="tt-room-pills-grid" style="max-height:calc(88vh - 220px);">
        ${(d.roomsMap?.freeNow || []).map(r => `
          <div class="tt-room-tile free btn-free-room-select" data-room-id="${esc(r.roomId)}" data-hall-no="${esc(r.hallNo)}" title="Click to Emergency Reassign a class here">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <b>${esc(r.hallNo)}</b>
              <span class="tt-sb-dot ${esc(r.boardStatus || 'offline')}" title="Smart Board: ${esc(r.boardStatus)}"></span>
            </div>
            <span style="color:#16a34a;font-weight:700;"><re-icon icon="check"></re-icon> Free Now</span>
            <span style="font-size:10.5px;color:var(--tmu,#6b7280);">${r.capacity} seats</span>
          </div>
        `).join('')}
        ${(d.roomsMap?.occupiedNow || []).map(r => `
          <div class="tt-room-tile occupied" title="${esc(r.className)}: ${esc(r.subject)} (${esc(r.teacher)})">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <b>${esc(r.hallNo)}</b>
              <span class="tt-sb-dot ${esc(r.boardStatus || 'offline')}" title="Smart Board: ${esc(r.boardStatus)}"></span>
            </div>
            <span style="color:#dc2626;font-weight:700;">${esc(r.className)}</span>
            <span style="font-size:10.5px;color:var(--tmu,#6b7280);">${esc(r.teacher)}</span>
          </div>
        `).join('')}
        ${(d.roomsMap?.maintenance || []).map(r => `
          <div class="tt-room-tile maintenance" title="${esc(r.statusReason)}">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <b>${esc(r.hallNo)}</b>
              <span class="tt-sb-dot ${esc(r.boardStatus || 'offline')}" title="Smart Board: ${esc(r.boardStatus)}"></span>
            </div>
            <span style="color:#d97706;font-weight:700;">Maintenance</span>
            <span style="font-size:10.5px;color:var(--tmu,#6b7280);">${r.affectedSlots} at risk</span>
          </div>
        `).join('')}
      </div>
    `;
  } else if (panelKey === 'boardErrors') {
    eyebrow = 'HARDWARE TELEMETRY DIAGNOSTICS';
    title = 'Smart Board Error Stream';
    sub = 'Active terminal connection errors, offline kiosks, and telemetry diagnostics.';
    bodyHtml = `
      <div style="display:flex;flex-direction:column;gap:8px;">
        ${(d.smartBoardErrors || []).length === 0 ? `
          <div style="padding:40px;text-align:center;color:#16a34a;font-size:13px;">
            <re-icon icon="check"></re-icon> All smart board kiosks are online and reporting healthy heartbeats.
          </div>
        ` : d.smartBoardErrors.map(sbe => `
          <div class="tt-sb-err-item" style="margin-bottom:0;">
            <div>
              <b style="color:#991b1b;font-size:13px;">${esc(sbe.roomHallNo)} • ${esc(sbe.errorCode)}</b>
              <div style="color:var(--tmu,#6b7280);font-size:11.5px;margin-top:2px;">${esc(sbe.message)}</div>
            </div>
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn-out btn-restart-board-cmd" data-board-id="${esc(sbe.boardId)}" style="padding:4px 10px;font-size:11.5px;">Restart</button>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  } else if (panelKey === 'eventTicker') {
    eyebrow = 'AUDIT INTELLIGENCE';
    title = 'Academic Operations Audit Stream';
    sub = 'Real-time timetable updates, attendance logs, and allocation modifications.';
    bodyHtml = `
      <div class="tt-ticker-list" style="max-height:calc(88vh - 220px);">
        ${(d.eventTicker || []).length === 0 ? `
          <div style="padding:30px;text-align:center;color:var(--tmu,#6b7280);font-size:13px;">No recent events logged today.</div>
        ` : d.eventTicker.map(ev => `
          <div class="tt-ticker-item">
            <span class="tt-ticker-time">${esc(ev.time)}</span>
            <div>
              <b>${esc(ev.actor)}</b>: ${esc(ev.action)}
              <div style="font-size:11.5px;color:var(--tmu,#6b7280);">${esc(ev.details)}</div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  } else if (panelKey === 'calendar') {
    eyebrow = 'CALENDAR NAVIGATOR';
    title = 'Academic Calendar Date Navigator';
    sub = 'Select any academic date to view historical or scheduled timetable state.';
    bodyHtml = renderCockpitCalendarWidget();
  }

  const modal = document.createElement('div');
  modal.id = 'tt-cockpit-detail-modal';
  modal.className = 'modal-bg open';
  modal.style.display = 'flex';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');

  modal.innerHTML = `
    <div class="modal modal-cockpit-window" style="max-width:980px;">
      <div class="modal-hd">
        <div>
          <span class="modal-eyebrow">${eyebrow}</span>
          <h2 class="modal-title">${title}</h2>
          <div class="modal-sub">${sub}</div>
        </div>
        <button type="button" class="modal-close" id="btn-close-cockpit-panel-modal" aria-label="Close dialog">
          <re-icon icon="x" size="18"></re-icon>
        </button>
      </div>
      <div class="modal-body" style="flex:1;overflow-y:auto;">
        ${bodyHtml}
      </div>
      <div class="modal-ft">
        <div style="font-size:11.5px;color:var(--tmu,#5a7a5a);">
          Muster Academic Operations Cockpit
        </div>
        <button type="button" class="btn-pri" id="btn-cockpit-panel-modal-close-ft">Close</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  function closeModal() {
    modal.remove();
    document.removeEventListener('keydown', handleEsc);
  }

  function handleEsc(e) {
    if (e.key === 'Escape') closeModal();
  }

  modal.querySelector('#btn-close-cockpit-panel-modal')?.addEventListener('click', closeModal);
  modal.querySelector('#btn-cockpit-panel-modal-close-ft')?.addEventListener('click', closeModal);
  modal.addEventListener('click', e => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener('keydown', handleEsc);

  // Bind internal buttons
  modal.querySelectorAll('.btn-quick-assign-sub').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const ds = btn.dataset;
      const assignTask = async () => {
        const res = await apiCall('POST', '/timetable/dashboard/quick-assign-substitute', {
          date: state.dashboardDate,
          periodNumber: ds.periodNumber,
          classId: ds.classId,
          className: ds.className,
          originalTeacherId: ds.origId,
          originalTeacherName: ds.origName,
          substituteTeacherId: ds.subId,
          substituteTeacherName: ds.subName,
          subject: ds.subject,
          room: ds.room
        });
        if (!res || !res.ok) throw new Error('Failed to assign substitute');
        await loadDashboardCockpit();
        openCockpitPanelModal(panelKey, state.dashboardData);
      };
      try {
        if (typeof withBtn === 'function') {
          await withBtn(btn, { busy: 'Assigning…', done: 'Assigned' }, assignTask);
        } else {
          await assignTask();
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Unable to assign the substitute right now. Please try again in a moment.', 'error');
      }
    });
  });

  modal.querySelectorAll('.tt-nudge-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const ds = btn.dataset;
      const nudgeTask = async () => {
        const res = await apiCall('POST', '/timetable/dashboard/nudge-attendance', {
          className: ds.className,
          period: ds.period,
          teacherTrackId: ds.trackId,
          subject: ds.subject,
          teacherName: ds.teacher
        });
        if (!res || !res.ok) throw new Error('Failed to send alert');
        if (ds.alertKey) state.nudgedAlerts.add(ds.alertKey);
      };
      try {
        if (typeof withBtn === 'function') {
          await withBtn(btn, {
            busy: 'Nudging…',
            done: 'Nudged',
            onDone: () => {
              btn.innerHTML = '<re-icon icon="check"></re-icon> Nudged';
              btn.classList.add('nudged');
            }
          }, nudgeTask);
        } else {
          await nudgeTask();
          btn.innerHTML = '<re-icon icon="check"></re-icon> Nudged';
          btn.classList.add('nudged');
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t send the attendance reminder. Please try again.', 'error');
      }
    });
  });

  modal.querySelectorAll('.btn-open-sub-finder').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const ds = btn.dataset;
      if (typeof openSubstituteFinderModal === 'function') {
        openSubstituteFinderModal({
          classId: ds.classId,
          section: ds.classId,
          day: ds.day || 'Monday',
          period: ds.period || 'P1',
          teacher: ds.teacher,
          subject: ds.subject
        }, { day: ds.day || 'Monday', period: ds.period || 'P1' });
      }
    });
  });

  modal.querySelectorAll('.btn-free-room-select').forEach(el => {
    el.addEventListener('click', e => {
      e.stopPropagation();
      const hallNo = el.dataset.hallNo;
      if (hallNo) openEmergencyRoomReassignModal(hallNo);
    });
  });
}

function rerenderDashboardCockpit() {
  const fp = document.getElementById('tt-full-page-container');
  if (fp && state.view === 'dashboard') {
    fp.innerHTML = timetableCockpitView();
    bindDashboardCockpit();
  }
}

function bindDashboardCockpit() {
  startCockpitPolling();

  // Mode switchers: Desk / Brief / Floor
  document.querySelectorAll('[data-dash-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.dashTab;
      if (!next || next === state.dashboardTab) return;
      state.dashboardTab = next;
      rerenderDashboardCockpit();
    });
  });

  // Draft preview -> Switch to Live
  $('#dash-switch-prod-btn')?.addEventListener('click', () => {
    if (typeof switchEnv === 'function') switchEnv('production');
  });

  // Date picker change
  $('#cockpit-date-picker')?.addEventListener('change', async e => {
    state.dashboardDate = e.target.value;
    setLiveSyncStatus('loading', 'Loading..');
    await loadDashboardCockpit(true);
    rerenderDashboardCockpit();
    setLiveSyncStatus('saved', 'Saved');
  });

  // Today button
  $('#cockpit-today-btn')?.addEventListener('click', async () => {
    state.dashboardDate = todayIST();
    setLiveSyncStatus('loading', 'Loading..');
    await loadDashboardCockpit(true);
    rerenderDashboardCockpit();
    setLiveSyncStatus('saved', 'Saved');
  });

  // Department selector change
  $('#cockpit-dept-select')?.addEventListener('change', async e => {
    state.dashboardDeptFilter = e.target.value;
    setLiveSyncStatus('loading', 'Loading..');
    await loadDashboardCockpit(true);
    rerenderDashboardCockpit();
    setLiveSyncStatus('saved', 'Saved');
  });

  // Refresh button
  $('#cockpit-refresh-btn')?.addEventListener('click', async () => {
    setLiveSyncStatus('loading', 'Refreshing..');
    await loadDashboardCockpit(true);
    rerenderDashboardCockpit();
    notify('Dashboard data refreshed.', 'success');
    setLiveSyncStatus('saved', 'Saved');
  });

  // Nudge all overdue sheets
  $('#dash-nudge-all-btn')?.addEventListener('click', async () => {
    const btn = $('#dash-nudge-all-btn');
    const alerts = (state.dashboardData?.unmarkedAlerts || []).filter(ua => {
      const key = [ua.className, ua.period].join('_');
      return !state.nudgedAlerts?.has(key);
    });
    if (!alerts.length) {
      notify('All overdue sheets have already been nudged.', 'info');
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = 'Nudging..'; }
    let sent = 0;
    for (const ua of alerts) {
      try {
        const res = await apiCall('POST', '/timetable/dashboard/nudge-attendance', {
          className: ua.className,
          period: ua.period,
          teacherTrackId: ua.teacherTrackId,
          subject: ua.subject,
          teacherName: ua.teacher
        });
        if (res && res.ok) {
          sent++;
          if (!state.nudgedAlerts) state.nudgedAlerts = new Set();
          state.nudgedAlerts.add([ua.className, ua.period].join('_'));
        }
      } catch (_) {}
    }
    if (sent > 0) {
      notify(`Sent ${sent} attendance reminder${sent === 1 ? '' : 's'}.`, 'success');
    } else if (typeof dbToast === 'function') {
      dbToast('Couldn’t send attendance reminders. Please try again.', 'error');
    }
    rerenderDashboardCockpit();
  });

  // Maintenance action -> open Floor inspector on that hall
  $('#dash-reassign-maint-btn')?.addEventListener('click', () => {
    const btn = $('#dash-reassign-maint-btn');
    const hallNo = btn?.dataset.hallNo || '';
    const vm = buildDashboardCockpitModel(state.dashboardData || {});
    if (hallNo) {
      const room = vm.allRooms.find(r => r.hallNo === hallNo);
      if (room) {
        state.floorBlock = room.block;
        state.floorLevel = String(room.floorNum);
      }
      state.floorSelectedHall = hallNo;
    }
    state.dashboardTab = 'floor';
    rerenderDashboardCockpit();
  });

  // Ignore offline board warnings in this session
  $('#dash-ignore-boards-btn')?.addEventListener('click', () => {
    if (!state.ignoredBoardIds) state.ignoredBoardIds = new Set();
    (state.dashboardData?.smartBoardErrors || []).forEach(b => {
      if (b.boardId) state.ignoredBoardIds.add(String(b.boardId));
    });
    notify('Ignored offline board alert for this session.', 'info');
    rerenderDashboardCockpit();
  });

  // Jump from Rooms now chips to Floor view
  document.querySelectorAll('[data-jump-hall]').forEach(el => {
    el.addEventListener('click', () => {
      const hallNo = el.dataset.jumpHall;
      if (!hallNo) return;
      const vm = buildDashboardCockpitModel(state.dashboardData || {});
      const room = vm.allRooms.find(r => r.hallNo === hallNo);
      if (room) {
        state.floorBlock = room.block;
        state.floorLevel = String(room.floorNum);
      }
      state.floorSelectedHall = hallNo;
      state.dashboardTab = 'floor';
      rerenderDashboardCockpit();
    });
  });

  document.querySelectorAll('[data-dash-goto]').forEach(el => {
    el.addEventListener('click', () => {
      const targetTab = el.dataset.dashGoto;
      if (!targetTab) return;
      state.dashboardTab = targetTab;
      rerenderDashboardCockpit();
    });
  });

  // Floor view: Block & Floor filters
  document.querySelectorAll('[data-floor-block]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.floorBlock = btn.dataset.floorBlock || '';
      state.floorLevel = '';
      state.floorSelectedHall = '';
      rerenderDashboardCockpit();
    });
  });

  document.querySelectorAll('[data-floor-level]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.floorLevel = btn.dataset.floorLevel ?? '';
      state.floorSelectedHall = '';
      rerenderDashboardCockpit();
    });
  });

  // Floor view: Hall tile selection
  document.querySelectorAll('[data-select-hall]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.floorSelectedHall = btn.dataset.selectHall || '';
      rerenderDashboardCockpit();
    });
  });

  // Floor view: Pick target candidate hall in inspector
  document.querySelectorAll('[data-pick-move-hall]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetHall = btn.dataset.pickMoveHall;
      if (!targetHall) return;
      document.querySelectorAll('[data-pick-move-hall]').forEach(c => {
        c.classList.toggle('is-best', c.dataset.pickMoveHall === targetHall);
      });
      const vm = buildDashboardCockpitModel(state.dashboardData || {});
      const fl = computeFloorSnapshot(vm);
      const cand = fl.candidates.find(c => c.hallNo === targetHall);
      const reassignBtn = $('#tt-floor-reassign-all-btn');
      if (reassignBtn) {
        reassignBtn.dataset.toHall = targetHall;
        const countLbl = cand && !cand.allFree ? `${cand.freeCount} matching` : `all ${fl.selectedHall?.sched?.length || 0}`;
        reassignBtn.textContent = `Reassign ${countLbl} to ${targetHall}`;
      }
      const perSlotBtn = $('#tt-floor-per-slot-btn');
      if (perSlotBtn) perSlotBtn.dataset.hallNo = targetHall;
    });
  });

  // Floor view: Reassign all slots from maintenance hall to selected candidate hall
  $('#tt-floor-reassign-all-btn')?.addEventListener('click', async () => {
    const btn = $('#tt-floor-reassign-all-btn');
    const fromHall = btn?.dataset.fromHall;
    const toHall = btn?.dataset.toHall;
    if (!fromHall || !toHall) return;
    const vm = buildDashboardCockpitModel(state.dashboardData || {});
    const fl = computeFloorSnapshot(vm);
    const sourceRoom = fl.halls.find(h => h.hallNo === fromHall);
    const targetRoom = fl.halls.find(h => h.hallNo === toHall);
    const slots = (sourceRoom?.sched || []).filter(rs =>
      !(targetRoom?.sched || []).some(hs => hs.startMin < rs.endMin && hs.endMin > rs.startMin)
    );
    if (!slots.length) {
      notify(`No conflict-free slots can be moved from ${fromHall} to ${toHall}.`, 'error');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Reassigning..';
    let moved = 0;
    for (const sl of slots) {
      try {
        const res = await apiCall('POST', '/timetable/dashboard/emergency-reassign-room', {
          date: state.dashboardDate || todayIST(),
          classId: sl.classId,
          className: sl.className,
          periodNumber: sl.periodNumber || sl.period,
          oldRoom: fromHall,
          newRoom: toHall,
          reason: `Hall ${fromHall} maintenance emergency reassignment`
        });
        if (res && res.ok) moved++;
      } catch (_) {}
    }
    notify(
      moved > 0 ? `Moved ${moved} slot${moved === 1 ? '' : 's'} from ${fromHall} to ${toHall}.` : 'Could not reassign slots.',
      moved > 0 ? 'success' : 'error'
    );
    await loadDashboardCockpit(true);
    rerenderDashboardCockpit();
  });

  // Floor view: Per slot / manual hall assignment modal triggers
  $('#tt-floor-per-slot-btn')?.addEventListener('click', () => {
    const hallNo = $('#tt-floor-per-slot-btn')?.dataset.hallNo;
    if (hallNo) openEmergencyRoomReassignModal(hallNo);
    else openCockpitPanelModal('disruptions', state.dashboardData);
  });

  $('#tt-floor-assign-here-btn')?.addEventListener('click', () => {
    const hallNo = $('#tt-floor-assign-here-btn')?.dataset.hallNo;
    if (hallNo) openEmergencyRoomReassignModal(hallNo);
  });

  // Floor view: Time scrubber controls
  $('#tt-floor-now-btn')?.addEventListener('click', () => {
    state.floorScrubTime = null;
    rerenderDashboardCockpit();
  });

  function stepFloorPeriod(dir) {
    const vm = buildDashboardCockpitModel(state.dashboardData || {});
    const curMin = dashParseMin(state.floorScrubTime || vm.nowStr) ?? vm.nowMin;
    const marks = Array.from(new Set(
      vm.sets.flatMap(s => s.teachingPeriods.map(p => p.startMin))
    )).sort((a, b) => a - b);
    if (!marks.length) return;
    let targetMin = marks[0];
    if (dir < 0) {
      const prev = marks.filter(m => m < curMin - 1);
      targetMin = prev.length ? prev[prev.length - 1] : marks[0];
    } else {
      const next = marks.filter(m => m > curMin + 1);
      targetMin = next.length ? next[0] : marks[marks.length - 1];
    }
    state.floorScrubTime = dashFmtMin(targetMin);
    rerenderDashboardCockpit();
  }

  $('#tt-floor-prev-btn')?.addEventListener('click', () => stepFloorPeriod(-1));
  $('#tt-floor-next-btn')?.addEventListener('click', () => stepFloorPeriod(1));

  const scrubArea = $('#tt-floor-scrub-area');
  const scrubTrack = $('#tt-floor-scrub-track');
  if (scrubArea && scrubTrack) {
    const applyScrubClientX = clientX => {
      const rect = scrubTrack.getBoundingClientRect();
      if (!rect.width) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const vm = buildDashboardCockpitModel(state.dashboardData || {});
      const targetMin = Math.round((vm.minStart + ratio * (vm.maxEnd - vm.minStart)) / 5) * 5;
      const clampedMin = Math.max(vm.minStart, Math.min(vm.maxEnd - 1, targetMin));
      state.floorScrubTime = dashFmtMin(clampedMin);

      const pct = vm.toPct(clampedMin);
      const knob = scrubTrack.querySelector('.tt-dash-scrub-knob');
      const needle = scrubTrack.querySelector('.tt-dash-scrub-needle');
      if (knob) {
        knob.style.left = `${pct}%`;
        knob.title = state.floorScrubTime;
      }
      if (needle) needle.style.left = `${pct}%`;

      const nowBtn = $('#tt-floor-now-btn');
      if (nowBtn) nowBtn.disabled = false;

      const tmp = document.createElement('div');
      tmp.innerHTML = renderDashboardFloor(buildDashboardCockpitModel(state.dashboardData || {}));
      const nextSub = tmp.querySelector('#tt-floor-sub');
      const curSub = $('#tt-floor-sub');
      if (nextSub && curSub) curSub.textContent = nextSub.textContent;
      const nextGrid = tmp.querySelector('#tt-floor-halls-grid');
      const curGrid = $('#tt-floor-halls-grid');
      if (nextGrid && curGrid) curGrid.innerHTML = nextGrid.innerHTML;
      const nextCounts = tmp.querySelector('.tt-dash-floor-counts');
      const curCounts = document.querySelector('.tt-dash-floor-counts');
      if (nextCounts && curCounts) curCounts.innerHTML = nextCounts.innerHTML;
      const nextInsp = tmp.querySelector('#tt-floor-inspector');
      const curInsp = $('#tt-floor-inspector');
      if (nextInsp && curInsp) curInsp.innerHTML = nextInsp.innerHTML;
    };

    scrubArea.addEventListener('pointerdown', e => {
      state.floorScrubDragging = true;
      try { scrubArea.setPointerCapture(e.pointerId); } catch (_) {}
      applyScrubClientX(e.clientX);
    });
    scrubArea.addEventListener('pointermove', e => {
      if (!state.floorScrubDragging) return;
      applyScrubClientX(e.clientX);
    });
    const finishScrub = e => {
      if (!state.floorScrubDragging) return;
      state.floorScrubDragging = false;
      try { scrubArea.releasePointerCapture(e.pointerId); } catch (_) {}
      rerenderDashboardCockpit();
    };
    scrubArea.addEventListener('pointerup', finishScrub);
    scrubArea.addEventListener('pointercancel', finishScrub);
  }

  // Calendar month navigation (retained for compatibility)
  $('#btn-cockpit-cal-prev')?.addEventListener('click', () => {
    let m = state.cockpitCalMonth !== undefined ? state.cockpitCalMonth : new Date().getMonth();
    let y = state.cockpitCalYear || new Date().getFullYear();
    m--;
    if (m < 0) { m = 11; y--; }
    state.cockpitCalMonth = m;
    state.cockpitCalYear = y;
    rerenderDashboardCockpit();
  });

  $('#btn-cockpit-cal-next')?.addEventListener('click', () => {
    let m = state.cockpitCalMonth !== undefined ? state.cockpitCalMonth : new Date().getMonth();
    let y = state.cockpitCalYear || new Date().getFullYear();
    m++;
    if (m > 11) { m = 0; y++; }
    state.cockpitCalMonth = m;
    state.cockpitCalYear = y;
    rerenderDashboardCockpit();
  });

  document.querySelectorAll('.btn-cockpit-cal-date').forEach(el => {
    el.addEventListener('click', async () => {
      const dt = el.dataset.date;
      if (!dt) return;
      state.dashboardDate = dt;
      setLiveSyncStatus('loading', 'Loading date..');
      await loadDashboardCockpit(true);
      rerenderDashboardCockpit();
      setLiveSyncStatus('saved', 'Saved');
    });
  });

  // Special Module Popup Window buttons (Cockpit Detail Modals)
  document.querySelectorAll('.btn-expand-panel, .btn-open-live-grid-modal').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const pKey = btn.dataset.panel;
      if (pKey === 'liveGrid') {
        openLiveGridModal(state.dashboardData);
      } else {
        openCockpitPanelModal(pKey, state.dashboardData);
      }
    });
  });

  // Class name click -> open class in Matrix tab
  document.querySelectorAll('.btn-open-class-matrix').forEach(el => {
    el.addEventListener('click', () => {
      const cId = el.dataset.classId;
      const cName = el.dataset.className;
      if (cName || cId) {
        state.filterSection = cName || cId;
        switchTab('grid');
      }
    });
  });

  // Slot block click -> Slot Inspector Modal
  document.querySelectorAll('.btn-slot-inspect').forEach(el => {
    el.addEventListener('click', () => {
      openCockpitSlotInspector(el.dataset);
    });
  });

  // Nudge teacher button
  document.querySelectorAll('.tt-nudge-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const ds = btn.dataset;
      const nudgeTask = async () => {
        const res = await apiCall('POST', '/timetable/dashboard/nudge-attendance', {
          className: ds.className,
          period: ds.period,
          teacherTrackId: ds.trackId,
          subject: ds.subject,
          teacherName: ds.teacher
        });
        if (!res || !res.ok) throw new Error('Failed to send alert');
        if (ds.alertKey) state.nudgedAlerts.add(ds.alertKey);
      };
      try {
        if (typeof withBtn === 'function') {
          await withBtn(btn, {
            busy: 'Nudging…',
            done: 'Nudged',
            onDone: () => {
              btn.innerHTML = '<re-icon icon="check"></re-icon> Nudged';
              btn.classList.add('nudged');
            }
          }, nudgeTask);
        } else {
          await nudgeTask();
          btn.innerHTML = '<re-icon icon="check"></re-icon> Nudged';
          btn.classList.add('nudged');
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t send the attendance reminder. Please try again.', 'error');
      }
    });
  });

  // 1-Click Quick Assign Substitute
  document.querySelectorAll('.btn-quick-assign-sub').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const ds = btn.dataset;
      const assignTask = async () => {
        const res = await apiCall('POST', '/timetable/dashboard/quick-assign-substitute', {
          date: state.dashboardDate,
          periodNumber: ds.periodNumber,
          classId: ds.classId,
          className: ds.className,
          originalTeacherId: ds.origId,
          originalTeacherName: ds.origName,
          substituteTeacherId: ds.subId,
          substituteTeacherName: ds.subName,
          subject: ds.subject,
          room: ds.room
        });
        if (!res || !res.ok) throw new Error('Failed to assign substitute');
        await loadDashboardCockpit(true);
        rerenderDashboardCockpit();
      };
      try {
        if (typeof withBtn === 'function') {
          await withBtn(btn, { busy: 'Assigning…', done: 'Assigned' }, assignTask);
        } else {
          await assignTask();
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Unable to assign the substitute right now. Please try again in a moment.', 'error');
      }
    });
  });

  // Open existing substitute finder modal
  document.querySelectorAll('.btn-open-sub-finder').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const ds = btn.dataset;
      const fakeEntry = {
        classId: ds.classId,
        section: ds.classId,
        day: ds.day || 'Monday',
        period: ds.period || 'P1',
        teacher: ds.teacher,
        subject: ds.subject
      };
      if (typeof openSubstituteFinderModal === 'function') {
        openSubstituteFinderModal(fakeEntry, { day: fakeEntry.day, period: fakeEntry.period });
      } else {
        notify('Substitute Finder opened.', 'info');
      }
    });
  });

  // Click on free room -> Emergency Reassign trigger
  document.querySelectorAll('.btn-free-room-select').forEach(tile => {
    tile.addEventListener('click', () => {
      const hallNo = tile.dataset.hallNo;
      openEmergencyRoomReassignModal(hallNo);
    });
  });

  // Restart board remote command
  document.querySelectorAll('.btn-restart-board-cmd').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const boardId = btn.dataset.boardId;
      const restartTask = async () => {
        await apiCall('POST', `/timetable/boards/${boardId}/command`, {
          command: 'restart_app',
          payload: { reason: 'Remote restart from dashboard' }
        });
      };
      try {
        if (typeof withBtn === 'function') {
          await withBtn(btn, { busy: 'Restarting…', done: 'Dispatched' }, restartTask);
        } else {
          await restartTask();
          btn.textContent = 'Dispatched';
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t send the restart command to the board. Please try again.', 'error');
      }
    });
  });
}

function openCockpitSlotInspector(slotData) {
  const existing = document.getElementById('tt-slot-inspector-modal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'tt-slot-inspector-modal';
  modal.className = 'modal-bg open';
  modal.style.display = 'flex';
  modal.innerHTML = `
    <div class="modal modal-sm" style="max-width:440px;">
      <div class="modal-hd">
        <div>
          <span class="modal-eyebrow">PERIOD ALLOCATION</span>
          <h2 class="modal-title">${esc(slotData.className || 'Class')} • ${esc(slotData.period)}</h2>
        </div>
        <button type="button" class="modal-close" onclick="document.getElementById('tt-slot-inspector-modal').remove()"><re-icon icon="x"></re-icon></button>
      </div>
      <div class="modal-body" style="padding:16px 20px;">
        <div style="margin-bottom:12px;">
          <div style="font-size:11px;font-weight:700;color:var(--tmu,#5a7a5a);">SUBJECT</div>
          <div style="font-size:15px;font-weight:700;color:var(--td,#1a2e1a);">${esc(formatSubjectDisplay(slotData.subject) || slotData.subject || 'Free Period')}</div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
          <div>
            <div style="font-size:11px;font-weight:700;color:var(--tmu,#5a7a5a);">INSTRUCTOR</div>
            <div style="font-size:13px;font-weight:600;">${esc(slotData.teacher || 'Unassigned')}${slotData.subTeacher ? ` <span class="pill pri" style="font-size:10px;">Sub: ${esc(slotData.subTeacher)}</span>` : ''}</div>
          </div>
          <div>
            <div style="font-size:11px;font-weight:700;color:var(--tmu,#5a7a5a);">ROOM ALLOCATION</div>
            <div style="font-size:13px;font-weight:600;">${esc(slotData.room || 'Not Assigned')}</div>
          </div>
        </div>
        ${slotData.isCombined === 'true' || (slotData.combinedWith && slotData.combinedWith.trim()) ? `
        <div style="margin-bottom:14px;padding:8px 12px;background:#f5f3ff;border:1px solid #ddd6fe;border-radius:6px;">
          <div style="font-size:11px;font-weight:700;color:#6d28d9;display:flex;align-items:center;gap:4px;">
            <span>👥</span> COMBINED SESSION
          </div>
          <div style="font-size:12px;color:#4c1d95;margin-top:2px;">
            Sections: <b>${esc(slotData.combinedWith || 'Multiple sections')}</b>
          </div>
        </div>
        ` : ''}
        <div style="margin-bottom:16px;">
          <div style="font-size:11px;font-weight:700;color:var(--tmu,#5a7a5a);">ATTENDANCE STATUS</div>
          <div style="margin-top:4px;">
            <span class="pill ${slotData.status === 'marked' ? 'pri' : (slotData.status === 'unmarked' ? 'warn' : '')}">
              ${slotData.status === 'marked' ? '<span class="status-dot green"></span> Attendance Marked & Verified' : (slotData.status === 'unmarked' ? '<span class="status-dot amber"></span> Attendance Pending' : esc(slotData.status))}
            </span>
          </div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" class="btn-out" onclick="document.getElementById('tt-slot-inspector-modal').remove()">Close</button>
          <button type="button" class="btn-pri" id="btn-jump-class-matrix" data-class-id="${esc(slotData.classId)}" data-class-name="${esc(slotData.className)}">Open in Matrix Editor</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  modal.querySelector('#btn-jump-class-matrix')?.addEventListener('click', () => {
    modal.remove();
    state.filterSection = slotData.className || slotData.classId;
    switchTab('grid');
  });
}

function openEmergencyRoomReassignModal(targetHallNo) {
  const existing = document.getElementById('tt-reassign-room-modal');
  if (existing) existing.remove();

  const d = state.dashboardData;
  const classesList = d?.liveGrid?.classes || [];

  const modal = document.createElement('div');
  modal.id = 'tt-reassign-room-modal';
  modal.className = 'modal-bg open';
  modal.style.display = 'flex';
  modal.innerHTML = `
    <div class="modal modal-sm" style="max-width:460px;">
      <div class="modal-hd">
        <div>
          <span class="modal-eyebrow">EMERGENCY ALLOCATION</span>
          <h2 class="modal-title">Reassign Class to ${esc(targetHallNo)}</h2>
        </div>
        <button type="button" class="modal-close" onclick="document.getElementById('tt-reassign-room-modal').remove()"><re-icon icon="x"></re-icon></button>
      </div>
      <div class="modal-body" style="padding:16px 20px;">
        <p style="font-size:12.5px;color:var(--tmu,#5a7a5a);margin-top:0;">
          Select a class to immediately move into free room <b>${esc(targetHallNo)}</b> for today's active period.
        </p>
        <div style="margin-bottom:12px;">
          <label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Target Class:</label>
          <select id="reassign-class-select" style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid var(--br,#ccc);font-size:13px;">
            ${classesList.map(c => `<option value="${esc(c.classId)}" data-name="${esc(c.className)}">${esc(c.className)}</option>`).join('')}
          </select>
        </div>
        <div style="margin-bottom:14px;">
          <label style="display:block;font-size:12px;font-weight:700;margin-bottom:4px;">Reason for Reassignment:</label>
          <input type="text" id="reassign-room-reason" value="Original room issue / projector repair" style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid var(--br,#ccc);font-size:13px;box-sizing:border-box;">
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" class="btn-out" onclick="document.getElementById('tt-reassign-room-modal').remove()">Cancel</button>
          <button type="button" class="btn-pri" id="btn-submit-emergency-room">Confirm Reassignment</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  modal.querySelector('#btn-submit-emergency-room')?.addEventListener('click', async () => {
    const btn = modal.querySelector('#btn-submit-emergency-room');
    const sel = modal.querySelector('#reassign-class-select');
    const classId = sel?.value;
    const className = sel?.selectedOptions?.[0]?.dataset?.name || 'Class';
    const reason = modal.querySelector('#reassign-room-reason')?.value || 'Emergency reassignment';

    const reassignTask = async () => {
      const curP = state.dashboardData?.currentPeriod?.number || 1;
      await apiCall('POST', '/timetable/dashboard/emergency-reassign-room', {
        date: state.dashboardDate,
        periodNumber: curP,
        classId,
        className,
        fromRoom: 'Previous Room',
        toRoom: targetHallNo,
        reason
      });
    };
    const afterReassign = async () => {
      modal.remove();
      await loadDashboardCockpit();
      const fp = document.getElementById('tt-full-page-container');
      if (fp && state.view === 'dashboard') {
        fp.innerHTML = timetableCockpitView();
        bindDashboardCockpit();
      }
    };
    try {
      if (typeof withBtn === 'function') {
        await withBtn(btn, {
          busy: 'Reassigning…',
          done: 'Reassigned',
          doneMs: 700,
          onDone: afterReassign
        }, reassignTask);
      } else {
        await reassignTask();
        await afterReassign();
      }
    } catch (err) {
      if (typeof dbToast === 'function') dbToast('Couldn’t reassign the room. Wait a few seconds and try again.', 'error');
    }
  });
}

function viewHtml() {
  if (state.view === 'grid') {
    return state.env === 'production' ? productionView() : editorView();
  }
  if (state.view === 'dashboard') return timetableCockpitView();
  if (state.view === 'production') return productionView();
  if (state.view === 'editor') return editorView();
  if (state.view === 'workload') return dashboardView();
  if (state.view === 'history') return historyView();
  if (state.view === 'attendance') return attendanceView();
  if (state.view === 'subjects') return subjectsView();
  if (state.view === 'autogen') {
    return (window.TTAutogen && typeof window.TTAutogen.render === 'function') ? window.TTAutogen.render() : '';
  }
  return otherView();
}

// ── Rendering & Binding (DOM Retained Workspace) ──
function render() {
  const isClassMatrix = (state.view === 'grid' || state.view === 'production' || state.view === 'editor');
  const tabstripBar = document.getElementById('tt-tabstrip-bar');
  const viewportContainer = document.getElementById('viewport-container');
  let fullPage = document.getElementById('tt-full-page-container');

  if (isClassMatrix && window.workspace) {
    if (tabstripBar) tabstripBar.style.display = '';
    if (viewportContainer) viewportContainer.style.display = '';
    if (fullPage) {
      fullPage.style.display = 'none';
      fullPage.innerHTML = '';
    }

    const activeTab = window.workspace.getActiveTab();
    if (activeTab && activeTab.paneEl) {
      renderTabContent(activeTab, activeTab.paneEl);
      updateDocumentTitle();
      return;
    }
  }

  if (!isClassMatrix) {
    if (tabstripBar) tabstripBar.style.display = 'none';
    if (viewportContainer) viewportContainer.style.display = 'none';

    if (!fullPage) {
      const pageContent = document.getElementById('page-content');
      if (pageContent) {
        fullPage = document.createElement('div');
        fullPage.id = 'tt-full-page-container';
        fullPage.className = 'tt-full-page-container';
        pageContent.appendChild(fullPage);
      }
    }
    if (fullPage) {
      fullPage.style.display = 'block';
      fullPage.innerHTML = viewHtml();
    }
  } else {
    if (fullPage) {
      fullPage.style.display = 'none';
      fullPage.innerHTML = '';
    }
    if (tabstripBar) tabstripBar.style.display = '';
    if (viewportContainer) viewportContainer.style.display = '';
  }

  const crumb = $('#crumb-current');
  const viewTitles = {
    grid: 'Timetable Matrix',
    production: 'Production Timetable',
    editor: 'Draft Editor',
    workload: 'Workload Analytics',
    faculty: 'Faculty Schedule',
    rooms: 'Room Allocations',
    overview: 'Department Overview',
    exports: 'Export Center',
    approvals: 'Conflict & Approvals',
    presets: 'Layout Presets',
    history: 'Version History',
    attendance: 'Attendance Insights',
    'hall-roster': 'Combined Hall Roster'
  };
  if (crumb) {
    crumb.textContent = viewTitles[state.view] || 'Timetable';
  }

  updateDocumentTitle();
  bindView();
}

async function renderTabContent(tab, paneEl) {
  if (!tab || !paneEl) return;
  if (state._restoringInitialTab && state.view && state.view !== 'grid') {
    return;
  }

  if (tab.id === 'main-matrix' || tab.viewType === 'matrix-launcher') {
    state.view = 'grid';
    const hubPromise = renderMainMatrixHubTab(tab, paneEl);
    const crumb = $('#crumb-current');
    if (crumb) {
      crumb.textContent = (state.env === 'development' && canAccessDev())
        ? 'Timetable Matrix · Workspaces Hub'
        : 'Timetable Matrix · Live Classes';
    }
    updateWorkspaceMode(state.env);
    updateLiveSyncFromCurrentState();
    return hubPromise;
  }

  if (tab._renderingPromise && tab._renderingEnv === state.env && tab._renderingPaneEl === paneEl) {
    return tab._renderingPromise;
  }

  const renderPromise = (async () => {
    if (tab.viewType === 'section') {
      state.view = 'grid';
      let targetSection = tab.viewParams?.sectionName || tab.viewParams?.classId || state.filterSection;
      if ((!targetSection || targetSection.startsWith('section:') || targetSection.includes('=')) && tab.id && tab.id.includes(':')) {
        try {
          const search = new URLSearchParams(tab.id.split(':').slice(1).join(':'));
          const cand = search.get('classId') || search.get('sectionName') || search.get('section');
          if (cand) targetSection = decodeURIComponent(cand);
        } catch (_) {}
      }
      if (targetSection) {
        state.filterSection = targetSection;
        applyTimingSet(TIMING_SETS, targetSection);
      }

      let classId = null;
      if (tab.viewParams?.classId && _masterData.classes?.some(c => String(c._id) === String(tab.viewParams.classId))) {
        classId = tab.viewParams.classId;
      } else {
        classId = getSelectedClassId();
      }

      const td = state.tabData ? state.tabData[tab.id] : null;
      const isTargetDataLoaded = state.env === 'production'
        ? (td && td.prodLoaded && Array.isArray(td.production))
        : (td && td.devLoaded && Array.isArray(td.entries));

      if (!td || !isTargetDataLoaded) {
        setLiveSyncStatus('loading', 'Loading..');
        await loadState(classId, tab.id);
      }
      state.view = 'grid';
      tab.renderedEnv = state.env;

      const activeTd = state.tabData ? state.tabData[tab.id] : null;
      if (activeTd) {
        state.entries = activeTd.entries || [];
        state.production = activeTd.production || [];
        state.draftTemplateId = activeTd.draftTemplateId || null;
        state.devWorkspaceId = activeTd.devWorkspaceId || null;
        state.devWorkspaceName = activeTd.devWorkspaceName || null;
        state.devIsDefault = Boolean(activeTd.devIsDefault);
        state.devDraftTrackId = activeTd.devDraftTrackId || null;
        state.prodTrackId = activeTd.prodTrackId || null;
        state.devRevision = activeTd.devRevision;
        state.devHasDraft = Boolean(activeTd.devHasDraft);
        state.devBaseGrid = activeTd.devBaseGrid || null;
        state.devSlotRevs = activeTd.devSlotRevs || {};
        state.draftTemplateStatus = activeTd.draftTemplateStatus || null;
        state.devSource = activeTd.devSource || (state.env === 'production' ? 'production' : 'development');
        state.dirty = activeTd.dirty || false;
        state.showEmptyGrid = Boolean(activeTd.showEmptyGrid || (state.showEmptyGridSections && state.showEmptyGridSections.has(state.filterSection)));
      }
    } else {
      state.view = tab.viewType;
      if (tab.viewType === 'approvals') {
        setLiveSyncStatus('loading', 'Loading..');
        await loadCommitApprovals();
      } else if (tab.viewType === 'history') {
        setLiveSyncStatus('loading', 'Loading..');
        await loadVersions();
      } else if (tab.viewType === 'attendance') {
        setLiveSyncStatus('loading', 'Loading..');
        await loadAttendanceInsights();
      }
    }

    updateWorkspaceMode(state.env);

    let html = '';
    if (tab.viewType === 'hall-roster') {
      html = renderHallRosterView(tab.viewParams?.hallNo);
    } else if (tab.viewType === 'section' || String(tab.id).startsWith('section:')) {
      state.view = 'grid';
      html = state.env === 'production' ? productionView() : editorView();
    } else {
      html = viewHtml();
    }

    paneEl.innerHTML = html;

    const crumb = $('#crumb-current');
    if (crumb) {
      let cleanTitle = tab.title;
      if (!cleanTitle || cleanTitle.startsWith('section:') || cleanTitle.includes('=')) {
        cleanTitle = (typeof resolveFriendlyTabTitle === 'function' ? resolveFriendlyTabTitle(tab) : '') || tab.viewParams?.sectionName || tab.viewParams?.classId || state.filterSection || 'Timetable Matrix';
        tab.title = cleanTitle;
        if (tab.chipEl) {
          const titleSpan = tab.chipEl.querySelector('.tt-tab-title');
          if (titleSpan) titleSpan.textContent = cleanTitle;
          tab.chipEl.title = cleanTitle;
        }
      }
      crumb.textContent = cleanTitle || (state.view === 'grid' ? 'Timetable Matrix' : 'Timetable View');
    }

    bindView();
    updateLiveSyncFromCurrentState();
    syncClassNoticeBanner(paneEl, tab.viewParams?.classId || getSelectedClassId(), tab.id);
  })();

  tab._renderingPromise = renderPromise;
  tab._renderingEnv = state.env;
  tab._renderingPaneEl = paneEl;
  try {
    return await renderPromise;
  } finally {
    if (tab._renderingPromise === renderPromise) {
      tab._renderingPromise = null;
      tab._renderingPaneEl = null;
    }
  }
}

const _classNoticeCache = new Map();
async function syncClassNoticeBanner(containerEl, classId, tabId) {
  if (!containerEl || !window.TimetableNotice || typeof window.TimetableNotice.render !== 'function') return;
  const safeTabKey = String(tabId || 'active').replace(/[^a-zA-Z0-9_-]/g, '-');
  const bannerOpts = { id: 'tt-pub19-notice-' + safeTabKey };
  if (!classId) {
    window.TimetableNotice.render(containerEl, null, bannerOpts);
    return;
  }
  try {
    const key = String(classId);
    const cached = _classNoticeCache.get(key);
    if (cached && (Date.now() - cached.at) < 30000) {
      window.TimetableNotice.render(containerEl, cached.notice, bannerOpts);
      return;
    }
    const res = await apiCall('GET', `/timetable/class-notice?classId=${encodeURIComponent(key)}`);
    const notice = res?.notice || res?.data?.notice || null;
    _classNoticeCache.set(key, { at: Date.now(), notice });
    window.TimetableNotice.render(containerEl, notice, bannerOpts);
  } catch (_) {}
}

async function handleTabActivation(tab) {
  if (!tab) return;
  if (state.view === 'autogen' && window.TTAutogen && typeof window.TTAutogen.unmount === 'function') {
    window.TTAutogen.unmount();
  }
  if (window.TTAutogen && typeof window.TTAutogen.syncRunIdToUrl === 'function') {
    window.TTAutogen.syncRunIdToUrl('');
  }
  if (state._restoringInitialTab && state.view && state.view !== 'grid') {
    return;
  }
  if (tab.id === 'main-matrix' || tab.viewType === 'matrix-launcher') {
    state.view = 'grid';
    if (!state._restoringInitialTab && tab.paneEl && (!tab.paneEl.children.length || tab.renderedEnv !== state.env || window.TTHubOpen)) {
      renderTabContent(tab, tab.paneEl);
    } else if (!state._restoringInitialTab && tab.paneEl && state.env === 'development' && canAccessDev() && tab._hubView) {
      if (typeof tab._hubView.onVisible === 'function') tab._hubView.onVisible();
      if (state._hubNeedsRefresh && typeof tab._hubView.reloadPage === 'function') {
        state._hubNeedsRefresh = false;
        tab._hubView.reloadPage();
      }
    }
    if (!state._restoringInitialTab) {
      setTimeout(() => syncAddress('grid'), 0); // the hub has no class: the address drops it (task 1.7)
    }
    updateWorkspaceMode(state.env);
    document.querySelectorAll('.sb-item[data-view]').forEach(x => {
      const wantAct = x.dataset.view === 'grid';
      if (x.classList.contains('act') !== wantAct) {
        x.classList.toggle('act', wantAct);
      }
    });
    const crumb = document.getElementById('crumb-current');
    if (crumb) {
      crumb.textContent = (state.env === 'development' && canAccessDev())
        ? 'Timetable Matrix · Workspaces Hub'
        : 'Timetable Matrix · Live Classes';
    }
    updateDocumentTitle();
updateLiveSyncFromCurrentState();
    return;
  }
  if (tab.viewType === 'section') {
    state.view = 'grid';
    setTimeout(() => syncAddress('grid'), 0);
    if (!state._restoringInitialTab && tab.paneEl && (!tab.paneEl.children.length || tab.renderedEnv !== state.env)) {
      await renderTabContent(tab, tab.paneEl);
    } else {
      let targetSection = tab.viewParams?.sectionName || tab.viewParams?.classId;
    if ((!targetSection || targetSection.startsWith('section:') || targetSection.includes('=')) && tab.id && tab.id.includes(':')) {
      try {
        const search = new URLSearchParams(tab.id.split(':').slice(1).join(':'));
        const cand = search.get('classId') || search.get('sectionName') || search.get('section');
        if (cand) targetSection = decodeURIComponent(cand);
      } catch (_) {}
    }
    if (targetSection) {
      state.filterSection = targetSection;
      applyTimingSet(TIMING_SETS, targetSection);
    }

    let classId = null;
    if (tab.viewParams?.classId && _masterData.classes?.some(c => String(c._id) === String(tab.viewParams.classId))) {
      classId = tab.viewParams.classId;
    } else {
      classId = getSelectedClassId();
    }

    const td = state.tabData ? state.tabData[tab.id] : null;
    const desiredLinkWs = (tab.viewParams && tab.viewParams.workspaceId) || null;
    const wsMismatch = Boolean(state.env === 'development' && desiredLinkWs && td && String(td.devWorkspaceId || '') !== String(desiredLinkWs));
    const isTargetDataLoaded = !wsMismatch && (state.env === 'production'
      ? (td && td.prodLoaded && Array.isArray(td.production))
      : (td && td.devLoaded && Array.isArray(td.entries)));

    if (!td || !isTargetDataLoaded) {
      setLiveSyncStatus('loading', 'Loading..');
      await loadState(classId, tab.id, wsMismatch);
    }
    tab.renderedEnv = state.env;

    const activeTd = state.tabData ? state.tabData[tab.id] : null;
    if (activeTd) {
      state.entries = activeTd.entries || [];
      state.production = activeTd.production || [];
      state.draftTemplateId = activeTd.draftTemplateId || null;
      state.devWorkspaceId = activeTd.devWorkspaceId || null;
      state.devWorkspaceName = activeTd.devWorkspaceName || null;
      state.devIsDefault = Boolean(activeTd.devIsDefault);
      state.devDraftTrackId = activeTd.devDraftTrackId || null;
      state.prodTrackId = activeTd.prodTrackId || null;
      state.workspaceCapabilities = activeTd.workspaceCapabilities !== undefined ? activeTd.workspaceCapabilities : state.workspaceCapabilities;
      state.devIsAutogenOnly = Boolean(activeTd.devIsAutogenOnly);
      state.devAutogenMeta = activeTd.devAutogenMeta || null;
      state.devDraftAllocations = Array.isArray(activeTd.devDraftAllocations) ? activeTd.devDraftAllocations : [];
      state.devRevision = activeTd.devRevision;
      state.devHasDraft = Boolean(activeTd.devHasDraft);
      state.devBaseGrid = activeTd.devBaseGrid || null;
      state.devSlotRevs = activeTd.devSlotRevs || {};
      state.draftTemplateStatus = activeTd.draftTemplateStatus || null;
      state.devSource = activeTd.devSource || (state.env === 'production' ? 'production' : 'development');
      state.dirty = activeTd.dirty || false;
      state.showEmptyGrid = Boolean(activeTd.showEmptyGrid || (state.showEmptyGridSections && state.showEmptyGridSections.has(state.filterSection)));
    }
    if (wsMismatch && tab.paneEl && !state._restoringInitialTab) {
      await renderTabContent(tab, tab.paneEl);
      return;
    }
updateLiveSyncFromCurrentState();
    }
  } else {
    state.view = tab.viewType;
    if (tab.viewType === 'history') {
      setLiveSyncStatus('loading', 'Loading..');
      await loadVersions();
    } else if (tab.viewType === 'attendance') {
      setLiveSyncStatus('loading', 'Loading..');
      await loadAttendanceInsights();
    }
updateLiveSyncFromCurrentState();
  }

  // Sync mode in topbar and workspace
  updateWorkspaceMode(state.env);

  // Sync sidebar active item
  const sbView = tab.viewType === 'section' ? 'grid' : tab.viewType;
  document.querySelectorAll('.sb-item[data-view]').forEach(x => {
    const wantAct = x.dataset.view === sbView || (sbView === 'grid' && (x.dataset.view === 'production' || x.dataset.view === 'editor'));
    if (x.classList.contains('act') !== wantAct) {
      x.classList.toggle('act', wantAct);
    }
  });

  // Topbar title
  const crumb = document.getElementById('crumb-current');
  if (crumb) {
    let cleanTitle = tab.title;
    if (!cleanTitle || cleanTitle.startsWith('section:') || cleanTitle.includes('=')) {
      cleanTitle = (typeof resolveFriendlyTabTitle === 'function' ? resolveFriendlyTabTitle(tab) : '') || tab.viewParams?.sectionName || tab.viewParams?.classId || state.filterSection || 'Timetable Matrix';
      tab.title = cleanTitle;
      if (tab.chipEl) {
        const titleSpan = tab.chipEl.querySelector('.tt-tab-title');
        if (titleSpan) titleSpan.textContent = cleanTitle;
        tab.chipEl.title = cleanTitle;
      }
    }
    crumb.textContent = cleanTitle || (state.view === 'grid' ? 'Timetable Matrix' : 'Timetable View');
  }

  // Other classes are read from the same workspace as this tab (ENV-8).
  if (tab.viewType === 'section' && state.env === 'development' && typeof loadSlotSource === 'function') loadSlotSource().catch(() => {});

  // Undo/redo come from the action log (task 1.4): ask the server for this class.
  refreshDevHistory(getSelectedClassId(tab.id), state.tabData && state.tabData[tab.id]);

  updateDocumentTitle();
}

function ensureMainMatrixTab(activate = false) {
  if (!window.workspace) return;
  if (!window.workspace.tabs.has('main-matrix')) {
    window.workspace.openTab({
      id: 'main-matrix',
      title: 'Workspaces Hub',
      icon: 'folder',
      viewType: 'matrix-launcher',
      viewParams: {},
      mode: state.env || 'development',
      isPinned: true,
      activate
    });
  } else if (activate) {
    window.workspace.activateTab('main-matrix');
  }
}
window.ensureMainMatrixTab = ensureMainMatrixTab;

// A class has one tab for its main draft and Production, and one per workspace it was opened from.
function classTabConfig(className, { workspaceId = '', workspaceName = '' } = {}) {
  const tabTitle = workspaceId && workspaceName ? [className, workspaceName].join(' · ').slice(0, 80) : className; // shown as text
  return {
    // The id is stored with the open tabs (64 characters at most), so it carries the end of the workspace id.
    id: buildTabId('section', workspaceId ? { classId: className, ws: String(workspaceId).slice(-8) } : { classId: className }),
    title: tabTitle,
    icon: workspaceId ? 'layers' : 'calendar',
    viewType: 'section',
    viewParams: { classId: className, sectionName: className, ...(workspaceId ? { workspaceId, workspaceName } : {}) },
    mode: state.env || 'development'
  };
}

function openOrActivateClassTab(className, ws = {}) {
  if (!className || !window.workspace) return;
  const cfg = classTabConfig(className, ws);
  if (window.workspace.tabs.has(cfg.id)) {
    const existing = window.workspace.tabs.get(cfg.id);
    if (existing) existing.mode = cfg.mode;
    window.workspace.activateTab(cfg.id);
  } else {
    window.workspace.openTab(cfg);
  }

  // Restore tabstrip & viewport container
  const tabstripBar = document.getElementById('tt-tabstrip-bar');
  const viewportContainer = document.getElementById('viewport-container');
  const fullPage = document.getElementById('tt-full-page-container');
  if (tabstripBar) tabstripBar.style.display = '';
  if (viewportContainer) viewportContainer.style.display = '';
  if (fullPage) {
    fullPage.style.display = 'none';
    fullPage.innerHTML = '';
  }
  state.view = 'grid';
  document.querySelectorAll('.sb-item[data-view]').forEach(x => x.classList.toggle('act', x.dataset.view === 'grid'));
}
window.openOrActivateClassTab = openOrActivateClassTab;

// Workspaces whose drafts can be opened as a matrix (own department and shared with me).
function matrixWorkspaces() {
  return Array.isArray(state.matrixWorkspaces) ? state.matrixWorkspaces : [];
}

async function loadMatrixWorkspaces() {
  const [own, shared] = await Promise.all([
    apiCall('GET', '/timetable/workspaces?scope=dept').catch(() => null),
    apiCall('GET', '/timetable/workspaces?scope=shared').catch(() => null)
  ]);
  const byId = new Map();
  [...((own && own.workspaces) || []), ...((shared && shared.workspaces) || [])].forEach(w => {
    if (w && w.status === 'open' && !w.isAutogenOnly && !w.isDefault) byId.set(String(w._id), w);
  });
  state.matrixWorkspaces = [...byId.values()];
  return state.matrixWorkspaces;
}

function destroyMainMatrixProductionListeners(paneEl) {
  if (paneEl && paneEl._prodAbort) {
    paneEl._prodAbort.abort();
    paneEl._prodAbort = null;
  }
}

function getProdSlotCountMap() {
  const byId = new Map();
  const byName = new Map();
  const cache = (typeof _slotSourceCache !== 'undefined' && _slotSourceCache) ? _slotSourceCache.production : null;
  const rows = cache && Array.isArray(cache.data) ? cache.data : [];
  rows.forEach(st => {
    if (!st) return;
    const slots = st.slots || {};
    let n = 0;
    Object.keys(slots).forEach(k => {
      const s = slots[k];
      if (!s) return;
      if (s.isSpanContinuation || Number(s.spanIndex) > 0) return;
      n++;
    });
    if (st.classId) byId.set(String(st.classId), n);
    if (st.className) byName.set(String(st.className), n);
  });
  return { byId, byName };
}

function prodShortBatch(raw) {
  const s = String(raw || '').trim().replace(/^batch\s*/i, '');
  const m4 = s.match(/^(\d{4})\s*[-–]\s*(\d{2})(\d{2})$/);
  if (m4) return `${m4[1]}-${m4[3]}`;
  const m2 = s.match(/^(\d{2})\s*[-–]\s*(\d{2})$/);
  if (m2) return `20${m2[1]}-${m2[2]}`;
  return s;
}

function getProdClassItems() {
  const counts = getProdSlotCountMap();
  const byName = new Map();
  (_masterData.classes || []).forEach(c => {
    if (!c || !c.name) return;
    const deptCode = String(c.deptCode || parseClassDept(c.name) || '').trim().toUpperCase();
    const rawBatch = String(c.batch || parseClassBatch(c.name) || '').trim();
    const secMatch = c.name.match(/(?:SEC\s*|[- ])([A-Za-z0-9]{1,3})$/i);
    const section = String(c.section || (secMatch ? secMatch[1].toUpperCase() : '') || 'A').trim();
    const slotCount = counts.byId.has(String(c._id))
      ? counts.byId.get(String(c._id))
      : (counts.byName.has(c.name) ? counts.byName.get(c.name) : null);
    byName.set(c.name, {
      id: String(c._id || ''),
      name: c.name,
      deptCode,
      batch: prodShortBatch(rawBatch),
      section,
      slotCount
    });
  });
  (SECTIONS || []).forEach(sec => {
    if (!sec || byName.has(sec)) return;
    const secMatch = sec.match(/(?:SEC\s*|[- ])([A-Za-z0-9]{1,3})$/i);
    byName.set(sec, {
      id: '',
      name: sec,
      deptCode: parseClassDept(sec),
      batch: prodShortBatch(parseClassBatch(sec)),
      section: secMatch ? secMatch[1].toUpperCase() : 'A',
      slotCount: counts.byName.has(sec) ? counts.byName.get(sec) : null
    });
  });
  return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}

function renderProductionClassResultsHtml() {
  const deptFilter = String(state.prodLauncherDept || 'all').toUpperCase();
  const q = String(state.prodLauncherSearch || '').trim().toLowerCase();
  const items = getProdClassItems().filter(c => {
    if (deptFilter !== 'ALL' && c.deptCode !== deptFilter) return false;
    if (!q) return true;
    return [c.name, c.deptCode, c.batch, c.section].some(v => v && String(v).toLowerCase().includes(q));
  });
  if (!items.length) {
    return `<div class="tt-hub-empty is-entering"><b>No classes found</b><span>${q ? 'Nothing matches your search.' : 'No classes are available for this selection.'}</span></div>`;
  }
  const groups = new Map();
  items.forEach(item => {
    const key = item.batch || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });
  const keys = Array.from(groups.keys()).sort((a, b) => {
    if (!a) return 1;
    if (!b) return -1;
    return String(b).localeCompare(String(a));
  });
  let cardIdx = 0;
  return keys.map((key, gi) => {
    const grp = groups.get(key);
    const label = key ? `BATCH ${key}` : 'OTHER CLASSES';
    const countLabel = `${grp.length} ${grp.length === 1 ? 'CLASS' : 'CLASSES'}`;
    return `
      <section class="tt-hub-batch-grp is-entering" style="--tt-grp-i:${Number(gi)};">
        <h2 class="tt-hub-batch-gl">${esc(label)} · ${countLabel}</h2>
        <div class="tt-hub-batch-grid">${grp.map(c => {
          const hasCount = typeof c.slotCount === 'number';
          const countVal = hasCount ? c.slotCount : '—';
          const badgeHtml = hasCount
            ? (c.slotCount > 0 ? '<span class="tt-hub-badge is-ok">Live Production</span>' : '<span class="tt-hub-badge">Not published</span>')
            : '<span class="tt-hub-badge is-ok">Production</span>';
          return `
            <article class="tt-hub-draft is-entering" style="--tt-card-i:${Number(cardIdx++)};" data-open-prod-class="${esc(c.name)}" tabindex="0" role="button" aria-label="Open Production timetable for ${esc(c.name)}">
              <div class="tt-hub-draft-r1">
                <i class="tt-hub-draft-sec" aria-hidden="true">${esc(c.section)}</i>
                <div class="tt-hub-draft-nm">
                  <h3>${esc(c.name)}</h3>
                  <div class="tt-hub-draft-dp"><code>${esc(c.deptCode || 'CLASS')}</code><span>${esc(c.batch ? `Batch ${c.batch}` : 'No batch')}</span></div>
                </div>
                <i class="tt-hub-draft-go" aria-hidden="true">&rarr;</i>
              </div>
              <div class="tt-hub-draft-tb">
                <div><s>Sessions</s><b>${esc(countVal)}</b></div>
                <div><s>Status</s><div>${badgeHtml}</div></div>
              </div>
            </article>`;
        }).join('')}</div>
      </section>`;
  }).join('');
}

function renderProductionClassList() {
  const depts = getAvailableDepartments();
  const curDept = String(state.prodLauncherDept || 'all');
  const q = String(state.prodLauncherSearch || '');
  return `
    <div class="tt-hub tt-prod-hub" data-hub-mode="production">
      <div class="tt-hub-header">
        <div>
          <h1>Live Production Timetables</h1>
          <p>Select any class to view its published schedule in read-only Production mode.</p>
        </div>
        ${canAccessDev() ? '<button type="button" class="btn-out" id="tt-prod-open-dev-hub"><re-icon icon="folder" size="15"></re-icon> Open Workspaces Hub</button>' : ''}
      </div>
      <div class="tt-hub-filter-bar">
        <div class="tt-prod-filter-left">
          <label class="tt-prod-dept-lbl" for="tt-prod-dept-select">Department</label>
          <select id="tt-prod-dept-select" class="tt-prod-dept-sel" aria-label="Filter classes by department">
            <option value="all" ${curDept === 'all' ? 'selected' : ''}>All Departments</option>
            ${depts.map(d => `<option value="${esc(d.code)}" ${curDept.toUpperCase() === d.code.toUpperCase() ? 'selected' : ''}>${esc(d.name || d.code)} (${esc(d.code)})</option>`).join('')}
          </select>
        </div>
        <div class="tt-hub-search-wrap">
          <span class="tt-hub-search-ico" aria-hidden="true"><re-icon icon="search" size="15"></re-icon></span>
          <input type="search" id="tt-prod-search-input" placeholder="Search classes, batches, departments..." value="${esc(q)}" aria-label="Search classes">
          <button type="button" id="tt-prod-search-clear" class="tt-hub-search-clear" aria-label="Clear search" ${q ? '' : 'hidden'}><re-icon icon="x" size="13"></re-icon></button>
        </div>
      </div>
      <div id="tt-prod-results" class="tt-hub-results">${renderProductionClassResultsHtml()}</div>
    </div>`;
}

function bindProductionClassList(paneEl) {
  if (!paneEl) return;
  destroyMainMatrixProductionListeners(paneEl);
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  paneEl._prodAbort = ctrl;
  const sig = ctrl ? { signal: ctrl.signal } : undefined;

  const refreshResults = () => {
    const box = paneEl.querySelector('#tt-prod-results');
    if (box) box.innerHTML = renderProductionClassResultsHtml();
  };

  if (!(_slotSourceCache && _slotSourceCache.production && _slotSourceCache.production.timestamp) && !state._prodSlotSourceLoading) {
    state._prodSlotSourceLoading = true;
    apiCall('GET', '/timetable/slot-source?env=production', undefined, { timeout: 15000, retries: 1, background: true })
      .then(res => {
        if (res && Array.isArray(res.data)) {
          _slotSourceCache.production = { data: res.data, timestamp: Date.now(), wsKey: '' };
          if (paneEl.isConnected && paneEl.querySelector('#tt-prod-results')) refreshResults();
        }
      })
      .catch(() => null)
      .finally(() => { state._prodSlotSourceLoading = false; });
  }

  paneEl.addEventListener('click', e => {
    if (e.target.closest('#tt-prod-open-dev-hub')) {
      switchEnv('development');
      return;
    }
    if (e.target.closest('#tt-prod-search-clear')) {
      state.prodLauncherSearch = '';
      const inp = paneEl.querySelector('#tt-prod-search-input');
      const clr = paneEl.querySelector('#tt-prod-search-clear');
      if (inp) { inp.value = ''; inp.focus(); }
      if (clr) clr.hidden = true;
      refreshResults();
      return;
    }
    const card = e.target.closest('[data-open-prod-class]');
    if (card && card.dataset.openProdClass) {
      openOrActivateClassTab(card.dataset.openProdClass);
    }
  }, sig);

  paneEl.addEventListener('change', e => {
    if (e.target && e.target.id === 'tt-prod-dept-select') {
      state.prodLauncherDept = e.target.value || 'all';
      refreshResults();
    }
  }, sig);

  paneEl.addEventListener('input', e => {
    if (e.target && e.target.id === 'tt-prod-search-input') {
      state.prodLauncherSearch = e.target.value || '';
      const clr = paneEl.querySelector('#tt-prod-search-clear');
      if (clr) clr.hidden = !state.prodLauncherSearch;
      refreshResults();
    }
  }, sig);

  paneEl.addEventListener('keydown', e => {
    if (e.key === 'Escape' && e.target && e.target.id === 'tt-prod-search-input' && state.prodLauncherSearch) {
      e.preventDefault();
      state.prodLauncherSearch = '';
      e.target.value = '';
      const clr = paneEl.querySelector('#tt-prod-search-clear');
      if (clr) clr.hidden = true;
      refreshResults();
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.matches('[data-open-prod-class]')) {
      e.preventDefault();
      e.target.click();
    }
  }, sig);
}

function renderMainMatrixHubTab(tab, paneEl) {
  if (!tab || !paneEl) return null;
  state.view = 'grid';
  const useDevHub = state.env === 'development' && canAccessDev() && typeof window.WorkspaceHubView === 'function';
  tab.renderedEnv = state.env;

  if (useDevHub) {
    destroyMainMatrixProductionListeners(paneEl);
    if (!state.matrixWorkspaces) {
      loadMatrixWorkspaces().catch(() => null);
    }
    if (!tab._hubView || tab._hubView.containerEl !== paneEl || !tab._hubMounted) {
      if (tab._hubView && typeof tab._hubView.destroy === 'function') {
        tab._hubView.destroy();
      }
      tab._hubView = new window.WorkspaceHubView(paneEl, {
        isAlive: () => Boolean(paneEl && paneEl.isConnected && state.view === 'grid' && state.env === 'development')
      });
      tab._hubMounted = true;
      return tab._hubView.load();
    }
    if (window.TTHubOpen) {
      const open = window.TTHubOpen;
      window.TTHubOpen = null;
      if (open.workspaceId) {
        return tab._hubView.openWorkspace(open.workspaceId).then(() => {
          if (open.publish && tab._hubView.page && tab._hubView.page.canPublish) {
            tab._hubView.showPublishDialog();
          }
        });
      }
      tab._hubView.page = null;
      tab._hubView.pageLoading = false;
      return tab._hubView.refresh();
    }
    state._hubNeedsRefresh = false;
    return tab._hubView.reloadPage();
  }

  if (tab._hubView) {
    if (typeof tab._hubView.destroy === 'function') tab._hubView.destroy();
    tab._hubView = null;
    tab._hubMounted = false;
  }
  window.TTHubOpen = null;
  paneEl.innerHTML = renderProductionClassList();
  bindProductionClassList(paneEl);
  return null;
}

function openLauncherTab(key, targetSection) {
  if (!window.workspace) return;
  if (key === 'main-matrix') {
    ensureMainMatrixTab();
    window.workspace.activateTab('main-matrix');
    return;
  }

  let candidate = targetSection;
  if (!candidate || candidate === 'section') {
    const openSectionNames = new Set(
      Array.from(window.workspace.tabs.values())
        .filter(t => t.viewType === 'section')
        .map(t => t.viewParams?.sectionName || t.viewParams?.classId || t.title)
    );
    candidate = SECTIONS.find(s => !openSectionNames.has(s)) || state.filterSection || (SECTIONS.length ? SECTIONS[0] : 'General');
  }

  openOrActivateClassTab(candidate);
}

function populateLauncherClassList(launcherEl) {
  if (!launcherEl) launcherEl = document.getElementById('tt-tab-launcher');
  if (!launcherEl) return;

  const listEl = launcherEl.querySelector('#tt-launcher-section-list');
  if (!listEl) return;

  const openSections = new Set(
    window.workspace
      ? Array.from(window.workspace.tabs.values())
          .filter(t => t.viewType === 'section')
          .map(t => t.viewParams?.sectionName || t.viewParams?.classId || t.title)
      : []
  );

  const sections = SECTIONS && SECTIONS.length ? SECTIONS : ['CSE-3A', 'CSE-3B', 'ECE-2A'];
  let html = '';
  sections.forEach(sec => {
    const isOpen = openSections.has(sec);
    html += `
      <button type="button" class="tt-launcher-item ${isOpen ? 'is-open' : ''}" data-launcher="section" data-section="${esc(sec)}">
        <span class="tt-launcher-icon"><re-icon icon="calendar"></re-icon></span>
        <div class="tt-launcher-text">
          <div class="tt-launcher-title">Class ${esc(sec)} ${isOpen ? '<span class="tt-launcher-badge">Open</span>' : ''}</div>
          <div class="tt-launcher-sub">${isOpen ? 'Switch to active tab' : 'Open in new tab'}</div>
        </div>
      </button>
    `;
  });
  listEl.innerHTML = html;
}

function renderHallRosterView(hallNo = '') {
  const selectedHall = hallNo || (ROOMS.length ? ROOMS[0] : 'Main Hall');
  return heading('Facility & Hall Roster', `Combined Hall Roster · ${esc(selectedHall)}`, 'Consolidated student seating allocations and exam schedules across classes', button('<re-icon icon="printer"></re-icon> Print Roster', 'btn-out', 'print-btn')) +
    `<div class="panel">
      <div class="panel-head">
        <div>
          <h2>Hall: ${esc(selectedHall)}</h2>
          <p>Real-time room occupancy, combined class batches, and assigned invigilators.</p>
        </div>
        <div style="display:flex;gap:8px;">
          <select id="hall-roster-selector" class="filter-select" style="height:36px;padding:4px 10px;border-radius:6px;border:1px solid var(--br);background:#ffffff;font-size:12px;">
            ${ROOMS.map(r => `<option value="${esc(r)}" ${r === selectedHall ? 'selected' : ''}>${esc(r)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="panel-body" id="hall-roster-body" style="padding:16px;">
        <table class="table">
          <thead>
            <tr><th>Day</th><th>Period</th><th>Time</th><th>Class / Section</th><th>Faculty</th><th>Capacity</th></tr>
          </thead>
          <tbody>
            ${(getAllClassesEntries() || []).filter(e => e.room === selectedHall).map(e => `
              <tr>
                <td><b>${esc(e.day)}</b></td>
                <td><span class="pill">${esc(e.period)}</span></td>
                <td style="font-family:'DM Mono',monospace">${timeFor(e.period)}</td>
                <td><span class="pill">${esc(e.section)}</span></td>
                <td><b>${esc(e.teacher)}</b></td>
                <td><span class="pill green">Active</span></td>
              </tr>
            `).join('') || '<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--tmu);">No allocated sessions in this hall.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>`;
}

async function initTabWorkspace(options = {}) {
  const tabstripEl = document.querySelector('.tt-tabstrip');
  const viewportEl = document.querySelector('.tt-viewport-container');

  if (!window.TabWorkspace || !tabstripEl || !viewportEl) {
    console.warn('[Timetable] TabWorkspace not available or DOM container missing; using classic render');
    if (state.view === 'history') await loadVersions();
    if (state.view === 'attendance') await loadAttendanceInsights();
    render();
    return;
  }

  window.workspace = new TabWorkspace({
    tabstripEl,
    viewportEl,
    renderTab: (tab, paneEl) => {
      return renderTabContent(tab, paneEl);
    },
    onActivate: (tab) => {
      return handleTabActivation(tab);
    },
    onClose: (tab) => {
      if (window.TTAutogen && typeof window.TTAutogen.syncRunIdToUrl === 'function') {
        window.TTAutogen.syncRunIdToUrl('');
      }
      if (window.workspace) {
        if (!window.workspace.tabs.has('main-matrix')) {
          ensureMainMatrixTab();
        }
        if (window.workspace.tabs.size <= 1) {
          window.workspace.activateTab('main-matrix');
          // Closing the last class goes back to where the class was opened from (task 1.7)
          const closedName = tab && tab.viewParams && (tab.viewParams.sectionName || tab.viewParams.classId);
          const closedSlug = window.TTAddress ? window.TTAddress.slugify(closedName) : '';
          if (closedSlug && _addressClass === closedSlug && window.history.state && window.history.state.ttClass === closedSlug) {
            window.history.back();
          }
        }
      }
    },
    onDirtyChange: (tab, isDirty) => {
      state.dirty = isDirty;
    },
    confirmCloseDirty: async (tab) => {
      return new Promise((resolve) => {
        const confModal = document.getElementById('confirm-modal');
        const titleEl = document.getElementById('confirm-modal-title');
        const msgEl = document.getElementById('confirm-modal-message');
        const hintEl = document.getElementById('confirm-modal-hint');
        const acceptBtn = document.getElementById('accept-confirm-btn');
        const cancelBtn = document.getElementById('cancel-confirm-btn');

        if (!confModal) {
          const confFn = window.showConfirm || showConfirm;
          if (typeof confFn === 'function') {
            return confFn(`Tab "${tab.title}" has unsaved changes. Discard and close?`, 'Discard Changes', null, null, { danger: true, confirmText: 'Discard & Close' }).then(resolve);
          }
          return resolve(true);
        }

        if (titleEl) titleEl.textContent = 'Discard Unsaved Changes?';
        if (msgEl) msgEl.textContent = `You have unsaved changes in "${tab.title}". Close without saving?`;
        if (hintEl) hintEl.textContent = 'Any unpersisted draft modifications in this tab will be lost.';
        if (acceptBtn) {
          acceptBtn.textContent = 'Discard & Close';
          acceptBtn.style.background = '#dc2626';
        }

        const cleanup = (result) => {
          confModal.classList.remove('open');
          confModal.style.display = 'none';
          acceptBtn?.removeEventListener('click', onAccept);
          cancelBtn?.removeEventListener('click', onCancel);
          confModal.removeEventListener('modal:before-close', onBeforeClose);
          resolve(result);
        };

        const onAccept = () => cleanup(true);
        const onCancel = () => cleanup(false);
        const onBeforeClose = (e) => {
          e.preventDefault();
          cleanup(false);
        };

        acceptBtn?.addEventListener('click', onAccept);
        cancelBtn?.addEventListener('click', onCancel);
        confModal.addEventListener('modal:before-close', onBeforeClose);
        confModal.style.display = 'flex';
        confModal.classList.add('open');
      });
    },
    onPopulateLauncher: (launcherEl) => {
      populateLauncherClassList(launcherEl);
    },
    onLaunchView: (key, section) => {
      openLauncherTab(key, section);
    }
  });

  // Revalidation helper for database UserState restore
  const revalidateDraftFn = async (tabItem) => {
    try {
      // A saved tab may hold the class id or, from older sessions, the class name in classId.
      const raw = tabItem.viewParams?.classId || tabItem.viewParams?.sectionName;
      const classId = (_masterData.classes || []).find(c =>
        String(c._id) === String(raw) || c.name === raw || c.name === tabItem.viewParams?.sectionName
      )?._id;
      if (!classId) return false;
      // A restored class tab is kept only while the class still has a draft in the workspace (task 1.2).
      const ws = tabItem.viewParams?.workspaceId;
      const section = await apiCall('GET', `/timetable/section/${classId}?env=development${ws ? '&workspaceId=' + encodeURIComponent(ws) : ''}`, undefined, { timeout: 6000, retries: 0, background: true });
      return Boolean(section && section._source === 'development');
    } catch {
      return false;
    }
  };

  const intendedView = state.view || 'dashboard';
  const isMatrixInitial = options.isMatrixInitial !== undefined
    ? Boolean(options.isMatrixInitial)
    : (intendedView === 'grid' || intendedView === 'production' || intendedView === 'editor');

  // Ensure the pinned Main Tab ("Workspaces Hub") is created first so it sits at index 0
  ensureMainMatrixTab(isMatrixInitial);

  // When opening dashboard/hub/etc. or a deep class address, restore saved tabs asynchronously so initial paint is never blocked
  if (options.deferRestore || state._restoringInitialTab) {
    window.workspace.restoreSession(revalidateDraftFn, { activate: false }).catch(() => {});
    state.view = intendedView;
    return;
  }

  // Restore any persisted class tabs from database UserState (parallel with bounded timeout)
  const restored = await window.workspace.restoreSession(revalidateDraftFn, { activate: true });

  // If no tabs were restored or only the main launcher is present, ensure main-matrix is activated
  if (!restored || window.workspace.tabs.size <= 1) {
    window.workspace.activateTab('main-matrix');
  }

  const initialView = intendedView;
  if (isMatrixInitial) {
    switchTab('grid');
  } else {
    switchTab(initialView);
  }
}

// ── Context Menu ──
function bindContextMenuElement(menu) {
  if (!menu || menu.dataset.ctxBound === 'true') return menu;
  menu.dataset.ctxBound = 'true';
  menu.addEventListener('contextmenu', e => e.preventDefault());
  menu.addEventListener('click', event => {
    const btn = event.target.closest('[data-action]');
    const action = btn ? btn.dataset.action : event.target.dataset.action;
    if (btn && btn.disabled) return;
    if (action) contextAction(action, event.currentTarget, event);
  });
  return menu;
}

function contextMenu() {
  let menu = $('#tt-context-menu');
  if (menu) return bindContextMenuElement(menu);
  menu = document.createElement('div');
  menu.id = 'tt-context-menu';
  menu.className = 'tt-context-menu';
  menu.innerHTML = `
    <button type="button" data-action="edit"><re-icon icon="edit"></re-icon> Edit Slot</button>
    <button type="button" data-action="cut"><re-icon icon="scissors"></re-icon> Cut</button>
    <button type="button" data-action="copy"><re-icon icon="clipboard-list"></re-icon> Copy</button>
    <button type="button" data-action="paste"><re-icon icon="download"></re-icon> Paste</button>
    <button type="button" data-action="pin" id="ctx-pin-btn"><re-icon icon="pin"></re-icon> Pin / Unpin Slot</button>
    <button type="button" data-action="pin-day"><re-icon icon="pin"></re-icon> Pin / Unpin Whole Day</button>
    <button type="button" data-action="pin-subject"><re-icon icon="pin"></re-icon> Pin / Unpin Whole Subject</button>
    <button type="button" data-action="stash"><re-icon icon="bookmark"></re-icon> Save to Stash</button>
    <button type="button" data-action="substitute"><re-icon icon="refresh"></re-icon> Find Substitute</button>
    <button type="button" data-action="clear"><re-icon icon="trash2"></re-icon> Clear</button>
    <button type="button" data-action="extend"><re-icon icon="timer"></re-icon> Make a Double</button>
    <button type="button" data-action="comment"><re-icon icon="message-square"></re-icon> Comment</button>
  `;
  document.body.appendChild(menu);
  return bindContextMenuElement(menu);
}

function hideContextMenu() {
  $('#tt-context-menu')?.classList.remove('open');
}

function showContextMenu(event, entry, target) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  const slotNode = event?.target?.closest ? event.target.closest('.slot') : null;
  if (entry) {
    selectSlot(slotNode, entry);
  }
  const menu = contextMenu();
  const safeDay = target?.day || slotNode?.dataset?.day || '';
  const safePeriod = target?.period || slotNode?.dataset?.period || '';
  menu.dataset.day = safeDay;
  menu.dataset.period = safePeriod;
  menu.dataset.entryId = entry ? String(entry.id || entry._id || slotNode?.dataset?.entryId || '') : '';

  const roMode = isReadOnlyMode();
  const canCoordPin = isCurrentUserClassCoordinator();
  const entriesPool = (typeof activeEntries === 'function' ? activeEntries() : state.entries) || [];
  const editBtn = menu.querySelector('[data-action="edit"]');
  if (editBtn) {
    editBtn.disabled = roMode || !entry;
    editBtn.title = roMode ? 'Switch to Development mode to edit slots' : '';
  }
  const pasteBtn = menu.querySelector('[data-action="paste"]');
  if (pasteBtn) {
    pasteBtn.disabled = roMode || !state.clipboard || (entry?.pinned && !canCoordPin);
    pasteBtn.title = roMode ? 'Switch to Development mode to paste' : (!state.clipboard ? 'Copy or cut a slot first' : '');
  }
  const clearBtn = menu.querySelector('[data-action="clear"]');
  if (clearBtn) clearBtn.disabled = roMode || !entry || (entry?.pinned && !canCoordPin);
  const cutBtn = menu.querySelector('[data-action="cut"]');
  if (cutBtn) cutBtn.disabled = roMode || !entry || Boolean(entry?.pinned);
  const copyBtn = menu.querySelector('[data-action="copy"]');
  if (copyBtn) copyBtn.disabled = !entry;
  const commentMenuBtn = menu.querySelector('[data-action="comment"]');
  if (commentMenuBtn) commentMenuBtn.disabled = !canUserComment();
  const pinBtn = menu.querySelector('[data-action="pin"]');
  if (pinBtn) {
    pinBtn.disabled = roMode || !entry || !canCoordPin;
    pinBtn.title = !canCoordPin ? 'Only the department coordinator pins or unpins slots (Rule PER-12)' : '';
    pinBtn.innerHTML = entry?.pinned ? '<re-icon icon="pin"></re-icon> Unpin Slot' : '<re-icon icon="pin"></re-icon> Pin Slot';
  }
  const currentSecName = state.filterSection || entry?.section;
  const daySlots = entriesPool.filter(x => x.day === safeDay && (!currentSecName || x.section === currentSecName));
  const pinDayBtn = menu.querySelector('[data-action="pin-day"]');
  if (pinDayBtn) {
    pinDayBtn.disabled = roMode || !daySlots.length || !canCoordPin;
    pinDayBtn.title = !canCoordPin ? 'Only the department coordinator pins or unpins slots (Rule PER-12)' : '';
    const dayHasUnpinned = daySlots.some(x => !x.pinned);
    pinDayBtn.innerHTML = dayHasUnpinned ? '<re-icon icon="pin"></re-icon> Pin Whole Day' : '<re-icon icon="pin"></re-icon> Unpin Whole Day';
  }
  const pinSubjBtn = menu.querySelector('[data-action="pin-subject"]');
  if (pinSubjBtn) {
    pinSubjBtn.disabled = roMode || !entry || !canCoordPin;
    pinSubjBtn.title = !canCoordPin ? 'Only the department coordinator pins or unpins slots (Rule PER-12)' : '';
    if (entry) {
      const subjSlots = entriesPool.filter(x => (!currentSecName || x.section === currentSecName) && ((x.subjectId && entry.subjectId && String(x.subjectId) === String(entry.subjectId)) || x.subject === entry.subject));
      const subjHasUnpinned = subjSlots.some(x => !x.pinned);
      pinSubjBtn.innerHTML = subjHasUnpinned ? '<re-icon icon="pin"></re-icon> Pin Whole Subject' : '<re-icon icon="pin"></re-icon> Unpin Whole Subject';
    } else {
      pinSubjBtn.innerHTML = '<re-icon icon="pin"></re-icon> Pin / Unpin Whole Subject';
    }
  }
  const stashBtn = menu.querySelector('[data-action="stash"]'); if (stashBtn) stashBtn.disabled = !entry;
  if (window.TimetableScratchpad && safeDay && safePeriod) {
    window.TimetableScratchpad.setFocusedCell(safeDay, safePeriod, state.filterSection || entry?.section);
  }
  const extendBtn = menu.querySelector('[data-action="extend"]');
  if (extendBtn) {
    const allowMakeDouble = Boolean(!roMode && entry && canMakeDoubleEntry(entry));
    extendBtn.disabled = !allowMakeDouble;
    extendBtn.style.display = allowMakeDouble ? '' : 'none';
  }

  const subBtn = menu.querySelector('[data-action="substitute"]');
  if (subBtn) {
    subBtn.disabled = !entry;
    if (entry) {
      const pNum = parseInt((safePeriod || 'P1').replace(/\D/g, ''), 10) || 1;
      const sub = (state.substitutions || []).find(s =>
        (s.day === safeDay || s.day === entry.day) && (Number(s.period) === pNum || s.periodCode === safePeriod)
      );
      subBtn.innerHTML = sub ? '<re-icon icon="refresh"></re-icon> Manage / Revert Sub' : '<re-icon icon="refresh"></re-icon> Find Substitute';
    } else {
      subBtn.innerHTML = '<re-icon icon="refresh"></re-icon> Find Substitute';
    }
  }

  // Open briefly hidden to measure actual menu dimensions so it never clips off bottom/right edges
  menu.style.visibility = 'hidden';
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.classList.add('open');
  const rect = typeof menu.getBoundingClientRect === 'function' ? menu.getBoundingClientRect() : null;
  const menuW = (rect && rect.width) || menu.offsetWidth || 195;
  const menuH = (rect && rect.height) || menu.offsetHeight || 390;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 720;
  const pad = 8;
  const rawX = Number(event?.clientX || 0);
  const rawY = Number(event?.clientY || 0);
  menu.style.left = `${Math.max(pad, Math.min(rawX, vw - menuW - pad))}px`;
  menu.style.top = `${Math.max(pad, Math.min(rawY, vh - menuH - pad))}px`;
  menu.style.visibility = '';
}

async function contextAction(action, menu, triggerEvent) {
  const day = menu.dataset.day, period = menu.dataset.period, id = menu.dataset.entryId;
  const entry = resolveSlotEntry(id, day, period) || state.entries.find(x => String(x.id || x._id) === String(id));
  const actionBtn = (triggerEvent && triggerEvent.target && typeof triggerEvent.target.closest === 'function'
    ? triggerEvent.target.closest('[data-action]')
    : null) || (menu && typeof menu.querySelector === 'function' ? menu.querySelector(`[data-action="${action}"]`) : null);

  if (action === 'edit' && entry) {
    hideContextMenu();
    openEntryModal(entry);
    return;
  }
  if (action === 'pin' && entry) {
    hideContextMenu();
    if (!isCurrentUserClassCoordinator()) {
      return notify('Only the department coordinator may pin or unpin slots (Rule PER-12).', 'error');
    }
    entry.pinned = !entry.pinned;
    recordHistory(entry.pinned ? `Pin ${entry.subject}` : `Unpin ${entry.subject}`);
    state.entries = state.entries.map(x => String(x.id || x._id) === String(entry.id || entry._id) ? { ...x, pinned: entry.pinned } : x);
    const currentTabId = window.workspace && window.workspace.activeTabId;
    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      state.tabData[currentTabId].entries = (state.tabData[currentTabId].entries || []).map(x => String(x.id || x._id) === String(entry.id || entry._id) ? { ...x, pinned: entry.pinned } : x);
    }
    markCurrentTabDirty();
    render();
    persistState();
    notify(entry.pinned ? 'Slot pinned: locked against moves and autogen (Rule PER-12).' : 'Slot unpinned.', 'success');
    return;
  }
  if (action === 'pin-day') {
    hideContextMenu();
    if (!isCurrentUserClassCoordinator()) {
      return notify('Only the department coordinator may pin or unpin slots (Rule PER-12).', 'error');
    }
    const currentSection = state.filterSection || entry?.section;
    const daySlots = state.entries.filter(x => x.day === day && (!currentSection || x.section === currentSection));
    if (!daySlots.length) return notify(`No slots on ${day} to pin.`, 'info');
    const willPin = daySlots.some(x => !x.pinned);
    recordHistory(willPin ? `Pin all slots on ${day}` : `Unpin all slots on ${day}`);
    state.entries = state.entries.map(x => {
      if (x.day === day && (!currentSection || x.section === currentSection)) {
        return { ...x, pinned: willPin };
      }
      return x;
    });
    const currentTabId = window.workspace && window.workspace.activeTabId;
    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      state.tabData[currentTabId].entries = state.entries;
    }
    markCurrentTabDirty();
    render();
    persistState();
    notify(willPin ? `All slots on ${day} pinned.` : `All slots on ${day} unpinned.`, 'success');
    return;
  }
  if (action === 'pin-subject' && entry) {
    hideContextMenu();
    if (!isCurrentUserClassCoordinator()) {
      return notify('Only the department coordinator may pin or unpin slots (Rule PER-12).', 'error');
    }
    const currentSection = state.filterSection || entry.section;
    const isSameSubject = x => (!currentSection || x.section === currentSection)
      && ((x.subjectId && entry.subjectId && String(x.subjectId) === String(entry.subjectId)) || x.subject === entry.subject);
    const subjSlots = state.entries.filter(isSameSubject);
    if (!subjSlots.length) return notify(`No slots found for ${entry.subject}.`, 'info');
    const willPin = subjSlots.some(x => !x.pinned);
    recordHistory(willPin ? `Pin all ${entry.subject} slots` : `Unpin all ${entry.subject} slots`);
    state.entries = state.entries.map(x => isSameSubject(x) ? { ...x, pinned: willPin } : x);
    const currentTabId = window.workspace && window.workspace.activeTabId;
    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      state.tabData[currentTabId].entries = state.entries;
    }
    markCurrentTabDirty();
    render();
    persistState();
    notify(willPin ? `All "${entry.subject}" slots pinned (Rule PER-12).` : `All "${entry.subject}" slots unpinned.`, 'success');
    return;
  }
  if (action === 'substitute' && entry) {
    const runSub = async () => { openSubstituteFinderModal(entry, { day, period }); };
    try {
      if (typeof withBtn === 'function') {
        await withBtn(actionBtn, { busy: 'Opening…', done: 'Opened' }, runSub);
      } else {
        await runSub();
      }
    } catch (_) {
      if (typeof dbToast === 'function') dbToast('Finding a substitute didn’t work. Give it another try.', 'error');
    }
    hideContextMenu();
    return;
  }
  if (action === 'copy' && entry) {
    const runCopy = async () => {
      state.clipboard = { ...entry, id: null };
      if (window.TimetableScratchpad && typeof window.TimetableScratchpad.recordSlotCopy === 'function') {
        window.TimetableScratchpad.recordSlotCopy(entry, state.filterSection || entry.section);
      }
    };
    try {
      if (typeof withBtn === 'function') {
        await withBtn(actionBtn, { busy: 'Copying…', done: 'Copied' }, runCopy);
      } else {
        await runCopy();
      }
    } catch (_) {
      if (typeof dbToast === 'function') dbToast('Unable to copy the slot right now. Try again, or reload the page if it keeps happening.', 'error');
    }
    hideContextMenu();
    return;
  }
  if (action === 'cut' && entry) {
    if (entry.pinned) {
      hideContextMenu();
      return notify('Pinned slot is locked. Unpin before cutting (Rule PER-12).', 'warn');
    }
    if (entry.kind === 'combined' || entry.type === 'Combined' || entry.combinedGroupId) {
      const combPerm = canCurrentUserEditCombinedSubject(entry);
      if (!combPerm.allowed) {
        hideContextMenu();
        return notify(combPerm.message, 'error');
      }
    }
    recordHistory(`Cut ${entry.subject}`);
    state.clipboard = { ...entry, id: null };
    if (window.TimetableScratchpad && typeof window.TimetableScratchpad.recordSlotCopy === 'function') {
      window.TimetableScratchpad.recordSlotCopy(entry, state.filterSection || entry.section);
    }
    state.entries = state.entries.filter(x => String(x.id || x._id) !== String(id));
    const currentTabId = window.workspace && window.workspace.activeTabId;
    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      state.tabData[currentTabId].entries = (state.tabData[currentTabId].entries || []).filter(x => String(x.id || x._id) !== String(id));
    }
    markCurrentTabDirty();
    render();
    persistState();
    notify(`Slot "${entry.subject}" cut to clipboard.`, 'success');
  }
  if (action === 'stash' && entry) {
    const runStash = async () => {
      if (window.TimetableScratchpad) {
        window.TimetableScratchpad.saveSlotToStash(entry, state.filterSection || entry.section, {
          sourceEvent: triggerEvent,
          sourceMenu: menu,
          day: day,
          period: period,
          id: id
        });
      }
    };
    try {
      if (typeof withBtn === 'function') {
        await withBtn(actionBtn, { busy: 'Saving…', done: 'Saved' }, runStash);
      } else {
        await runStash();
      }
    } catch (_) {
      if (typeof dbToast === 'function') dbToast('We couldn’t save the slot to your stash just now. Please try again in a moment.', 'error');
    }
    hideContextMenu();
    return;
  }
  if (action === 'clear' && entry) {
    hideContextMenu();
    await deleteEntry(id || entry.id || entry._id, actionBtn);
    return;
  }
  if (action === 'extend' && entry) {
    hideContextMenu();
    await extendSlotDuration(entry.id || entry._id, actionBtn);
    return;
  }
  if (action === 'comment') {
    hideContextMenu();
    if (state.devWorkspaceId && window.TimetableShare && typeof window.TimetableShare.openComments === 'function') {
      window.TimetableShare.openComments({
        workspaceId: state.devWorkspaceId,
        draftId: state.devWorkspaceId,
        classId: getSelectedClassId() || '',
        className: state.filterSection || '',
        slotKey: `${day}_${period}`,
        slotLabel: entry ? `${entry.subject} · ${day} ${period}` : `${day} ${period}`,
        canComment: canUserComment()
      });
      return;
    }
    if (entry) {
      const comment = await promptCommentModal({
        label: 'Comment for this timetable slot:',
        subtitle: `${entry.subject} · ${entry.day} ${entry.period} (${entry.section})`,
        value: entry.comment || ''
      });
      if (comment !== null) {
        entry.comment = comment;
        markCurrentTabDirty();
        persistState();
      }
    }
  }
  if (action === 'paste' && state.clipboard) {
    const currentSection = state.filterSection || state.clipboard.section;
    if (window.TimetableScratchpad && typeof window.TimetableScratchpad.executeCellPaste === 'function') {
      await window.TimetableScratchpad.executeCellPaste(state.clipboard, day, period, currentSection, actionBtn, {
        errorMessage: 'Couldn’t paste the slot. Please try again.'
      });
      hideContextMenu();
      return;
    }
    const pasteCand = {
      ...state.clipboard,
      id: uid(),
      day,
      period,
      section: currentSection,
      combinedGroupId: null,
      combinedWith: [],
      pinned: false
    };
    const span = window.TTDrop.blockSpan(pasteCand);
    const structErrs = checkStructuralSlot({ ...pasteCand, span });
    if (structErrs.length) {
      hideContextMenu();
      return notify(structErrs[0].message, 'error');
    }
    const pNum = parseInt(String(period).replace(/\D/g, ''), 10) || 1;
    const displaced = state.entries.filter(x =>
      x.day === day && (!currentSection || x.section === currentSection) &&
      (() => {
        const xs = parseInt(String(x.period).replace(/\D/g, ''), 10) || 1;
        const xe = xs + window.TTDrop.blockSpan(x) - 1;
        return xs <= (pNum + span - 1) && pNum <= xe;
      })()
    );
    if (displaced.some(d => d.pinned)) {
      hideContextMenu();
      return notify('Cannot paste over a pinned slot (Rule PER-12).', 'error');
    }
    const remaining = state.entries.filter(x => !displaced.some(d => String(d.id || d._id) === String(x.id || x._id)));
    const prevEntries = state.entries.slice();
    const currentTabId = window.workspace && window.workspace.activeTabId;
    const prevTabEntries = (currentTabId && state.tabData && state.tabData[currentTabId] && Array.isArray(state.tabData[currentTabId].entries))
      ? state.tabData[currentTabId].entries.slice()
      : null;
    const pasteTask = async () => {
      recordHistory(`Paste ${pasteCand.subject}`);
      state.entries = [...remaining, pasteCand];
      if (currentTabId && state.tabData && state.tabData[currentTabId]) {
        state.tabData[currentTabId].entries = state.entries;
      }
      markCurrentTabDirty();
      render();
      const saveRes = await persistState({ silentError: true });
      if (saveRes && saveRes.ok === false) throw new Error(saveRes.error || 'Paste failed');
    };
    try {
      if (typeof withBtn === 'function') {
        await withBtn(actionBtn, { busy: 'Pasting…', done: 'Pasted' }, pasteTask);
      } else {
        await pasteTask();
      }
    } catch (_) {
      state.entries = prevEntries;
      if (currentTabId && state.tabData && state.tabData[currentTabId] && prevTabEntries) {
        state.tabData[currentTabId].entries = prevTabEntries;
      }
      render();
      if (typeof dbToast === 'function') dbToast('Couldn’t paste the slot. Please try again.', 'error');
    }
  }
  hideContextMenu();
}

// ── Substitution / Free-Teacher Finder Modal (FEAT-17, TIM-2, ENV-8) ──
function openSubstituteFinderModal(entry, target = {}) {
  const dayName = target.day || entry.day || 'Monday';
  const periodCode = target.period || entry.period || 'P1';
  const pNum = parseInt(String(periodCode).replace(/\D/g, ''), 10) || 1;
  const span = Math.max(1, Number(entry.duration || entry.span || 1));
  const originalTeacher = entry.teacher || 'Faculty';
  const targetSection = entry.section || state.filterSection || '';
  const targetClassId = entry.classId || getSelectedClassId() || '';
  const clsDoc = (_masterData.classes || []).find(c =>
    (targetClassId && String(c._id || c.id) === String(targetClassId)) ||
    (targetSection && c.name === targetSection)
  );
  const targetSetCode = entry.timingSetCode || (clsDoc ? timingSetForClassDoc(clsDoc) : 'SET_1');
  const slotClock = (window.TTViews && typeof window.TTViews.resolveEntryClockInterval === 'function')
    ? window.TTViews.resolveEntryClockInterval({ ...entry, day: dayName, period: pNum, span, timingSetCode: targetSetCode }, _masterData.classes)
    : null;
  const clockLabel = slotClock && window.TTViews
    ? `${window.TTViews.formatRange12h(slotClock.startMin, slotClock.endMin)} · ${targetSetCode.replace('_', ' ')}`
    : spanTimeFor(periodCode, span);

  // Find active substitution if any
  const existingSub = (state.substitutions || []).find(s =>
    (s.day === dayName || s.day === entry.day) && (Number(s.period) === pNum || s.periodCode === periodCode)
  );

  const todayStr = todayIST();

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-bg open';
  backdrop.id = 'substitute-finder-modal';

  backdrop.innerHTML = `<div class="modal modal-lg" style="max-width:720px">
    <div class="modal-hd">
      <div>
        <div class="modal-eyebrow">FREE-TEACHER FINDER · ${esc((state.env || 'production').toUpperCase())} TIMETABLE</div>
        <h2 class="modal-title"><re-icon icon="refresh"></re-icon> Find Available Substitute</h2>
        <div class="modal-sub">
          <b>${esc(entry.subject)}</b> · ${esc(dayName)} ${esc(periodCode)}${span > 1 ? ` (${span}p)` : ''} (${esc(clockLabel)}) · Section: <b>${esc(targetSection)}</b>
        </div>
      </div>
      <button type="button" class="modal-close" id="close-sub-finder">×</button>
    </div>

    <div class="modal-body" style="padding:10px 0 16px">
      <!-- Slot context info card -->
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding:12px 16px;background:var(--gP);border:1px solid var(--br);border-radius:12px;margin-bottom:14px;font-size:12.5px">
        <div>
          <div><re-icon icon="user"></re-icon> Regular Faculty: <b>${esc(originalTeacher)}</b></div>
          <div style="font-size:11.5px;color:var(--tmu);margin-top:2px">
            <re-icon icon="pin"></re-icon> Hall: <b>${esc(entry.room || 'Unassigned')}</b>
            · <re-icon icon="clock"></re-icon> Clock Window: <b style="font-family:'DM Mono',monospace">${esc(clockLabel)}</b>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <label style="font-size:11.5px;font-weight:600;color:var(--td)">Target Date:</label>
          <input type="date" id="sub-target-date" value="${todayStr}" style="padding:4px 8px;border:1px solid var(--br);border-radius:8px;font-size:12px">
        </div>
      </div>

      <!-- Active Substitution Banner if present -->
      ${existingSub ? `
        <div style="background:#fffbeb;border:1.5px solid #fde68a;border-radius:12px;padding:12px 16px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center">
          <div>
            <div style="font-size:12.5px;font-weight:700;color:#92400e">
              <re-icon icon="refresh"></re-icon> Currently Substituted: ${esc(existingSub.substituteTeacher)}
            </div>
            <div style="font-size:11.5px;color:#b45309;margin-top:2px">
              Original: ${esc(existingSub.originalTeacher || originalTeacher)} · Status: <b>${esc(existingSub.status || 'Active')}</b>
              ${existingSub.reason ? ` · Reason: ${esc(existingSub.reason)}` : ''}
            </div>
          </div>
          <button type="button" class="btn-out" id="revert-sub-btn" style="color:#dc2626;border-color:#fca5a5;padding:5px 12px;font-size:12px">
            <re-icon icon="x"></re-icon> Revert Substitution
          </button>
        </div>
      ` : ''}

      <!-- Candidate Teachers List -->
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap">
        <div style="font-size:12px;font-weight:700;color:var(--td)">
          Available Faculty at ${esc(clockLabel)} (${esc(dayName)}):
        </div>
        <span class="pill" style="font-size:10.5px">${state.env === 'development' ? 'Draft + Other Production Load' : 'Production Load'}</span>
      </div>
      <div id="sub-candidates-list" style="max-height:300px;overflow-y:auto;display:flex;flex-direction:column;gap:8px">
        <div style="text-align:center;padding:24px 0;color:var(--tmu);font-size:12.5px">
          Checking clock-time faculty availability…
        </div>
      </div>
    </div>

    <div class="modal-ft">
      <button type="button" class="btn-out" id="cancel-sub-finder">Close</button>
    </div>
  </div>`;

  document.body.appendChild(backdrop);

  const cleanup = () => backdrop.remove();
  backdrop.querySelector('#close-sub-finder')?.addEventListener('click', cleanup);
  backdrop.querySelector('#cancel-sub-finder')?.addEventListener('click', cleanup);

  // Revert action if substitution exists
  backdrop.querySelector('#revert-sub-btn')?.addEventListener('click', async () => {
    const revertBtn = backdrop.querySelector('#revert-sub-btn');
    if (!existingSub || !existingSub.overrideId) {
      return notify('Substitution is linked to official leave workflow and cannot be removed here.', 'warn');
    }
    const revertTask = async () => {
      await apiCall('DELETE', `/timetable/assign-substitute/${existingSub.overrideId}`);
      await loadSubstitutionsAndLeaves();
      render();
    };
    try {
      if (typeof withBtn === 'function') {
        await withBtn(revertBtn, { busy: 'Reverting…', done: 'Reverted', doneMs: 700, onDone: cleanup }, revertTask);
      } else {
        await revertTask();
        cleanup();
      }
    } catch (_) {
      if (typeof dbToast === 'function') dbToast('Couldn’t revert the substitution. Please try again.', 'error');
    }
  });

  // Function to load free teachers by exact clock window + weekly workload
  async function fetchFreeCandidates(dateStr) {
    const listEl = backdrop.querySelector('#sub-candidates-list');
    if (!listEl) return;
    listEl.innerHTML = '<div style="text-align:center;padding:20px 0;color:var(--tmu);font-size:12.5px">Querying clock-time schedules, leaves, and weekly workload…</div>';

    try {
      const envParam = encodeURIComponent(state.env || 'development');
      const url = `/timetable/free-teachers?day=${encodeURIComponent(dayName)}&periodNumber=${pNum}&period=${pNum}&span=${span}&timingSetCode=${encodeURIComponent(targetSetCode)}&classId=${encodeURIComponent(targetClassId)}&env=${envParam}&date=${encodeURIComponent(dateStr)}&excludeSelf=false`;
      const res = await apiCall('GET', url);
      if (res && res.isHoliday) {
        listEl.innerHTML = `
          <div style="text-align:center;padding:24px 10px;background:#fffbeb;border-radius:10px;border:1px solid #fde68a;color:#92400e;font-size:12.5px">
            <b>${esc(res.holidayReason || 'Non-working Day')}</b> — No regular classes scheduled for substitution on ${esc(dateStr)}.
          </div>`;
        return;
      }

      const teachers = res.teachers || [];
      const origLower = originalTeacher.trim().toLowerCase();
      const freeTeachers = teachers.filter(t => t.isFreeForTarget && String(t.fullName || '').trim().toLowerCase() !== origLower);

      if (!freeTeachers.length) {
        listEl.innerHTML = `
          <div style="text-align:center;padding:24px 10px;background:#f8fafc;border-radius:10px;border:1px dashed var(--br);color:var(--tmu);font-size:12.5px">
            No faculty members are completely free at <b>${esc(clockLabel)}</b> on ${esc(dayName)}.<br>
            All faculty are teaching in overlapping timing windows, on approved leave, or unavailable.
          </div>
        `;
        return;
      }

      const windowText = (res.targetInterval && res.targetInterval.time12) ? res.targetInterval.time12 : clockLabel;

      listEl.innerHTML = freeTeachers.map(t => {
        const wl = Number(t.workload || 0);
        const prep = Number(t.prepLoad || 0);
        const tot = Number(t.totalLoad !== undefined && t.totalLoad !== null ? t.totalLoad : (wl + prep));
        const hasPolicy = t.allowedMax !== null && t.allowedMax !== undefined && Number.isFinite(Number(t.allowedMax));
        const maxDisplay = hasPolicy ? String(t.allowedMax) : '—';
        const isAtOrOver = hasPolicy && tot >= Number(t.allowedMax);
        const loadPillStyle = !hasPolicy
          ? 'background:#f1f5f9;color:#475569;border-color:#cbd5e1;'
          : (isAtOrOver ? 'background:#fef2f2;color:#b91c1c;border-color:#fca5a5;' : 'background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe;');

        return `
        <div class="tt-sub-candidate-card">
          <div>
            <div style="font-size:12.5px;font-weight:700;color:var(--td)">
              <re-icon icon="user"></re-icon> ${esc(t.fullName)}
              ${t.designation ? `<span style="font-weight:500;color:var(--tmu);font-size:11px"> · ${esc(t.designation)}</span>` : ''}
            </div>
            <div class="tt-sub-load-pills">
              <span style="font-size:11px;color:#16a34a;font-weight:600"><re-icon icon="check"></re-icon> Free ${esc(windowText)}</span>
              <span class="pill" style="font-size:10.5px;padding:1px 7px;white-space:nowrap;${loadPillStyle}">
                Load: <b>${tot}</b> / ${esc(maxDisplay)} (${wl}h + ${prep}p)
              </span>
              <span style="font-size:10.5px;color:var(--tmu)">ID: ${esc(t.trackId || t.employeeNo || 'Faculty')}</span>
            </div>
          </div>
          <button type="button" class="btn-pri assign-this-sub" data-teacher="${esc(t.fullName)}" data-teacher-id="${esc(t._id)}" style="padding:6px 14px;font-size:12px;flex-shrink:0">
            Assign Substitute
          </button>
        </div>`;
      }).join('');

      // Bind assign buttons
      listEl.querySelectorAll('.assign-this-sub').forEach(btn => {
        btn.addEventListener('click', async () => {
          const subName = btn.dataset.teacher;
          const subId = btn.dataset.teacherId;
          const curDate = backdrop.querySelector('#sub-target-date')?.value || todayStr;
          const assignTask = async () => {
            await apiCall('POST', '/timetable/assign-substitute', {
              classId: getSelectedClassId(),
              className: targetSection,
              date: curDate,
              day: dayName,
              period: pNum,
              originalTeacher,
              substituteTeacher: subName,
              substituteTeacherId: subId,
              subject: entry.subject,
              room: entry.room,
              reason: `Substitution for ${originalTeacher}`
            });
            await loadSubstitutionsAndLeaves();
            render();
          };
          try {
            if (typeof withBtn === 'function') {
              await withBtn(btn, { busy: 'Assigning…', done: 'Assigned', doneMs: 700, onDone: cleanup }, assignTask);
            } else {
              await assignTask();
              cleanup();
            }
          } catch (_) {
            if (typeof dbToast === 'function') dbToast('Unable to assign the substitute right now. Please try again.', 'error');
          }
        });
      });
    } catch (err) {
      listEl.innerHTML = `<div style="text-align:center;padding:20px;color:#ef4444;font-size:12px">Error fetching free teachers: ${esc(err.message)}</div>`;
    }
  }

  fetchFreeCandidates(todayStr);

  backdrop.querySelector('#sub-target-date')?.addEventListener('change', e => {
    fetchFreeCandidates(e.target.value);
  });
}

// ── Modal Field Builders (with 12-hour labels & no Pundefined) ──
function field(name, label, value, options = []) {
  if (options.length) {
    const isRoom = name === 'room';
    const roomBrowseBtn = isRoom
      ? `<button type="button" id="browse-rooms-btn" style="background:none;border:none;color:var(--gM,#10b981);cursor:pointer;padding:0;font-size:11px;font-weight:700;text-decoration:underline;">Browse Facility Rooms 🔍</button>`
      : '';
    return `<label>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">
        <span>${esc(label)}</span>
        ${roomBrowseBtn}
      </div>
      <select id="entry-${name}" name="${name}">
        <option value="">Select ${esc(label.toLowerCase())}</option>
        ${options.map(x => {
          const val = typeof x === 'object' ? x.value : x;
          const text = typeof x === 'object' ? x.text : x;
          return `<option value="${esc(val)}" ${String(val) === String(value) ? 'selected' : ''}>${esc(text)}</option>`;
        }).join('')}
      </select>
      <span class="field-error" data-error="${name}"></span>
    </label>`;
  }
  const isNum = name === 'duration';
  return `<label>
    ${esc(label)}
    <input id="entry-${name}" name="${name}" ${isNum ? 'type="number" min="1" max="8"' : ''} value="${esc(value || (isNum ? 1 : ''))}" autocomplete="off">
    <span class="field-error" data-error="${name}"></span>
  </label>`;
}

function openBlankMatrix() {
  state.showEmptyGrid = true;
  if (!state.showEmptyGridSections) state.showEmptyGridSections = new Set();
  if (state.filterSection) state.showEmptyGridSections.add(state.filterSection);
  const activeTab = window.workspace?.getActiveTab();
  if (activeTab && state.tabData && state.tabData[activeTab.id]) {
    state.tabData[activeTab.id].showEmptyGrid = true;
  }
  render();
  notify('Blank timetable matrix ready. Click any (+) slot to allocate.', 'info');
}
window.openBlankMatrix = openBlankMatrix;

function openEntryModal(entry = null, preset = {}) {
  if (state.modalBusy) return;
  if (isReadOnlyMode()) {
    return notify('Timetable is currently read-only in Production mode. Switch to Development to edit.', 'warn');
  }
  if (entry && !entry.id && entry._id) {
    entry.id = String(entry._id);
  }
  state.selectedId = entry?.id || entry?._id || null;
  const isComb = entry && (entry.type === 'Combined' || (Array.isArray(entry.combinedWith) && entry.combinedWith.length > 0));
  const current = entry ? {
    ...entry,
    type: entry.type || (entry.isLab ? 'Lab' : (isComb ? 'Combined' : 'Theory')),
    combinedWith: Array.isArray(entry.combinedWith) ? entry.combinedWith : []
  } : {
    day: preset.day || 'Monday',
    period: preset.period || (PERIODS[0]?.[0] || 'P1'),
    duration: preset.duration || 1,
    subject: preset.subject || '',
    teacher: preset.teacher || '',
    room: preset.room || '',
    section: preset.section || state.filterSection,
    type: 'Theory',
    combinedWith: [],
    comment: ''
  };

  const modal = $('#slot-modal');
  if (!modal) return;
  const saveBtn = modal.querySelector('#save-slot');
  modal.querySelector('#modal-title').textContent = entry ? 'Edit Timetable Entry' : 'Add Timetable Entry';
  const modalSub = modal.querySelector('.modal-sub');
  if (modalSub) {
    modalSub.textContent = entry
      ? 'Modify teaching faculty, room, and period duration for this slot.'
      : 'Allocate teaching faculty, room, and period duration for the selected section.';
  }
  if (saveBtn) {
    saveBtn.textContent = entry ? 'Update Entry' : 'Save Entry';
  }

  // Target class & department-scoped subjects (Change 1, 3, 5, 8)
  const targetSection = current.section || state.filterSection;
  const currentClass = (_masterData.classes || []).find(c => c.name === targetSection || String(c._id) === String(targetSection));

  const cDeptId = currentClass && currentClass.deptId ? String(currentClass.deptId?._id || currentClass.deptId) : '';
  const cDeptObj = cDeptId ? (_masterData.departments || []).find(d => String(d._id) === cDeptId) : null;
  const cDeptCode = cDeptObj ? (cDeptObj.code || cDeptObj.name) : '';

  const allSubjects = _masterData.subjects || [];
  // Build enriched subject list with all department subjects, tagged with dept and grouping
  const enrichedSubjects = allSubjects.map(s => {
    const sDeptId = String(s.deptId?._id || s.deptId || '');
    const dObj = (_masterData.departments || []).find(d => String(d._id) === sDeptId);
    const deptCode = s.deptCode || (s.deptId && typeof s.deptId === 'object' && s.deptId.code) || (dObj ? (dObj.code || dObj.name) : '');
    const isClassDept = Boolean(cDeptId && sDeptId && cDeptId === sDeptId);
    const group = cDeptId
      ? (isClassDept ? (cDeptCode ? `${cDeptCode} (Class Dept)` : 'Department Subjects') : (deptCode ? `${deptCode} Subjects` : 'Other Department Subjects'))
      : (deptCode ? `${deptCode} Subjects` : 'All Subjects');
    return {
      ...s,
      _deptCode: deptCode,
      _isClassDept: isClassDept,
      _group: group
    };
  });

  // Sort: Class department subjects first, then others
  enrichedSubjects.sort((a, b) => {
    if (a._isClassDept && !b._isClassDept) return -1;
    if (!a._isClassDept && b._isClassDept) return 1;
    const gCompare = (a._group || '').localeCompare(b._group || '');
    if (gCompare !== 0) return gCompare;
    const aLabel = (a.code || a.shortName || a.name || '').toLowerCase();
    const bLabel = (b.code || b.shortName || b.name || '').toLowerCase();
    return aLabel.localeCompare(bLabel);
  });

  let filteredSubjects = enrichedSubjects.length ? enrichedSubjects : (_masterData.subjects || []);

  const currentSubjDisplay = formatSubjectDisplay(current.subject);

  // Format period options with full 12-hour times
  const periodOptions = PERIODS.map(p => ({
    value: p[0],
    text: `${p[3] || p[0]} (${format12h(p[1])} – ${format12h(p[2])})`
  }));

  const activeCombined = Array.isArray(current.combinedWith) ? current.combinedWith : [];

  const pNum = parseInt((current.period || 'P1').replace(/\D/g, ''), 10) || 1;
  const sub = (state.substitutions || []).find(s =>
    (s.day === current.day) && (Number(s.period) === pNum || s.periodCode === current.period)
  );
  const teacherOnLeave = !sub && (state.activeLeaves || []).find(l =>
    (l.teacherName || '').toLowerCase() === (current.teacher || '').toLowerCase()
  );

  let bannerHtml = '';
  if (sub) {
    bannerHtml = `<div style="grid-column: span 2; background:#fffbeb; border:1px solid #fde68a; border-radius:10px; padding:10px 14px; font-size:12px; color:#92400e; margin-bottom:6px">
      <b><re-icon icon="refresh"></re-icon> Active Substitute Assignment:</b> Original: ${esc(sub.originalTeacher || current.teacher)} <re-icon icon="arrow-right"></re-icon> Substitute: <b>${esc(sub.substituteTeacher)}</b> (${esc(sub.status || 'Active')})
      <div style="font-size:11px; color:#b45309; margin-top:2px"><re-icon icon="alert-triangle"></re-icon> Modifying this slot's timing or faculty directly may conflict with the registered leave substitution record.</div>
    </div>`;
  } else if (teacherOnLeave) {
    bannerHtml = `<div style="grid-column: span 2; background:#fff1f2; border:1px solid #fecaca; border-radius:10px; padding:10px 14px; font-size:12px; color:#991b1b; margin-bottom:6px">
      <b><re-icon icon="tree"></re-icon> Faculty on Approved Leave:</b> ${esc(current.teacher)} is on approved ${esc(teacherOnLeave.leaveType || 'Leave')}. Right-click this slot on the grid to find and assign an available substitute.
    </div>`;
  }

  // Resilient section and room option lists that always preserve current values
  const sectionsList = Array.isArray(SECTIONS) ? SECTIONS.slice() : [];
  if (current.section && !sectionsList.includes(current.section)) {
    sectionsList.unshift(current.section);
  }

  const roomsList = Array.isArray(ROOMS) ? ROOMS.slice() : [];
  if (current.room && !roomsList.includes(current.room)) {
    roomsList.unshift(current.room);
  }

  const slotBannerHtml = `
    <div class="slot-summary-box" style="grid-column:span 2;display:flex;align-items:center;justify-content:space-between;background:var(--gP,#f4f7f4);border:1px solid var(--br);border-radius:10px;padding:10px 14px;margin-bottom:8px">
      <div style="font-size:13px;color:var(--td)">
        ${entry ? 'Edit Timetable slot for' : 'Select Timetable slot for'} <b id="slot-banner-code" style="color:var(--gD,#1b5e20);font-size:13.5px">${esc(current.period)} · ${esc(current.day)}</b>
        <button type="button" class="slot-change-btn" id="toggle-slot-time-fields" style="background:none;border:none;color:var(--gM,#388e3c);font-weight:700;cursor:pointer;text-decoration:underline;margin-left:8px;font-size:12.5px;padding:0">(change)</button>
      </div>
      <span class="pill pri" style="font-size:11px">${esc(current.section || state.filterSection || 'Class')}</span>
    </div>
    <div id="slot-time-fields-wrap" style="display:none;grid-column:span 2;background:#fff;border:1px dashed var(--br);border-radius:10px;padding:10px 12px;margin-bottom:8px">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        ${field('day', 'Day', current.day, DAYS)}
        ${field('period', 'Start Period', current.period, periodOptions)}
      </div>
    </div>
  `;

  const initialSubjDoc = resolveMasterSubject(current);
  const blendEnabled = typeof isBlendFeatureEnabled === 'function' ? isBlendFeatureEnabled() : true;
  const initialIsActivity = Boolean(current.kind === 'activity' || current.type === 'activity' || current.activityId || current.activityLabel);
  const initialIsCombined = Boolean(current.kind === 'combined' || current.type === 'Combined' || activeCombined.length > 0);
  const initialIsLab = Boolean(!initialIsActivity && (current.kind === 'lab' || current.type === 'Lab' || current.isLab || (initialSubjDoc && (initialSubjDoc.type === 'Lab' || initialSubjDoc.component === 'lab'))));
  const initialKind = current.kind || (initialIsActivity ? 'activity' : (initialIsCombined ? 'combined' : (initialIsLab ? 'lab' : (Number(current.duration) === 2 ? 'double' : 'single'))));
  const initialPart = current.part || (initialIsLab ? 'lab' : (blendEnabled && initialSubjDoc && initialSubjDoc.isBlend ? 'theory' : 'single'));
  const fixedActs = (cDeptObj && Array.isArray(cDeptObj.fixedActivities)) ? cDeptObj.fixedActivities : [];
  const allDeptFixedActs = fixedActs.length ? fixedActs : (_masterData.departments || []).flatMap(d => Array.isArray(d.fixedActivities) ? d.fixedActivities : []);

  const canCoordinatorPin = isCurrentUserClassCoordinator(currentClass);

  modal.querySelector('.form-grid').innerHTML =
    bannerHtml +
    slotBannerHtml +
    field('section', 'Class / Section', current.section, sectionsList) +
    `<label>
      Kind *
      <select class="fc2 form-control" id="entry-kind" name="kind">
        <option value="single" ${initialKind === 'single' ? 'selected' : ''}>Single Period (1 hr)</option>
        <option value="double" ${initialKind === 'double' ? 'selected' : ''}>Double Period (2 hrs)</option>
        <option value="lab" ${initialKind === 'lab' ? 'selected' : ''}>Lab Block (3 hrs)</option>
        <option value="combined" ${initialKind === 'combined' ? 'selected' : ''}>Combined Class</option>
        <option value="activity" ${initialKind === 'activity' ? 'selected' : ''}>Fixed Activity</option>
      </select>
      <input type="hidden" id="entry-type" name="type" value="${esc(initialIsActivity ? 'activity' : (initialIsCombined ? 'Combined' : (initialIsLab ? 'Lab' : 'Theory')))}">
      <input type="hidden" id="entry-combined-group-id" name="combinedGroupId" value="${esc(current.combinedGroupId || '')}">
    </label>` +
    `<div style="display:flex;align-items:center;gap:8px;padding-top:24px;">
      <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--td);cursor:${canCoordinatorPin ? 'pointer' : 'not-allowed'};margin:0;" title="${canCoordinatorPin ? 'Pin slot against moves and auto-generator (Rule PER-12)' : 'Only the department coordinator may pin or unpin slots (Rule PER-12)'}">
        <input type="checkbox" name="pinned" id="entry-pinned" ${(current.pinned || initialKind === 'activity') ? 'checked' : ''} ${!canCoordinatorPin ? 'disabled' : ''} style="width:16px;height:16px;accent-color:var(--gM,#2e7d32);">
        <re-icon icon="pin" size="14"></re-icon> Pin slot ${canCoordinatorPin ? '' : '(Coordinator only)'}
      </label>
    </div>` +
    `<label id="entry-subject-field-label" style="position:relative;${initialKind === 'activity' ? 'display:none;' : ''}">
      Subject *
      <div class="tt-searchable-select-wrap" id="entry-subject-wrap">
        <input type="text" class="tt-searchable-input" id="entry-subject-search" placeholder="Search or select subject…" autocomplete="off" value="${esc(currentSubjDisplay)}">
        <input type="hidden" id="entry-subject" name="subject" value="${esc(current.subject || currentSubjDisplay)}">
        <div class="tt-searchable-dropdown" id="entry-subject-dropdown" style="display:none;"></div>
      </div>
      <span class="field-error" data-error="subject"></span>
    </label>` +
    `<label id="activity-picker-wrap" style="display:${initialKind === 'activity' ? 'block' : 'none'};">
      Fixed Activity *
      <select class="fc2 form-control" id="entry-activity" name="activityId">
        <option value="">Select department activity…</option>
        ${allDeptFixedActs.map(act => {
          const aid = String(act._id || act.id || act.label || act.name || '');
          const albl = act.label || act.name || '';
          const sel = (current.activityId && String(current.activityId) === aid) || (current.activityLabel && current.activityLabel === albl) || (current.subject && current.subject === albl);
          return `<option value="${esc(aid)}" data-label="${esc(albl)}" ${sel ? 'selected' : ''}>${esc(albl)}${act.periodsPerWeek ? ` (${act.periodsPerWeek}/wk)` : ''}</option>`;
        }).join('')}
      </select>
      <input type="hidden" id="entry-activity-label" name="activityLabel" value="${esc(current.activityLabel || '')}">
    </label>` +
    `<div id="blend-part-wrap" style="display:${blendEnabled && initialSubjDoc && initialSubjDoc.isBlend && initialKind !== 'activity' ? 'block' : 'none'};grid-column:span 2;background:var(--gP,#f8fafc);border:1px solid var(--br);border-radius:10px;padding:10px 12px;">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
        <div style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700;color:var(--td);">
          <span>Blend Part:</span>
          <select class="fc2" id="entry-blend-part" name="part" style="padding:4px 10px;font-size:12px;width:auto;">
            <option value="theory" ${initialPart !== 'lab' ? 'selected' : ''}>Theory Part</option>
            <option value="lab" ${initialPart === 'lab' ? 'selected' : ''}>Lab Part (3 hrs)</option>
          </select>
        </div>
        <div id="blend-teachers-summary" style="font-size:11.5px;color:var(--tmu);display:flex;gap:10px;flex-wrap:wrap;"></div>
      </div>
    </div>` +
    `<label style="position:relative;">
      Teaching Faculty <span id="teacher-req-star">${initialKind === 'activity' ? '(Optional)' : '*'}</span>
      <div class="tt-searchable-select-wrap" id="entry-teacher-wrap">
        <input type="text" class="tt-searchable-input" id="entry-teacher-search" placeholder="Search or select teaching faculty…" autocomplete="off" value="${esc(current.teacher || '')}">
        <input type="hidden" id="entry-teacher" name="teacher" value="${esc(current.teacher || '')}">
        <div class="tt-searchable-dropdown" id="entry-teacher-dropdown" style="display:none;"></div>
      </div>
      <span class="field-error" data-error="teacher"></span>
    </label>` +
    field('room', 'Classroom / Lab', current.room, roomsList) +
    `<div id="combined-chip-group" style="${initialKind === 'combined' ? 'grid-column: span 2;' : 'display:none; grid-column: span 2;'}">
      <div id="combined-permission-note" style="margin-bottom:6px;"></div>
      <div id="combined-strip-mount"></div>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:6px;flex-wrap:wrap;">
        <label style="font-size:11px;font-weight:700;color:var(--tmu);margin:0;">
          Combined Participating Sections (Rule PER-8: Same Timing Set only)
        </label>
        <label style="font-size:11.5px;font-weight:600;color:var(--td);display:inline-flex;align-items:center;gap:6px;margin:0;">
          <span>Combined Span (PER-15):</span>
          <select id="entry-combined-duration" class="fc2" style="padding:3px 8px;font-size:11.5px;width:auto;">
            <option value="1" ${Number(current.duration || 1) === 1 ? 'selected' : ''}>1 Period</option>
            <option value="2" ${Number(current.duration || 1) === 2 ? 'selected' : ''}>2 Periods (Double)</option>
            <option value="3" ${Number(current.duration || 1) === 3 ? 'selected' : ''}>3 Periods (Combined Lab)</option>
          </select>
        </label>
      </div>
      <div id="combined-chips" style="display:flex;flex-wrap:wrap;gap:6px;padding:4px 0 10px;">
        ${sectionsList.filter(s => s !== current.section).map(sec => {
          const isSelected = activeCombined.includes(sec);
          const targetClass = (_masterData.classes || []).find(c => c.name === sec || String(c._id) === String(sec));
          const targetTimingSet = timingSetForClassDoc(targetClass);
          const currentTimingSet = timingSetForClassDoc(currentClass);
          const isSameTimingSet = String(targetTimingSet) === String(currentTimingSet);
          const setBadge = `<span style="font-size:9.5px;padding:1px 4px;border-radius:3px;background:${isSameTimingSet ? '#dcfce7' : '#fef3c7'};color:${isSameTimingSet ? '#166534' : '#92400e'};margin-left:4px;">${esc(targetTimingSet)}</span>`;

          return `<button type="button" class="chip-btn ${isSelected ? 'selected' : ''}" data-section="${esc(sec)}">
            ${esc(sec)} ${setBadge} <span class="chip-check">${isSelected ? '<re-icon icon="check"></re-icon>' : '+'}</span>
          </button>`;
        }).join('')}
      </div>
    </div>` +
    field('comment', 'Notes / Comment', current.comment || '');

  // Toggle slot time fields on (change)
  const toggleBtn = modal.querySelector('#toggle-slot-time-fields');
  const timeFieldsWrap = modal.querySelector('#slot-time-fields-wrap');
  toggleBtn?.addEventListener('click', () => {
    const isHidden = timeFieldsWrap.style.display === 'none';
    timeFieldsWrap.style.display = isHidden ? 'block' : 'none';
    toggleBtn.textContent = isHidden ? '(hide)' : '(change)';
  });

  const typeSelect = modal.querySelector('#entry-type');
  const chipGroup = modal.querySelector('#combined-chip-group');
  const roomSelect = modal.querySelector('#entry-room');
  const kindSelect = modal.querySelector('#entry-kind');
  const pinnedCheckbox = modal.querySelector('#entry-pinned');
  const blendWrap = modal.querySelector('#blend-part-wrap');
  const blendPartSelect = modal.querySelector('#entry-blend-part');
  const blendTeachersSummary = modal.querySelector('#blend-teachers-summary');
  const combDurationSelect = modal.querySelector('#entry-combined-duration');
  const actPickerWrap = modal.querySelector('#activity-picker-wrap');
  const actSelect = modal.querySelector('#entry-activity');
  const actLabelHidden = modal.querySelector('#entry-activity-label');
  const subjLabelEl = modal.querySelector('#entry-subject-field-label');
  const teacherReqStar = modal.querySelector('#teacher-req-star');
  const searchInput = modal.querySelector('#entry-subject-search');
  const hiddenInput = modal.querySelector('#entry-subject');
  const dropdownEl = modal.querySelector('#entry-subject-dropdown');
  const teacherSearchInput = modal.querySelector('#entry-teacher-search');
  const teacherHidden = modal.querySelector('#entry-teacher');
  const teacherDropdownEl = modal.querySelector('#entry-teacher-dropdown');

  // Pre-load class assignments for auto-filling faculty, blend info & hall
  let classAssignments = Array.isArray(_masterData.assignmentsByClass?.[String(currentClass?._id || '')])
    ? _masterData.assignmentsByClass[String(currentClass._id)]
    : [];
  if (currentClass && currentClass._id) {
    ensureClassAssignmentsLoaded(currentClass._id).then(asgns => {
      classAssignments = asgns || [];
      refreshBlendSummary();
    }).catch(() => {});
  }

  const computeTeacherBusyAndLoad = (t, slotDay, slotPeriodNum, span, isLab) => {
    const name = t.fullName || t.name || t.username || '';
    const tId = String(t._id || t.id || name);
    const ctx = buildClientRuleContext(state.entries);
    const classMap = new Map((ctx.classes || []).map(c => [String(c.id || c._id), c]));
    const candSetCode = timingSetForClassDoc(currentClass);
    const candSlotObj = { day: slotDay, period: slotPeriodNum, span, kind: isLab ? 'lab' : (span === 2 ? 'double' : 'single') };
    const candIv = window.TTTime && typeof window.TTTime.getSlotInterval === 'function'
      ? window.TTTime.getSlotInterval(candSlotObj, candSetCode)
      : null;

    // Cross-class & cross-timing-set clock overlap check
    let busyReason = '';
    const allPlaced = [...(ctx.slots || []), ...(ctx.productionSlots || [])];
    for (const other of allPlaced) {
      if (!other) continue;
      if (state.selectedId && String(other.id || other._id) === String(state.selectedId)) continue;
      if (current.combinedGroupId && other.combinedGroupId && String(other.combinedGroupId) === String(current.combinedGroupId)) continue;
      if (String(other.day || '').toLowerCase() !== String(slotDay || '').toLowerCase()) continue;
      const otid = String(other.teacherId || other.teacherTrackId || other.teacher || '');
      const otName = String(other.teacher || '').toLowerCase();
      if (otid !== tId && otName !== name.toLowerCase()) continue;

      const otherClass = classMap.get(String(other.classId));
      const otherSet = other.timingSetCode || timingSetForClassDoc(otherClass);
      const overlaps = (candIv && window.TTTime && typeof window.TTTime.getSlotInterval === 'function')
        ? (() => {
            const oIv = window.TTTime.getSlotInterval(other, otherSet);
            return candIv && oIv && candIv.startMin < oIv.endMin && oIv.startMin < candIv.endMin;
          })()
        : (Number(other.period) === slotPeriodNum);
      if (overlaps) {
        busyReason = `Busy: ${otherClass?.name || other.className || 'Class'} P${other.period}`;
        break;
      }
    }

    // Approved leaves check
    if (!busyReason && Array.isArray(state.activeLeaves)) {
      const onLeave = state.activeLeaves.find(l =>
        (l.teacherId && String(l.teacherId) === tId)
        || ((l.teacherName || '').toLowerCase() === name.toLowerCase())
      );
      if (onLeave) busyReason = `On Leave (${onLeave.leaveType || 'Approved'})`;
    }

    // STF-12 Teacher unavailability check
    if (!busyReason && Array.isArray(t.unavailableSlots)) {
      const first = slotPeriodNum;
      const last = slotPeriodNum + Math.max(1, span) - 1;
      const hitUnavail = t.unavailableSlots.find(u =>
        u && String(u.day || '').toLowerCase() === String(slotDay || '').toLowerCase()
        && Number(u.period) >= first && Number(u.period) <= last
      );
      if (hitUnavail) busyReason = `Unavailable (${slotDay} P${hitUnavail.period})`;
    }

    // Institutional workload calculation across all classes + STF-9 deduction
    const desig = t.designation || 'Faculty';
    const polMap = getWorkloadPolicyForDept(t.deptId || currentClass?.deptId);
    const pol = polMap[desig] || polMap[desig.toLowerCase()] || {};
    const weeklyMax = pol.weeklyMax || pol.maxPerWeek || 24;
    const floorLoad = pol.floor || pol.floorLoad || 8;
    const deduction = Array.isArray(t.responsibilities)
      ? t.responsibilities.reduce((acc, r) => acc + (Number(r?.workloadPeriodsPerWeek) || 0), 0)
      : 0;
    const allowedMax = Math.max(floorLoad, weeklyMax - deduction);

    let totalLoad = 0;
    if (window.TTRules && typeof window.TTRules.computeWorkloadForTeacher === 'function') {
      const wl = window.TTRules.computeWorkloadForTeacher(tId, ctx.workloadSlots || [], classMap, polMap);
      totalLoad = wl.totalLoad || 0;
    }

    if (!busyReason && totalLoad + span > allowedMax && (!current.teacherId || String(current.teacherId) !== tId)) {
      busyReason = `Limit (${totalLoad} / ${allowedMax})`;
    }

    return { tId, name, desig, totalLoad, allowedMax, busyReason };
  };

  const getCurrentSelectedSpan = () => {
    const k = kindSelect?.value || 'single';
    if (k === 'lab') return 3;
    if (k === 'double') return 2;
    if (k === 'combined') return Number(combDurationSelect?.value || 1);
    return 1;
  };

  const getSelectedCombinedSections = () => Array.from(modal.querySelectorAll('#combined-chips .chip-btn.selected')).map(el => el.dataset.section).filter(Boolean);

  const updateRoomOptions = (isLabOnly) => {
    if (!roomSelect) return;
    const currentVal = roomSelect.value || current.room || '';
    const k = kindSelect?.value || 'single';
    const isCombined = k === 'combined';
    const slotDay = modal.querySelector('[name="day"]')?.value || current.day;
    const slotPeriod = modal.querySelector('[name="period"]')?.value || current.period;
    const slotPeriodNum = parseInt(String(slotPeriod).replace(/\D/g, ''), 10) || 1;
    const span = getCurrentSelectedSpan();
    const candSetCode = timingSetForClassDoc(currentClass);
    const candIv = window.TTTime && typeof window.TTTime.getSlotInterval === 'function'
      ? window.TTTime.getSlotInterval({ day: slotDay, period: slotPeriodNum, span }, candSetCode)
      : null;

    // D11: Keep ordering & informational status text; show every registered hall without hiding/disabling
    const roomList = (_masterData.rooms || []).slice();
    const isRoomLab = r => Boolean(r && (r.type === 'Lab' || (r.name && r.name.toLowerCase().includes('lab'))));

    // Informational busy hall lookup at target window across draft + production
    const ctx = buildClientRuleContext(state.entries);
    const classMap = new Map((ctx.classes || []).map(c => [String(c.id || c._id), c]));
    const busyRoomIds = new Map();
    const allPlaced = [...(ctx.slots || []), ...(ctx.productionSlots || [])];
    for (const other of allPlaced) {
      if (!other) continue;
      if (state.selectedId && String(other.id || other._id) === String(state.selectedId)) continue;
      if (current.combinedGroupId && other.combinedGroupId && String(other.combinedGroupId) === String(current.combinedGroupId)) continue;
      if (String(other.day || '').toLowerCase() !== String(slotDay || '').toLowerCase()) continue;
      const orId = String(other.roomId || other.hallId || other.room || '');
      if (!orId) continue;
      const otherClass = classMap.get(String(other.classId));
      const otherSet = other.timingSetCode || timingSetForClassDoc(otherClass);
      const overlaps = (candIv && window.TTTime && typeof window.TTTime.getSlotInterval === 'function')
        ? (() => {
            const oIv = window.TTTime.getSlotInterval(other, otherSet);
            return candIv && oIv && candIv.startMin < oIv.endMin && oIv.startMin < candIv.endMin;
          })()
        : (Number(other.period) === slotPeriodNum);
      if (overlaps) busyRoomIds.set(orId, otherClass?.name || 'Occupied');
    }

    const homeRoomId = currentClass?.roomId ? String(currentClass.roomId?._id || currentClass.roomId) : '';
    roomList.sort((a, b) => {
      const aAvail = !a.status || a.status === 'Available';
      const bAvail = !b.status || b.status === 'Available';
      if (aAvail !== bAvail) return aAvail ? -1 : 1;
      if (isLabOnly) {
        const aLab = isRoomLab(a);
        const bLab = isRoomLab(b);
        if (aLab !== bLab) return aLab ? -1 : 1;
      } else if (homeRoomId) {
        const aIsHome = String(a._id) === homeRoomId;
        const bIsHome = String(b._id) === homeRoomId;
        if (aIsHome !== bIsHome) return aIsHome ? -1 : 1;
      }
      const aBusy = busyRoomIds.has(String(a._id));
      const bBusy = busyRoomIds.has(String(b._id));
      if (!aBusy && bBusy) return -1;
      if (aBusy && !bBusy) return 1;
      return (a.hallNo || a.name || '').localeCompare(b.hallNo || b.name || '');
    });

    roomSelect.innerHTML = '<option value="">Select classroom / lab</option>' + roomList.map(r => {
      const rName = r.hallNo || r.name;
      const isHome = homeRoomId && !isLabOnly && String(r._id) === homeRoomId;
      const capText = r.capacity ? ` (Cap: ${r.capacity})` : '';
      const homeText = isHome ? ' ★ Home Hall' : '';
      const labText = isRoomLab(r) ? ' (Lab)' : '';
      const statusText = (r.status && r.status !== 'Available') ? ` [${r.status}]` : '';
      const busyIn = busyRoomIds.get(String(r._id));
      const busyText = busyIn ? ` — In use (${busyIn})` : '';
      return `<option value="${esc(rName)}" ${busyIn ? 'style="color:#991b1b;background:#fef2f2;"' : ''} ${String(rName).toLowerCase() === String(currentVal).toLowerCase() ? 'selected' : ''}>${esc(rName)}${homeText}${labText}${capText}${esc(statusText)}${esc(busyText)}</option>`;
    }).join('');

    // Auto-select home hall for new Theory entries if nothing was preselected
    if (!entry && !currentVal && homeRoomId && !isLabOnly && !isCombined) {
      const homeObj = roomList.find(r => String(r._id) === homeRoomId && !busyRoomIds.has(String(r._id)));
      if (homeObj) roomSelect.value = homeObj.hallNo || homeObj.name;
    }

    if (currentVal && !Array.from(roomSelect.options).some(o => o.value.toLowerCase() === currentVal.toLowerCase())) {
      const extraOpt = document.createElement('option');
      extraOpt.value = currentVal;
      extraOpt.textContent = currentVal;
      extraOpt.selected = true;
      roomSelect.appendChild(extraOpt);
    }
  };

  const refreshBlendSummary = () => {
    if (!blendWrap || !blendTeachersSummary) return;
    const subjDoc = resolveMasterSubject(hiddenInput?.value || searchInput?.value || '');
    if (!blendEnabled || !subjDoc || !subjDoc.isBlend || kindSelect?.value === 'activity') {
      blendWrap.style.display = 'none';
      return;
    }
    blendWrap.style.display = 'block';
    const subjId = String(subjDoc._id || subjDoc.id || '');
    const activeEntriesList = state.entries || [];
    const findPartTeacher = (targetPart) => {
      const activePart = blendPartSelect?.value || 'theory';
      if (activePart === targetPart && teacherHidden?.value) return teacherHidden.value;
      const slotMatch = activeEntriesList.find(e =>
        (!state.selectedId || String(e.id || e._id) !== String(state.selectedId))
        && (String(e.subjectId || '') === subjId || String(e.subject || '').toLowerCase() === (subjDoc.name || '').toLowerCase())
        && ((targetPart === 'lab') ? (e.part === 'lab' || e.kind === 'lab' || e.isLab) : (e.part === 'theory' || (!e.isLab && e.kind !== 'lab')))
        && e.teacher
      );
      if (slotMatch) return slotMatch.teacher;
      const asgnMatch = classAssignments.find(a =>
        String(a.subjectId || '') === subjId
        && (targetPart === 'lab' ? /lab/i.test(a.part || '') : !/lab/i.test(a.part || ''))
        && a.teacherName
      );
      return asgnMatch ? asgnMatch.teacherName : 'Unassigned';
    };
    const tTeach = findPartTeacher('theory');
    const lTeach = findPartTeacher('lab');
    blendTeachersSummary.innerHTML =
      `<span><b>Theory (${subjDoc.blendTheorySlots ?? 3}h):</b> ${esc(tTeach)}</span>` +
      `<span><b>Lab (${subjDoc.blendLabSlots ?? 3}h):</b> ${esc(lTeach)}</span>`;
  };

  const syncKindAndType = () => {
    const k = kindSelect?.value || 'single';
    const isActivity = k === 'activity';
    if (subjLabelEl) subjLabelEl.style.display = isActivity ? 'none' : '';
    if (actPickerWrap) actPickerWrap.style.display = isActivity ? 'block' : 'none';
    if (teacherReqStar) teacherReqStar.textContent = isActivity ? '(Optional)' : '*';

    if (isActivity) {
      if (blendWrap) blendWrap.style.display = 'none';
      if (typeSelect) typeSelect.value = 'activity';
      if (chipGroup) chipGroup.style.display = 'none';
      if (pinnedCheckbox) pinnedCheckbox.checked = true; // Rule PER-12: fixed activity pinned at once
      if (actSelect && actSelect.selectedOptions?.[0]) {
        const lbl = actSelect.selectedOptions[0].dataset.label || actSelect.selectedOptions[0].textContent || '';
        if (actLabelHidden) actLabelHidden.value = lbl;
        if (hiddenInput && lbl) hiddenInput.value = lbl;
      }
      updateRoomOptions(false);
    } else {
      const subjDoc = resolveMasterSubject(hiddenInput?.value || searchInput?.value || '');
      const isBlend = blendEnabled && Boolean(subjDoc && subjDoc.isBlend);
      const isLab = k === 'lab' || (k === 'combined' && ((isBlend && blendPartSelect?.value === 'lab') || (!isBlend && subjDoc && (subjDoc.type === 'Lab' || subjDoc.component === 'lab'))));
      if (k === 'combined') {
        if (typeSelect) typeSelect.value = 'Combined';
        if (chipGroup) { chipGroup.style.display = 'block'; chipGroup.style.gridColumn = 'span 2'; }
        updateRoomOptions(isLab);
      } else if (isLab || k === 'lab') {
        if (typeSelect) typeSelect.value = 'Lab';
        if (chipGroup) chipGroup.style.display = 'none';
        updateRoomOptions(true);
      } else {
        if (typeSelect) typeSelect.value = 'Theory';
        if (chipGroup) chipGroup.style.display = 'none';
        updateRoomOptions(false);
      }
      refreshBlendSummary();
    }
  };

  const updateBannerCode = () => {
    const dVal = modal.querySelector('[name="day"]')?.value || current.day;
    const pVal = modal.querySelector('[name="period"]')?.value || current.period;
    const codeEl = modal.querySelector('#slot-banner-code');
    if (codeEl) codeEl.textContent = `${pVal} · ${dVal}`;
    const k = kindSelect?.value || 'single';
    const subjDoc = resolveMasterSubject(hiddenInput?.value || '');
    const isLabNow = k === 'lab' || (k === 'combined' && ((blendEnabled && subjDoc?.isBlend && blendPartSelect?.value === 'lab') || (!(blendEnabled && subjDoc?.isBlend) && subjDoc?.type === 'Lab')));
    updateRoomOptions(isLabNow);
  };

  modal.querySelector('[name="day"]')?.addEventListener('change', updateBannerCode);
  modal.querySelector('[name="period"]')?.addEventListener('change', updateBannerCode);

  kindSelect?.addEventListener('change', syncKindAndType);
  combDurationSelect?.addEventListener('change', () => {
    updateRoomOptions(false);
  });
  blendPartSelect?.addEventListener('change', () => {
    if (kindSelect && kindSelect.value !== 'combined') {
      kindSelect.value = blendPartSelect.value === 'lab' ? 'lab' : 'single';
    }
    syncKindAndType();
    const targetPart = blendPartSelect.value;
    const subjDoc = resolveMasterSubject(hiddenInput?.value || '');
    if (subjDoc) {
      const subjId = String(subjDoc._id || subjDoc.id || '');
      const existingPart = (state.entries || []).find(e =>
        String(e.subjectId || '') === subjId
        && ((targetPart === 'lab') ? (e.part === 'lab' || e.kind === 'lab' || e.isLab) : (e.part === 'theory' || (!e.isLab && e.kind !== 'lab')))
        && e.teacher
      );
      if (existingPart && teacherHidden && teacherSearchInput) {
        teacherHidden.value = existingPart.teacher;
        teacherSearchInput.value = existingPart.teacher;
      }
    }
    refreshBlendSummary();
  });
  actSelect?.addEventListener('change', () => {
    const opt = actSelect.selectedOptions?.[0];
    const lbl = opt?.dataset?.label || '';
    if (actLabelHidden) actLabelHidden.value = lbl;
    if (hiddenInput) hiddenInput.value = lbl;
    if (pinnedCheckbox) pinnedCheckbox.checked = true;
  });

  syncKindAndType();
  updateRoomOptions(initialIsLab || (initialKind === 'combined' && initialPart === 'lab'));

  // Smart Room Picker trigger
  const browseRoomsBtn = modal.querySelector('#browse-rooms-btn');
  if (browseRoomsBtn) {
    browseRoomsBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const currentType = typeSelect?.value || current.type || 'Theory';
      const isLab = currentType === 'Lab' || Boolean(current.isLab);
      if (window.RoomPicker && typeof window.RoomPicker.open === 'function') {
        window.RoomPicker.open({
          slotType: currentType,
          isLab,
          classId: currentClass?._id,
          currentRoomId: current.roomId,
          onSelect: (selectedRoom) => {
            if (roomSelect) {
              let opt = Array.from(roomSelect.options).find(o => o.value === selectedRoom.hallNo);
              if (!opt) {
                opt = new Option(`${selectedRoom.hallNo} · ${selectedRoom.name || selectedRoom.category}`, selectedRoom.hallNo);
                roomSelect.add(opt);
              }
              roomSelect.value = selectedRoom.hallNo;
              roomSelect.setAttribute('data-room-id', selectedRoom._id);
              roomSelect.dispatchEvent(new Event('change', { bubbles: true }));
            }
          }
        });
      }
    });
  }

  const renderDropdownItems = (filterText = '', forceAll = false) => {
    const q = (filterText || '').toLowerCase().trim();

    const items = filteredSubjects.filter(s => {
      if (forceAll || !q) return true;
      const code = (s.code || '').toLowerCase();
      const sc = (s.shortName || '').toLowerCase();
      const name = (s.name || '').toLowerCase();
      const deptCode = (s._deptCode || '').toLowerCase();
      const group = (s._group || '').toLowerCase();
      const displayLabel = `${code} ${sc}`.trim().toLowerCase();
      const allText = `${code} ${sc} ${name} ${deptCode} ${group}`.trim().toLowerCase();

      if (displayLabel.includes(q) || allText.includes(q) || code.includes(q) || sc.includes(q) || name.includes(q) || deptCode.includes(q)) {
        return true;
      }
      const words = q.split(/\s+/).filter(Boolean);
      return words.length > 0 && words.every(w => allText.includes(w));
    });

    if (!items.length) {
      dropdownEl.innerHTML = '<div style="padding:10px 14px;color:var(--tmu);font-size:12px;">No matching subjects found</div>';
      return;
    }

    let lastGroup = null;
    let html = '';
    items.forEach(s => {
      if (s._group && s._group !== lastGroup) {
        lastGroup = s._group;
        html += `<div class="tt-searchable-group-header" style="padding:6px 14px;font-size:11px;font-weight:700;color:var(--tmu);background:var(--gP,#f8fafc);border-top:1px solid var(--br);border-bottom:1px solid var(--br);text-transform:uppercase;letter-spacing:0.5px;position:sticky;top:0;z-index:2;">${esc(s._group)}</div>`;
      }
      const code = s.code || '';
      const sc = s.shortName || s.name || '';
      const displayLabel = `${code} ${sc}`.trim();
      const isSelected = hiddenInput.value && (
        hiddenInput.value.toLowerCase() === displayLabel.toLowerCase() ||
        hiddenInput.value.toLowerCase() === (s.name || '').toLowerCase() ||
        hiddenInput.value.toLowerCase() === (s.code || '').toLowerCase()
      );
      const deptBadge = s._deptCode ? `<span style="font-size:10px;font-weight:700;padding:1px 6px;border-radius:4px;background:${s._isClassDept ? 'var(--gLt,#e8f5e9)' : '#f1f5f9'};color:${s._isClassDept ? 'var(--gD,#1b5e20)' : '#475569'};border:1px solid ${s._isClassDept ? 'var(--gM,#a5d6a7)' : '#cbd5e1'};margin-left:6px;">${esc(s._deptCode)}</span>` : '';

      html += `<div class="tt-searchable-item ${isSelected ? 'selected active' : ''}" data-subj-id="${esc(s._id)}" data-subj-name="${esc(s.name)}" data-subj-display="${esc(displayLabel)}" data-subj-type="${esc(s.type || 'Theory')}">
        <div style="display:flex;flex-direction:column;gap:2px;flex:1;min-width:0;">
          <div style="display:flex;align-items:center;">
            <span style="font-weight:700;color:var(--td);">${esc(displayLabel)}</span>
            ${deptBadge}
            ${(blendEnabled && s.isBlend) ? '<span style="font-size:9.5px;font-weight:700;padding:1px 5px;border-radius:4px;background:#f3e8ff;color:#7e22ce;margin-left:4px;">Blend</span>' : ''}
          </div>
          <span style="font-size:11px;color:var(--tmu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(s.name)}</span>
        </div>
        ${isSelected ? '<span style="color:var(--gM,#2e7d32);font-weight:700;margin-left:8px;"><re-icon icon="check" size="14"></re-icon></span>' : ''}
      </div>`;
    });
    dropdownEl.innerHTML = html;

    dropdownEl.querySelectorAll('.tt-searchable-item').forEach(item => {
      const onSelect = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const displayLabel = item.dataset.subjDisplay;
        const subjName = item.dataset.subjName;
        const subjType = item.dataset.subjType;
        const subjId = item.dataset.subjId;

        hiddenInput.value = displayLabel;
        searchInput.value = displayLabel;
        dropdownEl.style.display = 'none';

        const sDoc = resolveMasterSubject({ subjectId: subjId, subject: subjName });
        const sIsBlend = blendEnabled && Boolean(sDoc?.isBlend);
        const isLab = !sIsBlend && isLabSubject({ type: subjType, subject: subjName, shortName: displayLabel });
        if (sIsBlend && blendPartSelect) {
          blendPartSelect.value = 'theory';
        }
        if (kindSelect && kindSelect.value !== 'combined') {
          kindSelect.value = isLab ? 'lab' : 'single';
        }
        syncKindAndType();

        // Auto Assign teacher and Hall from class assignments or home room
        const activePart = sIsBlend ? (blendPartSelect?.value || 'theory') : (isLab ? 'lab' : 'theory');
        const matchAssign = classAssignments.find(a =>
          ((subjId && String(a.subjectId) === String(subjId)) || (a.subjectName && a.subjectName.toLowerCase() === subjName.toLowerCase()))
          && (!sIsBlend || (activePart === 'lab' ? /lab/i.test(a.part || '') : !/lab/i.test(a.part || '')))
        ) || classAssignments.find(a =>
          (subjId && String(a.subjectId) === String(subjId)) || (a.subjectName && a.subjectName.toLowerCase() === subjName.toLowerCase())
        );

        if (matchAssign) {
          if (matchAssign.teacherName) {
            const tSearch = modal.querySelector('#entry-teacher-search');
            const tHidden = modal.querySelector('#entry-teacher');
            if (tSearch) tSearch.value = matchAssign.teacherName;
            if (tHidden) tHidden.value = matchAssign.teacherName;
          }
          if (roomSelect && matchAssign.hallNo) {
            let opt = Array.from(roomSelect.options).find(o => o.value.toLowerCase() === matchAssign.hallNo.toLowerCase());
            if (opt) roomSelect.value = opt.value;
          }
        }
        refreshBlendSummary();
      };

      item.addEventListener('mousedown', onSelect);
      item.addEventListener('click', onSelect);
    });
  };

  searchInput?.addEventListener('focus', () => {
    if (teacherDropdownEl) teacherDropdownEl.style.display = 'none';
    dropdownEl.style.display = 'block';
    renderDropdownItems('', true);
    try { searchInput.select(); } catch (_) {}
  });

  searchInput?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (teacherDropdownEl) teacherDropdownEl.style.display = 'none';
    dropdownEl.style.display = 'block';
    renderDropdownItems('', true);
  });

  searchInput?.addEventListener('input', (e) => {
    if (teacherDropdownEl) teacherDropdownEl.style.display = 'none';
    dropdownEl.style.display = 'block';
    const text = e.target.value;
    if (!text.trim()) {
      hiddenInput.value = '';
    }
    renderDropdownItems(text, false);
  });

  searchInput?.addEventListener('blur', () => {
    setTimeout(() => {
      if (hiddenInput.value) {
        searchInput.value = hiddenInput.value;
      } else {
        const found = filteredSubjects.find(s => {
          const displayLabel = `${s.code || ''} ${s.shortName || s.name || ''}`.trim().toLowerCase();
          return displayLabel === (searchInput.value || '').trim().toLowerCase() ||
                 (s.name || '').trim().toLowerCase() === (searchInput.value || '').trim().toLowerCase() ||
                 (s.code || '').trim().toLowerCase() === (searchInput.value || '').trim().toLowerCase();
        });
        if (found) {
          const displayLabel = `${found.code || ''} ${found.shortName || found.name || ''}`.trim();
          hiddenInput.value = displayLabel;
          searchInput.value = displayLabel;
          syncKindAndType();
        } else {
          searchInput.value = '';
          hiddenInput.value = '';
        }
      }
    }, 200);
  });

  // ── Searchable Teacher Dropdown Logic (Clock Overlap Across Timing Sets & Load X / Y) ──

  const teachersList = (_masterData.teachers && _masterData.teachers.length)
    ? _masterData.teachers
    : TEACHERS.map(name => ({ fullName: name, name }));

  const renderTeacherDropdownItems = (filterText = '', forceAll = false) => {
    const q = (filterText || '').toLowerCase().trim();
    const slotDay = modal.querySelector('[name="day"]')?.value || current.day;
    const slotPeriod = modal.querySelector('[name="period"]')?.value || current.period;
    const slotPeriodNum = parseInt(String(slotPeriod).replace(/\D/g, ''), 10) || 1;
    const span = getCurrentSelectedSpan();
    const isLabNow = (kindSelect?.value === 'lab');

    const items = teachersList.filter(t => {
      if (forceAll || !q) return true;
      const tName = (t.fullName || t.name || t.username || '').toLowerCase();
      const tDesig = (t.designation || '').toLowerCase();
      const tDept = (t.deptCode || t.department || '').toLowerCase();
      const allText = `${tName} ${tDesig} ${tDept}`.toLowerCase();
      if (tName.includes(q) || allText.includes(q)) return true;
      const words = q.split(/\s+/).filter(Boolean);
      return words.length > 0 && words.every(w => allText.includes(w));
    });

    if (!items.length) {
      teacherDropdownEl.innerHTML = '<div style="padding:10px 14px;color:var(--tmu);font-size:12px;">No matching faculty found</div>';
      return;
    }

    const annotatedItems = items.map(t => {
      const dept = t.deptCode || (t.department ? t.department.replace(/engineering|department/gi, '').trim() : '');
      const info = computeTeacherBusyAndLoad(t, slotDay, slotPeriodNum, span, isLabNow);
      return {
        ...t,
        _name: info.name,
        _desig: info.desig,
        _dept: dept,
        _isBusy: Boolean(info.busyReason),
        _busyReason: info.busyReason,
        _loadInfo: ` · Load: ${info.totalLoad} / ${info.allowedMax}`
      };
    });

    // Free at clock window first, busy/greyed after
    annotatedItems.sort((a, b) => {
      if (!a._isBusy && b._isBusy) return -1;
      if (a._isBusy && !b._isBusy) return 1;
      return a._name.localeCompare(b._name);
    });

    teacherDropdownEl.innerHTML = annotatedItems.map(t => {
      const isSelected = teacherHidden.value && teacherHidden.value.toLowerCase() === t._name.toLowerCase();

      return `<div class="tt-searchable-item ${isSelected ? 'selected active' : ''} ${t._isBusy ? 'busy-faculty' : ''}" data-teacher-name="${esc(t._name)}" style="${t._isBusy ? 'opacity:0.55;background:#f8fafc;' : ''}">
        <div style="display:flex;flex-direction:column;gap:2px;flex:1;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span style="font-weight:700;color:var(--td);font-size:13px;">${esc(t._name)}</span>
            ${t._isBusy ? `<span class="pill red" style="font-size:9.5px;padding:1px 6px;background:#fee2e2;color:#b91c1c;">${esc(t._busyReason)}</span>` : ''}
          </div>
          <span style="font-size:11px;color:var(--tmu);">${esc(t._desig)}${t._dept ? ` · ${esc(t._dept)}` : ''}${esc(t._loadInfo)}</span>
        </div>
        ${isSelected ? '<span style="color:var(--gM,#2e7d32);font-weight:700;"><re-icon icon="check" size="14"></re-icon></span>' : ''}
      </div>`;
    }).join('');

    teacherDropdownEl.querySelectorAll('.tt-searchable-item').forEach(item => {
      const onSelect = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const tName = item.dataset.teacherName;
        teacherHidden.value = tName;
        teacherSearchInput.value = tName;
        teacherDropdownEl.style.display = 'none';
        refreshBlendSummary();
      };

      item.addEventListener('mousedown', onSelect);
      item.addEventListener('click', onSelect);
    });
  };

  teacherSearchInput?.addEventListener('focus', () => {
    if (dropdownEl) dropdownEl.style.display = 'none';
    teacherDropdownEl.style.display = 'block';
    renderTeacherDropdownItems('', true);
    try { teacherSearchInput.select(); } catch (_) {}
  });

  teacherSearchInput?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (dropdownEl) dropdownEl.style.display = 'none';
    teacherDropdownEl.style.display = 'block';
    renderTeacherDropdownItems('', true);
  });

  teacherSearchInput?.addEventListener('input', (e) => {
    if (dropdownEl) dropdownEl.style.display = 'none';
    teacherDropdownEl.style.display = 'block';
    const text = e.target.value;
    if (!text.trim()) {
      teacherHidden.value = '';
    }
    renderTeacherDropdownItems(text, false);
  });

  teacherSearchInput?.addEventListener('blur', () => {
    setTimeout(() => {
      if (teacherHidden.value) {
        teacherSearchInput.value = teacherHidden.value;
      } else {
        const found = teachersList.find(t => {
          const name = (t.fullName || t.name || t.username || '').toLowerCase();
          return name === (teacherSearchInput.value || '').trim().toLowerCase();
        });
        if (found) {
          const name = found.fullName || found.name || found.username;
          teacherHidden.value = name;
          teacherSearchInput.value = name;
        } else {
          teacherSearchInput.value = '';
          teacherHidden.value = '';
        }
      }
    }, 200);
  });

  // Handle outside clicks and Escape key to close open dropdowns
  const closeDropdownsOnOutsideClick = (e) => {
    if (!e.target.closest('#entry-subject-wrap')) {
      if (dropdownEl) dropdownEl.style.display = 'none';
    }
    if (!e.target.closest('#entry-teacher-wrap')) {
      if (teacherDropdownEl) teacherDropdownEl.style.display = 'none';
    }
  };

  const handleKeydownDropdowns = (e) => {
    if (e.key === 'Escape') {
      if (dropdownEl) dropdownEl.style.display = 'none';
      if (teacherDropdownEl) teacherDropdownEl.style.display = 'none';
    }
  };

  if (modal._closeDropdownsHandler) {
    document.removeEventListener('click', modal._closeDropdownsHandler);
  }
  if (modal._keydownDropdownsHandler) {
    document.removeEventListener('keydown', modal._keydownDropdownsHandler);
  }
  modal._closeDropdownsHandler = closeDropdownsOnOutsideClick;
  modal._keydownDropdownsHandler = handleKeydownDropdowns;
  document.addEventListener('click', closeDropdownsOnOutsideClick);
  document.addEventListener('keydown', handleKeydownDropdowns);

  const refreshCombinedStripUI = () => {
    const mountEl = modal.querySelector('#combined-strip-mount');
    const permEl = modal.querySelector('#combined-permission-note');
    const isComb = kindSelect?.value === 'combined';
    if (!isComb) {
      if (mountEl) mountEl.innerHTML = '';
      if (permEl) permEl.innerHTML = '';
      return;
    }
    const gHidden = modal.querySelector('#entry-combined-group-id');
    if (gHidden && !gHidden.value) gHidden.value = genObjectIdHex();
    const dVal = modal.querySelector('[name="day"]')?.value || current.day;
    const pVal = modal.querySelector('[name="period"]')?.value || current.period;
    const spanVal = getCurrentSelectedSpan();
    const rVal = roomSelect?.value || current.room || '';
    renderCombinedStrip(mountEl, currentClass, getSelectedCombinedSections(), dVal, pVal, spanVal, rVal);
    const subjDoc = resolveMasterSubject(hiddenInput?.value || searchInput?.value || '');
    const perm = canCurrentUserEditCombinedSubject(subjDoc);
    if (permEl) {
      permEl.innerHTML = perm.allowed
        ? ''
        : `<div style="padding:7px 10px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-size:11.5px;font-weight:600;"><re-icon icon="shield-alert" size="13"></re-icon> ${esc(perm.message)}</div>`;
    }
  };

  modal.querySelectorAll('.chip-btn').forEach(chip => {
    chip.addEventListener('click', () => {
      chip.classList.toggle('selected');
      const isSel = chip.classList.contains('selected');
      const checkSpan = chip.querySelector('.chip-check');
      if (checkSpan) checkSpan.innerHTML = isSel ? '<re-icon icon="check"></re-icon>' : '+';
      const subjDoc = resolveMasterSubject(hiddenInput?.value || '');
      const sIsBlend = blendEnabled && Boolean(subjDoc?.isBlend);
      const isLabNow = (sIsBlend && blendPartSelect?.value === 'lab') || (!sIsBlend && subjDoc?.type === 'Lab');
      updateRoomOptions(Boolean(isLabNow));
      refreshCombinedStripUI();
    });
  });

  ['#entry-kind', '#entry-day', '#entry-period', '#entry-room', '#entry-combined-duration', '#entry-blend-part'].forEach(sel => {
    modal.querySelector(sel)?.addEventListener('change', refreshCombinedStripUI);
  });
  refreshCombinedStripUI();

  const delBtn = modal.querySelector('#delete-slot');
  if (delBtn) delBtn.style.display = entry ? 'inline-flex' : 'none';
  const copyBtn = modal.querySelector('#copy-slot');
  if (copyBtn) copyBtn.style.display = entry ? 'inline-flex' : 'none';
  const stashBtn = modal.querySelector('#stash-slot');
  if (stashBtn) stashBtn.style.display = entry ? 'inline-flex' : 'none';
  if (saveBtn) saveBtn.textContent = entry ? 'Update Entry' : 'Save Entry';
  modal.style.display = 'flex';
  modal.style.zIndex = '750';
  modal.classList.add('open');
  setTimeout(() => modal.querySelector('select, input')?.focus(), 0);
}

function closeModal(id) {
  let resolved = id;
  if (resolved && typeof resolved === 'object' && ('target' in resolved || typeof resolved.preventDefault === 'function')) {
    const evTarget = resolved.currentTarget || resolved.target;
    resolved = evTarget && typeof evTarget.closest === 'function'
      ? evTarget.closest('.modal-bg, .modal-overlay, .modal-backdrop')
      : null;
  }
  const isNonSlot = resolved && resolved !== 'slot-modal' && !(typeof Element !== 'undefined' && resolved instanceof Element && resolved.id === 'slot-modal');
  if (isNonSlot) {
    if (window.MusterCoreModal && typeof window.MusterCoreModal.closeModal === 'function') {
      return window.MusterCoreModal.closeModal(resolved);
    }
    const target = typeof resolved === 'string' ? document.getElementById(resolved) : resolved;
    if (target && target.classList) {
      target.classList.remove('open');
      target.style.display = 'none';
    }
    return;
  }
  const modal = $('#slot-modal');
  if (modal) {
    if (window.MusterCoreModal && typeof window.MusterCoreModal.closeModal === 'function') {
      window.MusterCoreModal.closeModal(modal);
    } else {
      modal.classList.remove('open');
      modal.style.display = 'none';
    }
  }
  state.selectedId = null;
}
window.closeModal = closeModal;
window.openEntryModal = openEntryModal;

function readModal() {
  const form = $('#slot-modal');
  const value = name => form.querySelector(`[name="${name}"]`)?.value.trim() || '';
  const rawKind = value('kind') || 'single';
  const combinedWith = rawKind === 'combined'
    ? Array.from(form.querySelectorAll('#combined-chips .chip-btn.selected'))
        .map(el => el.dataset.section)
        .filter(Boolean)
    : [];

  const teacherName = value('teacher') || '';
  const tObj = resolveMasterTeacher(teacherName);
  const teacherId = tObj ? (tObj._id || null) : null;
  const teacherTrackId = tObj ? (tObj.trackId || '') : '';

  const activityId = rawKind === 'activity' ? (form.querySelector('#entry-activity')?.value || null) : null;
  const activityLabel = rawKind === 'activity' ? (form.querySelector('#entry-activity-label')?.value || form.querySelector('#entry-activity')?.selectedOptions?.[0]?.dataset?.label || '') : '';

  const subjectVal = rawKind === 'activity' ? (activityLabel || value('subject') || 'Fixed Activity') : (value('subject') || '');
  const sObj = rawKind === 'activity' ? null : resolveMasterSubject(subjectVal);
  const subjectId = sObj ? (sObj._id || null) : null;
  const isBlendSubj = (typeof isBlendFeatureEnabled === 'function' ? isBlendFeatureEnabled() : true) && Boolean(sObj && sObj.isBlend);

  const roomVal = value('room') || '';
  const rObj = resolveMasterRoom(roomVal);
  const roomId = rObj ? (rObj._id || null) : null;

  const partVal = rawKind === 'activity'
    ? 'single'
    : (isBlendSubj
        ? (form.querySelector('#entry-blend-part')?.value || (rawKind === 'lab' ? 'lab' : 'theory'))
        : ((rawKind === 'lab' || isLabSubject(sObj || subjectVal)) ? 'lab' : 'single'));

  let kind = rawKind;
  if (combinedWith.length > 0) kind = 'combined';
  const isLabFlag = (kind === 'lab') || (partVal === 'lab') || (!isBlendSubj && sObj && (sObj.type === 'Lab' || sObj.component === 'lab'));

  // Duration strictly by kind: double = 2, lab = 3, single/activity = 1, combined = 1|2 (or 3 if combined lab, PER-15)
  let duration = 1;
  if (kind === 'double') duration = 2;
  else if (kind === 'lab') duration = 3;
  else if (kind === 'combined') {
    const combDur = Number(form.querySelector('#entry-combined-duration')?.value || (isLabFlag ? 3 : 1));
    duration = isLabFlag ? 3 : Math.min(2, Math.max(1, combDur));
  } else {
    duration = 1;
  }

  let pinned = form.querySelector('[name="pinned"]')?.checked ?? false;
  if (kind === 'activity') pinned = true; // Rule PER-12: fixed activity pinned at once

  const typeVal = kind === 'activity' ? 'activity' : (kind === 'combined' ? 'Combined' : (isLabFlag ? 'Lab' : 'Theory'));

  return {
    id: state.selectedId || uid(),
    day: value('day'),
    period: value('period'),
    duration,
    kind,
    pinned,
    part: partVal,
    activityId,
    activityLabel,
    combinedGroupId: value('combinedGroupId') || null,
    subject: subjectVal,
    subjectId,
    teacher: teacherName,
    teacherId,
    teacherTrackId,
    room: roomVal,
    roomId,
    section: value('section'),
    type: typeVal,
    isLab: Boolean(isLabFlag),
    combinedWith,
    comment: value('comment'),
    academicYear: '',
    semester: '',
    status: 'draft'
  };
}

// ── Faculty Conflict & Teacher Timetable Full Detail Modal ──
let _currentFacultyConflict = null;
let _fcmSelectedPeriod = null;
let _fcmSelectedTeacher = null;

async function openFacultyConflictModal(conflict = null, candidate = null) {
  if (conflict) {
    _currentFacultyConflict = {
      conflict,
      candidate: candidate || (typeof readModal === 'function' ? readModal() : null)
    };
  } else if (!_currentFacultyConflict) {
    return;
  }

  const conf = _currentFacultyConflict.conflict || {};
  const cand = _currentFacultyConflict.candidate || {};
  const modal = document.getElementById('faculty-conflict-modal');
  if (!modal) return;

  _fcmSelectedPeriod = null;
  _fcmSelectedTeacher = null;
  const applyBtn = document.getElementById('fcm-apply-action-btn');
  if (applyBtn) {
    applyBtn.style.display = 'none';
    applyBtn.textContent = 'Apply Selection';
    applyBtn.onclick = fcmApplyAction;
  }

  const teacherName = conf.teacher || cand.teacher || 'Teaching Faculty';
  const day = conf.day || cand.day || 'Monday';
  const rawPeriod = conf.period || cand.period || 'P1';
  const pCode = String(rawPeriod).startsWith('P') ? String(rawPeriod) : `P${rawPeriod}`;
  const conflictingClass = conf.conflictingClass || conf.className || 'Another Class';
  const conflictingSubject = conf.conflictingSubject || conf.subject || '';
  const conflictingRoom = conf.conflictingRoom || conf.room || '';
  const targetClass = cand.section || cand.className || state.filterSection || 'Current Section';
  const targetSubject = cand.subjectName || cand.subject || 'Subject';
  const targetRoom = cand.room || 'Classroom';
  const targetDuration = cand.duration || 1;

  // Title & Subtitle
  const titleEl = document.getElementById('fcm-title');
  if (titleEl) titleEl.textContent = `Faculty Schedule Conflict: ${teacherName}`;

  const subtitleEl = document.getElementById('fcm-subtitle');
  if (subtitleEl) {
    subtitleEl.innerHTML = `<b>${escapeHtml(teacherName)}</b> is already assigned in <b>${escapeHtml(conflictingClass)}</b> on <b>${escapeHtml(day)}</b> during <b>${escapeHtml(pCode)} (${timeFor(pCode)})</b>.`;
  }

  const headerEl = document.getElementById('fcm-teacher-tt-header');
  if (headerEl) headerEl.textContent = `${teacherName} — Weekly Timetable Schedule`;

  // Comparison Banner Cards
  const comparisonEl = document.getElementById('fcm-comparison');
  if (comparisonEl) {
    comparisonEl.innerHTML = `
      <div class="fcm-comparison-grid">
        <div class="fcm-card target">
          <div class="fcm-card-hd">
            <span style="display:inline-flex;align-items:center;gap:5px;">
              <re-icon icon="clock" size="13"></re-icon> Attempted Allocation
            </span>
            <span style="background:#dcfce7;color:#166534;font-size:10.5px;padding:2px 8px;border-radius:6px;font-weight:700;">
              ${escapeHtml(targetClass)}
            </span>
          </div>
          <div style="font-size:14px;font-weight:800;color:#166534;margin-bottom:4px;">
            ${escapeHtml(targetSubject)}
          </div>
          <div style="font-size:12px;color:#15803d;display:flex;flex-direction:column;gap:3px;">
            <div><re-icon icon="calendar"></re-icon> <b>${escapeHtml(day)}</b> · ${escapeHtml(pCode)} (${timeFor(pCode)}) · ${targetDuration} Period${targetDuration > 1 ? 's' : ''}</div>
            <div><re-icon icon="map-pin"></re-icon> Room: <b>${escapeHtml(targetRoom)}</b></div>
            <div><re-icon icon="user"></re-icon> Faculty: <b>${escapeHtml(teacherName)}</b></div>
          </div>
        </div>
        <div class="fcm-card conflict">
          <div class="fcm-card-hd">
            <span style="display:inline-flex;align-items:center;gap:5px;">
              <re-icon icon="x-circle" size="13"></re-icon> Conflicting Assigned Class
            </span>
            <span style="background:#fee2e2;color:#991b1b;font-size:10.5px;padding:2px 8px;border-radius:6px;font-weight:700;">
              ${escapeHtml(conflictingClass)}
            </span>
          </div>
          <div style="font-size:14px;font-weight:800;color:#991b1b;margin-bottom:4px;">
            ${escapeHtml(conflictingSubject || 'Already Scheduled Class')}
          </div>
          <div style="font-size:12px;color:#b91c1c;display:flex;flex-direction:column;gap:3px;">
            <div><re-icon icon="calendar"></re-icon> <b>${escapeHtml(day)}</b> · ${escapeHtml(pCode)} (${timeFor(pCode)})</div>
            <div><re-icon icon="map-pin"></re-icon> Room: <b>${escapeHtml(conflictingRoom || 'Assigned Room')}</b></div>
            <div><re-icon icon="user"></re-icon> Faculty: <b>${escapeHtml(teacherName)}</b></div>
          </div>
        </div>
      </div>
    `;
  }

  // Open modal
  openModal('faculty-conflict-modal');

  // Loading state for timetable
  const ttContainer = document.getElementById('fcm-tt-container');
  if (ttContainer) {
    ttContainer.innerHTML = '<div style="text-align:center;padding:28px;color:var(--tdi);font-size:12px;"><div class="db-spin" style="margin:0 auto 8px;"></div>Loading teacher timetable…</div>';
  }

  let teacherSlots = [];
  try {
    const res = await apiCall('GET', `/timetable/faculty-schedule?teacherName=${encodeURIComponent(teacherName)}&env=${state.env || 'production'}`);
    if (res && res.slots) {
      teacherSlots = res.slots;
    }
  } catch (err) {
    console.warn('Could not fetch /faculty-schedule:', err);
  }

  // Cross-harvest with in-memory slotSourceCache & open tabs (clock-time aware)
  const candSetCode = (() => {
    const cDoc = (_masterData.classes || []).find(c => c.name === targetClass || String(c._id) === String(targetClass));
    return timingSetForClassDoc(cDoc);
  })();
  const sourceRows = (_slotSourceCache && _slotSourceCache.data && _slotSourceCache.data.length) ? _slotSourceCache.data : [];
  sourceRows.forEach(st => {
    const clsName = st.className || 'General';
    const clsDoc = (_masterData.classes || []).find(c => c.name === clsName || String(c._id) === String(st.classId));
    const stSetCode = st.timingSetCode || timingSetForClassDoc(clsDoc);
    const blocks = (window.TTBlocks && typeof window.TTBlocks.blocksOf === 'function')
      ? window.TTBlocks.blocksOf(st.slots || {})
      : Object.values(st.slots || {});
    blocks.forEach(slot => {
      if (!slot || !slot.teacher) return;
      if (slot.teacher.trim().toLowerCase() === teacherName.trim().toLowerCase()) {
        const sDay = slot.day;
        const pStr = String(slot.period !== undefined && slot.period !== null ? slot.period : '');
        const sPeriod = pStr ? (pStr.startsWith('P') ? pStr : `P${pStr}`) : 'P1';
        const already = teacherSlots.some(ts => {
          const tsP = typeof ts.period === 'number' ? `P${ts.period}` : ts.period;
          return ts.day === sDay && tsP === sPeriod && ts.section === clsName;
        });
        if (!already) {
          teacherSlots.push({
            day: sDay,
            period: sPeriod,
            span: Number(slot.span || slot.duration || 1),
            timingSetCode: stSetCode,
            subject: slot.subject || '',
            section: clsName,
            classId: st.classId || (clsDoc && clsDoc._id),
            room: slot.room || '',
            teacher: slot.teacher
          });
        }
      }
    });
  });

  // Render weekly timetable grid
  renderFacultyTimetableGrid(teacherSlots, day, pCode, teacherName, candSetCode);

  // Render smart suggestions
  renderConflictSuggestions(teacherSlots, day, pCode, teacherName, conflictingClass, targetSubject, cand, candSetCode);
}

function renderFacultyTimetableGrid(slots, conflictDay, conflictPeriod, teacherName, targetSetCode = 'SET_1') {
  const container = document.getElementById('fcm-tt-container');
  if (!container) return;

  const conflictPNum = parseInt(conflictPeriod.replace(/\D/g, ''), 10) || 1;
  const candSpan = Number(_currentFacultyConflict?.candidate?.duration || 1);
  const slotOverlapsCell = (s, cellPNum, cellSpan = 1) => {
    const sPNum = parseInt(String(s.period || '1').replace(/\D/g, ''), 10) || 1;
    const sSpan = Number(s.span || s.duration || 1);
    const sClass = (_masterData.classes || []).find(c => c.name === s.section || String(c._id) === String(s.classId));
    const sSet = s.timingSetCode || timingSetForClassDoc(sClass);
    if (window.TTTime && typeof window.TTTime.getSlotInterval === 'function') {
      const ivA = window.TTTime.getSlotInterval({ period: cellPNum, span: cellSpan }, targetSetCode);
      const ivB = window.TTTime.getSlotInterval({ period: sPNum, span: sSpan }, sSet);
      if (ivA && ivB) return ivA.startMin < ivB.endMin && ivB.startMin < ivA.endMin;
    }
    return sPNum <= (cellPNum + cellSpan - 1) && cellPNum <= (sPNum + sSpan - 1);
  };

  let headerHtml = '<th class="day-col">Day</th>';
  PERIODS.forEach(p => {
    headerHtml += `<th><div>${escapeHtml(p[0])}</div><div style="font-size:9.5px;font-weight:500;color:#64748b;margin-top:2px;">${format12h(p[1])}</div></th>`;
  });

  let rowsHtml = '';
  getActiveDays().forEach(d => {
    let cellsHtml = `<td class="day-cell">${escapeHtml(d)}</td>`;
    PERIODS.forEach(p => {
      const pCode = p[0];
      const pNum = parseInt(pCode.replace(/\D/g, ''), 10) || 1;

      const match = slots.find(s => s.day === d && slotOverlapsCell(s, pNum, 1));

      const isConflict = (d === conflictDay && pNum >= conflictPNum && pNum < conflictPNum + candSpan);

      if (isConflict) {
        const cls = (match && match.section) || _currentFacultyConflict?.conflict?.conflictingClass || 'Other Class';
        const subj = (match && match.subject) || _currentFacultyConflict?.conflict?.conflictingSubject || '';
        const rm = (match && match.room) || _currentFacultyConflict?.conflict?.conflictingRoom || '';
        cellsHtml += `
          <td>
            <div class="fcm-slot conflict" title="Double-booked in ${escapeHtml(cls)}">
              <span style="font-size:10px;font-weight:800;letter-spacing:0.5px;color:#dc2626;"><re-icon icon="alert-circle" size="10"></re-icon> CONFLICT</span>
              <span style="font-weight:700;font-size:11px;">${escapeHtml(cls)}</span>
              <span style="font-size:10px;opacity:0.9;">${escapeHtml(subj)}</span>
              ${rm ? `<span style="font-size:9px;opacity:0.8;">[${escapeHtml(rm)}]</span>` : ''}
            </div>
          </td>`;
      } else if (match) {
        cellsHtml += `
          <td>
            <div class="fcm-slot booked" title="${escapeHtml(match.section)}: ${escapeHtml(match.subject)}">
              <span style="font-weight:700;font-size:11px;">${escapeHtml(match.section || 'Class')}</span>
              <span style="font-size:10px;opacity:0.9;">${escapeHtml(match.subject || '')}</span>
              ${match.room ? `<span style="font-size:9px;opacity:0.8;">[${escapeHtml(match.room)}]</span>` : ''}
            </div>
          </td>`;
      } else {
        const isConflictDay = (d === conflictDay);
        if (isConflictDay) {
          cellsHtml += `
            <td>
              <div class="fcm-slot free" onclick="fcmSelectPeriod('${pCode}')" title="Click to choose ${escapeHtml(d)} ${escapeHtml(pCode)}">
                <span style="font-size:10.5px;font-weight:700;">✓ Free</span>
                <span style="font-size:9px;opacity:0.85;">Pick Slot</span>
              </div>
            </td>`;
        } else {
          cellsHtml += `
            <td style="text-align:center;color:#cbd5e1;font-size:11px;vertical-align:middle;">
              —
            </td>`;
        }
      }
    });
    rowsHtml += `<tr>${cellsHtml}</tr>`;
  });

  container.innerHTML = `
    <table class="fcm-tt-table">
      <thead><tr>${headerHtml}</tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

async function renderConflictSuggestions(slots, conflictDay, conflictPeriod, teacherName, conflictingClass, targetSubject, cand = {}, targetSetCode = 'SET_1') {
  const container = document.getElementById('fcm-suggestions');
  if (!container) return;

  const conflictPNum = parseInt(conflictPeriod.replace(/\D/g, ''), 10) || 1;
  const candSpan = Number(cand?.duration || 1);
  const candKind = cand?.kind || (candSpan === 3 ? 'lab' : (candSpan === 2 ? 'double' : 'single'));

  // Identify structurally free periods on conflictDay
  const maxPeriodNum = PERIODS.reduce((acc, row) => {
    const n = parseInt(String(row[0] || '').replace(/\D/g, ''), 10);
    return Number.isInteger(n) && n > acc ? n : acc;
  }, 9);
  const freePeriodsOnDay = [];
  PERIODS.forEach(p => {
    const pCode = p[0];
    const pNum = parseInt(pCode.replace(/\D/g, ''), 10) || 1;
    if (BREAK_PERIODS.has(pCode) || (pNum + candSpan - 1) > maxPeriodNum) return;
    const occupied = slots.some(s => {
      if (s.day !== conflictDay) return false;
      const sPNum = parseInt(String(s.period || '1').replace(/\D/g, ''), 10) || 1;
      const sSpan = Number(s.span || s.duration || 1);
      const sClass = (_masterData.classes || []).find(c => c.name === s.section || String(c._id) === String(s.classId));
      const sSet = s.timingSetCode || timingSetForClassDoc(sClass);
      if (window.TTTime && typeof window.TTTime.getSlotInterval === 'function') {
        const ivA = window.TTTime.getSlotInterval({ period: pNum, span: candSpan }, targetSetCode);
        const ivB = window.TTTime.getSlotInterval({ period: sPNum, span: sSpan }, sSet);
        if (ivA && ivB) return ivA.startMin < ivB.endMin && ivB.startMin < ivA.endMin;
      }
      return sPNum <= (pNum + candSpan - 1) && pNum <= (sPNum + sSpan - 1);
    });
    if (!occupied) {
      freePeriodsOnDay.push({ period: pCode, time: `${format12h(p[1])} – ${format12h(p[2])}` });
    }
  });

  let freePeriodsHtml = '';
  if (freePeriodsOnDay.length) {
    freePeriodsHtml = `
      <div style="background:#fff;border:1px solid #bbf7d0;border-radius:12px;padding:12px 14px;margin-bottom:12px;">
        <div style="font-size:12.5px;font-weight:700;color:#166534;margin-bottom:8px;display:flex;align-items:center;gap:6px;">
          <re-icon icon="check-circle" size="14"></re-icon> Available Free Periods for <b>${escapeHtml(teacherName)}</b> on ${escapeHtml(conflictDay)}:
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          ${freePeriodsOnDay.map(fp => `
            <button type="button" class="chip-btn" onclick="fcmSelectPeriod('${fp.period}')" id="fcm-chip-${fp.period}" style="padding:6px 12px;font-size:12px;font-weight:600;background:#f0fdf4;border:1.5px solid #86efac;color:#166534;border-radius:8px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;">
              <span>${escapeHtml(fp.period)}</span> <span style="font-size:10.5px;color:#15803d;font-weight:500;">(${escapeHtml(fp.time)})</span>
            </button>
          `).join('')}
        </div>
      </div>
    `;
  } else {
    freePeriodsHtml = `
      <div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:12px;padding:10px 14px;margin-bottom:12px;font-size:12px;color:#c2410c;">
        <re-icon icon="alert-triangle"></re-icon> ${escapeHtml(teacherName)} has no other free rule-clean windows on ${escapeHtml(conflictDay)}. Consider picking another faculty member below.
      </div>
    `;
  }

  // Identify available free teachers using clock-time overlap across timing sets and STF-8 / STF-14 checks
  const allTeachers = _masterData.teachers || [];
  const occupiedTeachersOnSlot = new Set();
  const candIv = window.TTTime && typeof window.TTTime.getSlotInterval === 'function'
    ? window.TTTime.getSlotInterval({ period: conflictPNum, span: candSpan }, targetSetCode)
    : null;

  const sourceList = (_slotSourceCache && _slotSourceCache.data) ? _slotSourceCache.data : [];
  sourceList.forEach(st => {
    const clsDoc = (_masterData.classes || []).find(c => c.name === st.className || String(c._id) === String(st.classId));
    const stSet = st.timingSetCode || timingSetForClassDoc(clsDoc);
    const sMap = st.slots || {};
    Object.keys(sMap).forEach(k => {
      const sl = sMap[k];
      if (!sl || !sl.teacher) return;
      const d = sl.day || k.split('_')[0];
      if (d !== conflictDay) return;
      const pNum = parseInt(String(sl.period || '1').replace(/\D/g, ''), 10) || 1;
      const sSpan = Number(sl.span || sl.duration || 1);
      const overlaps = (candIv && window.TTTime && typeof window.TTTime.getSlotInterval === 'function')
        ? (() => {
            const oIv = window.TTTime.getSlotInterval({ period: pNum, span: sSpan }, stSet);
            return oIv && candIv.startMin < oIv.endMin && oIv.startMin < candIv.endMin;
          })()
        : (pNum <= (conflictPNum + candSpan - 1) && conflictPNum <= (pNum + sSpan - 1));
      if (overlaps) occupiedTeachersOnSlot.add(sl.teacher.trim().toLowerCase());
    });
  });

  const freeAlternativeTeachers = allTeachers.filter(t => {
    const tName = (t.fullName || t.name || '').trim();
    if (!tName || tName.toLowerCase() === teacherName.trim().toLowerCase()) return false;
    if (occupiedTeachersOnSlot.has(tName.toLowerCase())) return false;
    return true;
  }).slice(0, 8);

  let freeTeachersHtml = '';
  if (freeAlternativeTeachers.length) {
    freeTeachersHtml = `
      <div style="background:#fff;border:1px solid var(--brl, #e5e7eb);border-radius:12px;padding:12px 14px;margin-bottom:12px;">
        <div style="font-size:12.5px;font-weight:700;color:var(--td);margin-bottom:8px;display:flex;align-items:center;gap:6px;">
          <re-icon icon="users" size="14"></re-icon> Alternative Faculty Available at ${escapeHtml(conflictDay)} ${escapeHtml(conflictPeriod)}:
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          ${freeAlternativeTeachers.map(t => {
            const name = t.fullName || t.name;
            const safeId = `fcm-tchip-${name.replace(/\s+/g, '_')}`;
            return `
              <button type="button" class="chip-btn" onclick="fcmSelectTeacher('${escapeHtml(name)}')" id="${safeId}" style="padding:6px 12px;font-size:12px;font-weight:600;background:#f8fafc;border:1px solid #cbd5e1;color:var(--td);border-radius:8px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;">
                <re-icon icon="user" size="12" style="color:var(--gD);"></re-icon> <span>${escapeHtml(name)}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  // Quick Action: Switch to conflicting class
  let switchClassHtml = '';
  if (conflictingClass && conflictingClass !== 'another class') {
    switchClassHtml = `
      <div style="display:flex;align-items:center;justify-content:space-between;background:#f0f9ff;border:1px solid #bae6fd;border-radius:10px;padding:10px 14px;font-size:12px;color:#0369a1;">
        <div style="display:flex;align-items:center;gap:6px;">
          <re-icon icon="arrow-right-circle" size="14"></re-icon>
          <span>Need to modify the schedule of <b>${escapeHtml(conflictingClass)}</b> instead?</span>
        </div>
        <button type="button" class="btn-out" onclick="fcmSwitchToClass('${escapeHtml(conflictingClass)}')" style="font-size:11.5px;padding:4px 12px;border-radius:6px;background:#fff;color:#0284c7;border-color:#7dd3fc;cursor:pointer;font-weight:700;">
          <re-icon icon="external-link" size="12"></re-icon> Open ${escapeHtml(conflictingClass)}
        </button>
      </div>
    `;
  }

  container.innerHTML = freePeriodsHtml + freeTeachersHtml + switchClassHtml;
}

function fcmSelectPeriod(periodCode) {
  _fcmSelectedPeriod = periodCode;
  _fcmSelectedTeacher = null;

  document.querySelectorAll('.fcm-slot.free').forEach(el => el.classList.remove('selected'));
  document.querySelectorAll('[id^="fcm-chip-"]').forEach(el => {
    el.style.background = '#f0fdf4';
    el.style.borderColor = '#86efac';
    el.style.color = '#166534';
    el.querySelectorAll('span').forEach(s => s.style.color = '#166534');
  });

  const activeChip = document.getElementById(`fcm-chip-${periodCode}`);
  if (activeChip) {
    activeChip.style.background = '#16a34a';
    activeChip.style.borderColor = '#15803d';
    activeChip.style.color = '#fff';
    activeChip.querySelectorAll('span').forEach(s => s.style.color = '#fff');
  }

  const applyBtn = document.getElementById('fcm-apply-action-btn');
  const hintEl = document.getElementById('fcm-footer-hint');
  if (applyBtn) {
    applyBtn.style.display = 'inline-block';
    applyBtn.textContent = `Switch Start Period to ${periodCode}`;
  }
  if (hintEl) {
    hintEl.innerHTML = `<span style="color:#166534;font-weight:700;"><re-icon icon="check"></re-icon> Selected ${periodCode}.</span> Click "Switch Start Period to ${periodCode}" to apply directly to the entry form.`;
  }
}

function fcmSelectTeacher(teacherName) {
  _fcmSelectedTeacher = teacherName;
  _fcmSelectedPeriod = null;

  document.querySelectorAll('[id^="fcm-tchip-"]').forEach(el => {
    el.style.background = '#f8fafc';
    el.style.borderColor = '#cbd5e1';
    el.style.color = 'var(--td)';
  });

  const safeId = `fcm-tchip-${teacherName.replace(/\s+/g, '_')}`;
  const activeChip = document.getElementById(safeId);
  if (activeChip) {
    activeChip.style.background = '#16a34a';
    activeChip.style.borderColor = '#15803d';
    activeChip.style.color = '#fff';
  }

  const applyBtn = document.getElementById('fcm-apply-action-btn');
  const hintEl = document.getElementById('fcm-footer-hint');
  if (applyBtn) {
    applyBtn.style.display = 'inline-block';
    applyBtn.textContent = `Assign ${teacherName} Instead`;
  }
  if (hintEl) {
    hintEl.innerHTML = `<span style="color:#166534;font-weight:700;"><re-icon icon="check"></re-icon> Selected ${teacherName}.</span> Click "Assign ${teacherName} Instead" to update teaching faculty in the entry form.`;
  }
}

function fcmApplyAction() {
  const slotModal = document.getElementById('slot-modal');
  if (!slotModal) return closeFacultyConflictModal();

  if (_fcmSelectedPeriod) {
    const periodSelect = slotModal.querySelector('[name="period"]');
    if (periodSelect) {
      periodSelect.value = _fcmSelectedPeriod;
    }
    const bannerCode = slotModal.querySelector('#slot-banner-code');
    const dayVal = slotModal.querySelector('[name="day"]')?.value || (_currentFacultyConflict?.candidate?.day) || 'Monday';
    if (bannerCode) {
      bannerCode.textContent = `${_fcmSelectedPeriod} · ${dayVal}`;
    }
    closeFacultyConflictModal();
    if (typeof showToast === 'function') {
      showToast(`Updated Start Period to ${_fcmSelectedPeriod}. You can now save the entry.`, 'success');
    }
    return;
  }

  if (_fcmSelectedTeacher) {
    const teacherInput = slotModal.querySelector('#entry-teacher');
    const teacherSearch = slotModal.querySelector('#entry-teacher-search');
    if (teacherInput) teacherInput.value = _fcmSelectedTeacher;
    if (teacherSearch) teacherSearch.value = _fcmSelectedTeacher;
    closeFacultyConflictModal();
    if (typeof showToast === 'function') {
      showToast(`Assigned ${_fcmSelectedTeacher} as teaching faculty. You can now save the entry.`, 'success');
    }
    return;
  }

  closeFacultyConflictModal();
}

function fcmSwitchToClass(className) {
  closeFacultyConflictModal();
  closeModal('slot-modal');
  if (typeof selectClassSection === 'function') {
    selectClassSection(className);
  } else {
    state.filterSection = className;
    render();
  }
  if (typeof showToast === 'function') {
    showToast(`Switched workspace to ${className} timetable.`, 'info');
  }
}

function closeFacultyConflictModal() {
  closeModal('faculty-conflict-modal');
}

window.openFacultyConflictModal = openFacultyConflictModal;
window.closeFacultyConflictModal = closeFacultyConflictModal;
window.fcmSelectPeriod = fcmSelectPeriod;
window.fcmSelectTeacher = fcmSelectTeacher;
window.fcmApplyAction = fcmApplyAction;
window.fcmSwitchToClass = fcmSwitchToClass;

// ── Pop Modals (Confirm & Comment Dialogs) ──
let _confirmResolver = null;
let _commentResolver = null;

function confirmModal(opts = {}) {
  return new Promise(resolve => {
    _confirmResolver = resolve;
    const modal = $('#confirm-modal');
    if (!modal) {
      const confFn = window.showConfirm || showConfirm;
      if (typeof confFn === 'function') {
        confFn(opts.message || 'Are you sure?', opts.title || 'Confirm Action', null, null, opts).then(resolve);
      } else {
        resolve(true);
      }
      return;
    }

    const titleEl = $('#confirm-modal-title');
    const eyebrowEl = $('#confirm-modal-eyebrow');
    const subEl = $('#confirm-modal-sub');
    const msgEl = $('#confirm-modal-message');
    const hintEl = $('#confirm-modal-hint');
    const iconEl = $('#confirm-modal-icon');
    const btnAccept = $('#accept-confirm-btn');

    if (titleEl) titleEl.textContent = opts.title || 'Confirm Action';
    if (eyebrowEl) {
      eyebrowEl.textContent = opts.eyebrow || 'CONFIRMATION';
      eyebrowEl.style.color = opts.danger ? 'var(--red, #dc2626)' : 'var(--gM, #388e3c)';
    }
    if (subEl) {
      if (opts.subtitle || opts.sub) {
        subEl.textContent = opts.subtitle || opts.sub;
        subEl.style.display = 'block';
      } else if (opts.subtitle === '' || opts.sub === '') {
        subEl.style.display = 'none';
      } else {
        subEl.textContent = 'This action will modify your timetable draft.';
        subEl.style.display = 'block';
      }
    }
    if (msgEl) {
      const msg = opts.messageHtml || opts.message || 'Are you sure you want to proceed?';
      if (opts.messageHtml || (typeof msg === 'string' && msg.includes('<'))) {
        msgEl.innerHTML = msg;
      } else {
        msgEl.textContent = msg;
      }
    }
    if (hintEl) {
      const hint = opts.hintHtml || opts.hint || '';
      if (opts.hintHtml || (typeof hint === 'string' && hint.includes('<'))) {
        hintEl.innerHTML = hint;
      } else {
        hintEl.textContent = hint;
      }
      hintEl.style.display = hint ? 'block' : 'none';
    }
    if (iconEl) {
      let iconContent = opts.icon;
      if (!iconContent) {
        iconContent = opts.danger ? '<re-icon icon="trash2"></re-icon>' : '<re-icon icon="alert-triangle"></re-icon>';
      } else if (!iconContent.includes('<')) {
        iconContent = `<re-icon icon="${iconContent.trim()}"></re-icon>`;
      }
      iconEl.innerHTML = iconContent;
      if (opts.danger) {
        iconEl.style.background = 'rgba(220, 38, 38, 0.08)';
        iconEl.style.borderColor = 'rgba(220, 38, 38, 0.18)';
        iconEl.style.color = '#dc2626';
      } else {
        iconEl.style.background = 'rgba(46, 125, 50, 0.08)';
        iconEl.style.borderColor = 'rgba(46, 125, 50, 0.18)';
        iconEl.style.color = '#2e7d32';
      }
    }

    if (btnAccept) {
      btnAccept.innerHTML = opts.confirmText || (opts.danger ? 'Delete' : 'Confirm');
      if (opts.danger) {
        btnAccept.className = 'btn-pri';
        btnAccept.style.cssText = 'background:#dc2626;border-color:#dc2626;color:#ffffff;';
      } else {
        btnAccept.className = opts.confirmClass || 'btn-pri';
        if (opts.confirmStyle) {
          btnAccept.style.cssText = opts.confirmStyle;
        } else {
          btnAccept.style.cssText = '';
        }
      }
    }

    modal.style.display = 'flex';
    modal.classList.add('open');
    btnAccept?.focus();
  });
}

function closeConfirmModal(result = false) {
  const modal = $('#confirm-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
  const btnAccept = $('#accept-confirm-btn');
  if (btnAccept) {
    btnAccept.className = 'btn-pri';
    btnAccept.style.cssText = '';
  }
  if (_confirmResolver) {
    const fn = _confirmResolver;
    _confirmResolver = null;
    fn(result);
  }
}

function promptCommentModal(opts = {}) {
  return new Promise(resolve => {
    _commentResolver = resolve;
    const modal = $('#comment-modal');
    if (!modal) {
      const promptFn = window.showPrompt || showPrompt;
      if (typeof promptFn === 'function') {
        promptFn(opts.label || 'Comment for this timetable slot:', opts.value || '', opts.label || 'Comment').then(val => resolve(val || ''));
      } else {
        resolve('');
      }
      return;
    }

    const labelEl = $('#comment-modal-label');
    const subEl = $('#comment-modal-sub');
    const inputEl = $('#slot-comment-input');

    if (labelEl) labelEl.textContent = opts.label || 'Comment for this timetable slot:';
    if (subEl) subEl.textContent = opts.subtitle || 'Add remarks, lab requirements, or substitute instructions.';
    if (inputEl) {
      inputEl.value = opts.value || '';
      inputEl.placeholder = opts.placeholder || 'e.g. Special lab session, guest lecture, bring laptops…';
    }

    modal.style.display = 'flex';
    modal.classList.add('open');
    setTimeout(() => {
      if (inputEl) {
        inputEl.focus();
        inputEl.select();
      }
    }, 50);
  });
}

function closeCommentModal(result = null) {
  const modal = $('#comment-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
  if (_commentResolver) {
    const fn = _commentResolver;
    _commentResolver = null;
    fn(result);
  }
}

// ── Preset Modal Handlers ──
function openPresetModal(preset = null) {
  state.selectedPresetId = preset ? (preset._id || preset.id) : null;
  const modal = $('#preset-modal');
  if (!modal) return;

  const current = preset || {
    name: '',
    description: '',
    timingSet: 'SET_1',
    defaultLabDuration: 3,
    workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
  };

  modal.querySelector('#preset-modal-title').textContent = preset ? 'Edit Layout Preset' : 'New Layout Preset';
  modal.querySelector('#preset-form-grid').innerHTML = `
    <label style="grid-column:1/-1">
      Preset Name
      <input id="preset-name" value="${esc(current.name)}" placeholder="e.g. Engineering Standard" required>
    </label>
    <label style="grid-column:1/-1">
      Description
      <input id="preset-desc" value="${esc(current.description || '')}" placeholder="Brief summary of bell timings and rules">
    </label>
    <label>
      Timing Set
      <select id="preset-timing-set">
        ${TIMING_SETS.map(ts => `<option value="${esc(ts.code || ts.name)}" ${(ts.code || ts.name) === current.timingSet ? 'selected' : ''}>${esc(ts.name || ts.code)}</option>`).join('')}
      </select>
    </label>
    <label>
      Default Lab Duration (Periods)
      <input id="preset-lab-dur" type="number" min="1" max="4" value="${Number(current.defaultLabDuration || 3)}">
    </label>
    <label style="grid-column:1/-1">
      Teaching Days
      <select id="preset-days">
        <option value="5">Monday to Friday (5 Days)</option>
        <option value="6" ${Array.isArray(current.workingDays) && current.workingDays.length === 6 ? 'selected' : ''}>Monday to Saturday (6 Days)</option>
      </select>
    </label>
  `;

  modal.style.display = 'flex';
  modal.classList.add('open');
}

function closePresetModal() {
  const modal = $('#preset-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
  state.selectedPresetId = null;
}

async function savePreset() {
  const name = $('#preset-name')?.value.trim();
  if (!name) return notify('Preset name is required', 'warn');

  const desc = $('#preset-desc')?.value.trim() || '';
  const timingSet = $('#preset-timing-set')?.value || 'SET_1';
  const labDur = parseInt($('#preset-lab-dur')?.value, 10) || 3;
  const daysChoice = $('#preset-days')?.value;
  const workingDays = daysChoice === '6'
    ? ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

  const payload = {
    name,
    description: desc,
    timingSet,
    defaultLabDuration: labDur,
    workingDays
  };

  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="savePreset"]');
  try {
    await withBtn(btn, {
      busy: 'Saving Preset…',
      done: 'Saved Preset',
      doneMs: 700,
      onDone: () => closePresetModal()
    }, async () => {
      if (state.selectedPresetId && !state.selectedPresetId.startsWith('default_')) {
        await apiCall('PUT', '/timetable/layout-presets/' + state.selectedPresetId, payload);
      } else {
        await apiCall('POST', '/timetable/layout-presets', payload);
      }
      LAYOUT_PRESETS = await apiCall('GET', '/timetable/layout-presets');
      render();
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('We couldn’t save the layout preset just now. Try again, or reload the page if it keeps happening.', 'error');
  }
}

async function deletePreset(id) {
  const confirmed = await confirmModal({
    title: 'Delete Layout Preset',
    eyebrow: 'DELETE PRESET',
    message: 'Delete this layout preset or master template?',
    hint: 'This template will be permanently removed from the database.',
    confirmText: 'Delete Preset',
    danger: true
  });
  if (!confirmed) return;
  notify('Deleting preset…', 'saving');
  try {
    await apiCall('DELETE', '/timetable/layout-presets/' + id);
    LAYOUT_PRESETS = await apiCall('GET', '/timetable/layout-presets');
    render();
    notify('Preset deleted.', 'success');
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t delete the layout preset. Please try again.', 'error');
  }
}

// ── Draft Management & Database Persistence (Items 4, 5, 6) ──

async function clearDraft() {
  if (!state.entries.length) return notify('Draft is already empty.', 'info');
  const confirmed = await confirmModal({
    title: 'Clear Current Draft',
    eyebrow: 'CLEAR DRAFT SLOTS',
    icon: '<re-icon icon="trash2"></re-icon>',
    message: `Are you sure you want to clear all ${state.entries.length} scheduled slots from the current draft for ${state.filterSection || 'this class'}?`,
    hint: 'This will remove all draft slots from the workspace. You can use Undo to revert if needed.',
    confirmText: 'Clear All Slots',
    confirmClass: 'btn-out'
  });
  if (!confirmed) return;

  recordHistory('Clear Draft');
  state.entries = [];
  markCurrentTabDirty();
  render();
  const saveRes = await persistState({ force: true });
  if (saveRes && saveRes.ok === false) return;
  notify('Draft cleared. Use Undo to restore if needed.', 'info');
}

function openSavePublishModal() {
  const classId = getSelectedClassId();
  if (activeTabWorkspaceId()) return openWorkspacePage(activeTabWorkspaceId(), { publish: true });
  if (!classId) return notify('Please select a class/section first.', 'warn');
  if (!state.entries.length) return notify('Your draft is empty. Add or auto-generate slots before saving.', 'warn');

  const conflicts = [];
  const currentSection = state.filterSection || 'Current Section';
  const totalSlots = state.entries.length;

  let fallbackUser = {};
  try { fallbackUser = JSON.parse(sessionStorage.getItem('eams_user') || sessionStorage.getItem('user') || '{}') || {}; } catch (_) {}
  const user = typeof getUser === 'function' ? getUser() : fallbackUser;
  const isReadOnlyAdminOrPrincipal = isUserAdminOrPrincipalReadOnly(user);
  const isHod = isUserHod(user);
  const isCoord = (typeof isCurrentUserClassCoordinator === 'function' && isCurrentUserClassCoordinator()) || isUserTTC(user);
  const requireApproval = _publicSettings?.models?.requireHodApproval !== false;
  const canDirectPublish = Boolean(
    user &&
    !isReadOnlyAdminOrPrincipal &&
    (isHod || (!requireApproval && isCoord))
  );

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-bg open';
  backdrop.id = 'save-publish-modal';

  backdrop.innerHTML = `
    <div class="modal modal-lg" style="max-width:720px">
      <div class="modal-hd">
        <div>
          <div class="modal-eyebrow" style="color:var(--gM,#388e3c)">PERSISTENCE &amp; DEPLOYMENT HUB</div>
          <h2 class="modal-title"><re-icon icon="save"></re-icon> Save Timetable to Database</h2>
          <div class="modal-sub">
            Choose whether to persist as a <b>Development Draft</b> or submit for <b>Production (HoD Verification)</b> for <b>${esc(currentSection)}</b>.
          </div>
        </div>
        <button type="button" class="modal-close" id="close-save-publish-modal">×</button>
      </div>

      <div class="modal-body" style="padding:10px 0 16px">
        ${conflicts.length ? `
          <div class="publish-conflict-banner" style="margin-bottom:14px">
            <div class="publish-conflict-title"><re-icon icon="alert-triangle"></re-icon> ${conflicts.length} Conflict(s) Detected in Draft</div>
            <div>Draft contains schedule collisions. You can still save to Development, but Production submission requires conflict resolution.</div>
            <ul class="publish-conflict-list" style="margin-top:6px">
              ${conflicts.slice(0, 3).map(c => `<li>${esc(c.message || c)}</li>`).join('')}
              ${conflicts.length > 3 ? `<li>…and ${conflicts.length - 3} more conflict(s)</li>` : ''}
            </ul>
          </div>
        ` : ''}

        <div class="tt-save-publish-grid">
          <!-- Option 1: Development Save -->
          <div class="save-option-card dev" style="border:2px solid var(--br);border-radius:12px;padding:16px;background:var(--card,#fff);display:flex;flex-direction:column;">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
              <span class="pill pri" style="font-size:11px">DEVELOPMENT WORKSPACE</span>
              <span style="font-size:20px"><re-icon icon="settings"></re-icon></span>
            </div>
            <h3 style="font-size:15px;margin:0 0 6px;color:var(--td)">Save as Development Draft</h3>
            <p style="font-size:12px;color:var(--tmu);line-height:1.4;margin:0 0 12px;flex:1">
              Saves ${totalSlots} slots to DB as an isolated draft version. Live student and faculty timetables remain completely untouched.
            </p>
            <div style="margin-bottom:10px">
              <label style="font-size:11.5px;font-weight:600;display:block;margin-bottom:4px">Draft Version Name</label>
              <input type="text" id="dev-ver-name" placeholder="e.g. Draft v1 (or custom name)" style="width:100%;box-sizing:border-box;padding:7px 10px;border:1px solid var(--br);border-radius:8px;font-size:12px">
            </div>
            <div style="margin-bottom:14px">
              <label style="font-size:11.5px;font-weight:600;display:block;margin-bottom:4px">Notes / Description</label>
              <input type="text" id="dev-ver-notes" placeholder="Notes on this draft state…" style="width:100%;box-sizing:border-box;padding:7px 10px;border:1px solid var(--br);border-radius:8px;font-size:12px">
            </div>
            <button type="button" class="btn-out" id="btn-save-development" style="width:100%;font-weight:600;padding:8px 0;">
              <re-icon icon="save"></re-icon> Save to Development DB
            </button>
          </div>

          <!-- Option 2: Production Submit (HoD Approval) -->
          <div class="save-option-card prod" style="border:2px solid var(--gM,#388e3c);border-radius:12px;padding:16px;background:var(--gP,#f4f7f4);display:flex;flex-direction:column;">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
              <span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7;font-size:11px;font-weight:700">OFFICIAL PRODUCTION</span>
              <span style="font-size:20px"><re-icon icon="clipboard-list"></re-icon></span>
            </div>
            <h3 style="font-size:15px;margin:0 0 6px;color:var(--gD,#1b5e20)">Submit for HoD Verification</h3>
            <p style="font-size:12px;color:var(--tmu);line-height:1.4;margin:0 0 10px;">
              Submits schedule to Department HoD for review. Select an effective date at least 7 days ahead (PUB-8).
            </p>
            <div style="margin-bottom:8px">
              <label style="font-size:11.5px;font-weight:600;display:block;margin-bottom:4px">Production Version Name</label>
              <input type="text" id="prod-ver-name" placeholder="e.g. Production v1 - Odd Sem" style="width:100%;box-sizing:border-box;padding:7px 10px;border:1px solid var(--br);border-radius:8px;font-size:12px">
            </div>
            <div style="margin-bottom:8px">
              <label style="font-size:11.5px;font-weight:600;display:block;margin-bottom:4px">Submission Notes for HoD</label>
              <input type="text" id="prod-ver-notes" placeholder="Reason or semester notes for HoD…" style="width:100%;box-sizing:border-box;padding:7px 10px;border:1px solid var(--br);border-radius:8px;font-size:12px">
            </div>
            <div id="tt-submit-controls-mount"></div>
            <button type="button" class="btn-pri" id="btn-submit-verification" ${conflicts.length ? 'disabled style="width:100%;opacity:0.5;cursor:not-allowed;"' : 'style="width:100%;background:linear-gradient(135deg,var(--gD,#1b5e20),#2e7d32);padding:8px 0;font-weight:700;"'}>
              ${conflicts.length ? '<re-icon icon="alert-triangle"></re-icon> Resolve Conflicts First' : '<re-icon icon="clipboard-list"></re-icon> Submit to HoD for Verification'}
            </button>
          </div>
        </div>
      </div>

      <div class="modal-ft" style="display:flex;justify-content:flex-end;">
        <button type="button" class="btn-out" id="cancel-save-publish-modal">Cancel</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const closeModal = () => {
    backdrop.classList.remove('open');
    setTimeout(() => backdrop.remove(), 150);
  };

  backdrop.querySelector('#close-save-publish-modal')?.addEventListener('click', closeModal);
  backdrop.querySelector('#cancel-save-publish-modal')?.addEventListener('click', closeModal);

  // Save to Development DB
  backdrop.querySelector('#btn-save-development')?.addEventListener('click', async () => {
    const devBtn = backdrop.querySelector('#btn-save-development');
    const versionName = backdrop.querySelector('#dev-ver-name')?.value?.trim();
    const notes = backdrop.querySelector('#dev-ver-notes')?.value?.trim();

    const saveVersionTask = async () => {
      // The draft is already in the workspace; saving it here pins a named version of it (task 1.6).
      const saveRes = await persistState({ silentError: true });
      if (saveRes && saveRes.ok === false) throw new Error(saveRes.error || 'Could not save draft.');
      const tabId = window.workspace?.activeTabId;
      const tabCtx = (tabId && state.tabData && state.tabData[tabId]) || null;
      const wsId = tabCtx?.devWorkspaceId || state.devWorkspaceId;
      if (!wsId) throw new Error('Your department has no Development workspace yet.');
      const label = [versionName || `Draft saved ${new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`, notes].filter(Boolean).join(' — ');
      await apiCall('POST', `/timetable/workspaces/${wsId}/versions/save-named`, { name: label });
      invalidateSlotSourceCache('development');
      render();
    };

    try {
      if (typeof withBtn === 'function') {
        await withBtn(devBtn, {
          busy: 'Saving Version…',
          done: 'Saved Version',
          doneMs: 700,
          onDone: () => closeModal()
        }, saveVersionTask);
      } else {
        await saveVersionTask();
        closeModal();
      }
    } catch (_) {
      if (typeof dbToast === 'function') dbToast('Saving the version didn’t work. Check your connection and try again.', 'error');
    }
  });

  const submitMount = backdrop.querySelector('#tt-submit-controls-mount');
  const submitBtnEl = backdrop.querySelector('#btn-submit-verification');
  const tabId = window.workspace?.activeTabId;
  const tabCtx = (tabId && state.tabData && state.tabData[tabId]) || null;
  const wsId = tabCtx?.devWorkspaceId || state.devWorkspaceId || '';
  const caps = state.workspaceCapabilities || null;
  let submitPicker = null;
  const syncSubmitBtnState = (pickerState) => {
    if (!submitBtnEl) return;
    if (caps && caps.canSubmit === false) {
      submitBtnEl.disabled = true;
      submitBtnEl.title = 'Only the department timetable coordinator can submit (Rule PUB-1)';
      return;
    }
    const blocked = conflicts.length > 0 || (pickerState && !pickerState.valid);
    submitBtnEl.disabled = blocked;
    submitBtnEl.style.opacity = blocked ? '0.5' : '';
    submitBtnEl.style.cursor = blocked ? 'not-allowed' : '';
    submitBtnEl.title = (pickerState && !pickerState.valid && pickerState.reason) ? pickerState.reason : '';
  };
  if (submitMount && window.TimetableApprovals && typeof window.TimetableApprovals.mountSubmitControls === 'function') {
    window.TimetableApprovals.mountSubmitControls(submitMount, {
      workspaceId: wsId,
      classIds: [classId],
      onChange: syncSubmitBtnState
    }).then(ctrl => {
      submitPicker = ctrl;
      if (ctrl) syncSubmitBtnState({ valid: ctrl.isValid(), reason: ctrl.getReason() });
    }).catch(() => {});
  }

  // Submit for HoD Verification
  backdrop.querySelector('#btn-submit-verification')?.addEventListener('click', async () => {
    if (conflicts.length) return notify('Cannot submit for production while conflicts exist.', 'warn');
    if (caps && caps.canSubmit === false) {
      return notify('Only the department timetable coordinator can submit (Rule PUB-1).', 'error');
    }
    const effectiveDate = submitPicker ? submitPicker.getDate() : (backdrop.querySelector('#prod-effective-date')?.value || '');
    if (submitPicker && !submitPicker.isValid()) {
      return notify(submitPicker.getReason() || 'Choose a valid effective date (>= 7 days, working day).', 'error');
    }
    const submitBtn = backdrop.querySelector('#btn-submit-verification');
    const versionName = backdrop.querySelector('#prod-ver-name')?.value?.trim();
    const notes = backdrop.querySelector('#prod-ver-notes')?.value?.trim();

    const submitTask = async () => {
      await submitDevelopmentClass({ classId, message: versionName, notes, effectiveDate, silentToast: true });
      state.dirty = false;
      await loadState(classId, tabId, true);
      render();
    };

    try {
      if (typeof withBtn === 'function') {
        await withBtn(submitBtn, {
          busy: 'Submitting…',
          done: 'Submitted',
          doneMs: 700,
          onDone: () => closeModal()
        }, submitTask);
      } else {
        await submitTask();
        closeModal();
      }
    } catch (_) {
      if (typeof dbToast === 'function') dbToast('Something went wrong while submitting the class. Please try again.', 'error');
    }
  });
}

// ── Department HoD Timetable Verification & Approval (Items 4, 5, 6) ──

async function loadCommitApprovals() {
  try {
    state.loadingCommitApprovals = true;
    const res = await apiCall('GET', '/timetable/commits/tracker');
    state.commitApprovals = Array.isArray(res.data) ? res.data : (Array.isArray(res) ? res : []);
  } catch (err) {
    console.error('Failed to load commit approvals:', err);
    state.commitApprovals = [];
  } finally {
    state.loadingCommitApprovals = false;
  }
}

// ── CRUD Operations ──
async function saveEntry() {
  if (state.modalBusy) return;
  const candidate = readModal();

  const existingBefore = state.entries.find(x => String(x.id || x._id) === String(candidate.id || state.selectedId));
  if (existingBefore && existingBefore.pinned && !isCurrentUserClassCoordinator()) {
    return notify('Only the department coordinator may edit a pinned slot (Rule PER-12).', 'error');
  }
  if (Boolean(candidate.pinned) !== Boolean(existingBefore?.pinned) && !isCurrentUserClassCoordinator()) {
    return notify('Only the department coordinator may pin or unpin slots (Rule PER-12).', 'error');
  }
  if (candidate.kind === 'combined' || (existingBefore && existingBefore.kind === 'combined')) {
    const combPerm = canCurrentUserEditCombinedSubject(candidate.kind === 'combined' ? candidate : existingBefore);
    if (!combPerm.allowed) {
      return notify(combPerm.message, 'error');
    }
    if (!candidate.combinedGroupId) candidate.combinedGroupId = existingBefore?.combinedGroupId || genObjectIdHex();
  }

  const structErrors = checkStructuralSlot(candidate);
  const isActivity = Boolean(candidate && (candidate.kind === 'activity' || candidate.type === 'activity' || candidate.activityId || candidate.activityLabel));
  if (!candidate.subject || (!isActivity && !candidate.teacher) || !candidate.room || !(candidate.section || state.filterSection)) {
    structErrors.push({ message: isActivity ? 'Activity, room, and section are required.' : 'Subject, faculty, room, and section are required.' });
  }
  if (structErrors.length) {
    return notify(structErrors.map(e => e.message).join('; '), 'error');
  }

  const targetId = String(candidate.id || state.selectedId);
  const btn = document.getElementById('save-slot');
  const prevEntries = state.entries.slice();
  const currentTabId = window.workspace && window.workspace.activeTabId;
  const prevTabEntries = (currentTabId && state.tabData && state.tabData[currentTabId] && Array.isArray(state.tabData[currentTabId].entries))
    ? state.tabData[currentTabId].entries.slice()
    : null;

  state.modalBusy = true;
  const saveTask = async () => {
    const classId = getSelectedClassId();
    const isOnline = window.TimetableNet ? window.TimetableNet.isOnline() : navigator.onLine;

    if (!isOnline && classId) {
      if (window.TimetableOffline) {
        await window.TimetableOffline.enqueueOp(state.workspaceId || state.activeWorkspaceId, {
          op: 'set',
          slot: candidate,
          classId
        });
      }
    }

    const index = state.entries.findIndex(x => String(x.id || x._id) === targetId);
    const prevEntry = index >= 0 ? state.entries[index] : null;
    recordHistory(index >= 0 ? `Update ${candidate.subject}` : `Add ${candidate.subject}`);
    if (index >= 0) state.entries[index] = candidate;
    else state.entries.push(candidate);

    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      const tabEntries = state.tabData[currentTabId].entries || [];
      const tabIdx = tabEntries.findIndex(x => String(x.id || x._id) === targetId);
      if (tabIdx >= 0) tabEntries[tabIdx] = candidate;
      else tabEntries.push(candidate);
      state.tabData[currentTabId].entries = tabEntries;
    }
    syncCombinedMemberTabs(candidate, prevEntry);
    markCurrentTabDirty();
    render();
    const saveRes = await persistState({ silentError: true });
    if (saveRes && saveRes.ok === false) {
      throw new Error(saveRes.error || 'Failed to update slot');
    }
  };
  try {
    if (typeof withBtn === 'function') {
      await withBtn(btn, { busy: 'Saving…', done: 'Saved', doneMs: 700, onDone: () => closeModal() }, saveTask);
    } else {
      await saveTask();
      closeModal();
    }
  } catch (_) {
    state.entries = prevEntries;
    if (currentTabId && state.tabData && state.tabData[currentTabId] && prevTabEntries) {
      state.tabData[currentTabId].entries = prevTabEntries;
    }
    render();
    if (typeof dbToast === 'function') dbToast('Something went wrong while updating the slot. Wait a few seconds and try again.', 'error');
  }
  state.modalBusy = false;
}

async function deleteEntry(id, triggerBtn = null) {
  const targetId = String(id);
  const entry = resolveSlotEntry(targetId) || state.entries.find(x => String(x.id || x._id) === targetId);
  if (!entry) return notify('Entry no longer exists.', 'warn');
  if (entry.pinned && !isCurrentUserClassCoordinator()) {
    return notify('Only the department coordinator may delete a pinned slot (Rule PER-12).', 'error');
  }
  if (entry.kind === 'combined' || entry.type === 'Combined' || entry.combinedGroupId) {
    const combPerm = canCurrentUserEditCombinedSubject(entry);
    if (!combPerm.allowed) return notify(combPerm.message, 'error');
  }
  
  const confirmed = await confirmModal({
    title: 'Delete Timetable Slot',
    eyebrow: 'DELETE CONFIRMATION',
    message: `Delete ${entry.subject} on ${entry.day} ${entry.period}?`,
    hint: 'This slot will be removed from your timetable draft.',
    confirmText: 'Delete Slot',
    danger: true
  });
  if (!confirmed) return;

  const btn = triggerBtn || document.getElementById('del-slot');
  const prevEntries = state.entries.slice();
  const currentTabId = window.workspace && window.workspace.activeTabId;
  const prevTabEntries = (currentTabId && state.tabData && state.tabData[currentTabId] && Array.isArray(state.tabData[currentTabId].entries))
    ? state.tabData[currentTabId].entries.slice()
    : null;

  const clearTask = async () => {
    recordHistory(`Delete ${entry.subject}`);
    state.entries = state.entries.filter(x => String(x.id || x._id) !== targetId);
    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      state.tabData[currentTabId].entries = (state.tabData[currentTabId].entries || []).filter(x => String(x.id || x._id) !== targetId);
    }
    syncCombinedMemberTabs(null, entry);
    markCurrentTabDirty();
    closeModal();
    render();
    const saveRes = await persistState({ silentError: true });
    if (saveRes && saveRes.ok === false) throw new Error(saveRes.error || 'Failed to clear slot');
  };
  try {
    if (typeof withBtn === 'function') {
      await withBtn(btn || null, { busy: 'Clearing…', done: 'Cleared' }, clearTask);
    } else {
      await clearTask();
    }
  } catch (_) {
    state.entries = prevEntries;
    if (currentTabId && state.tabData && state.tabData[currentTabId] && prevTabEntries) {
      state.tabData[currentTabId].entries = prevTabEntries;
    }
    render();
    if (typeof dbToast === 'function') dbToast('The slot wasn’t cleared. Wait a few seconds and try again.', 'error');
  }
}

function copyEntry(entry) {
  const activeDays = getActiveDays();
  openEntryModal({ ...entry, id: null, day: activeDays[(activeDays.indexOf(entry.day) + 1) % activeDays.length] });
}

// ── CSV & Excel Export ──
function getEffectiveDateForDisplay() {
  if (state.liveEffectiveDate) return state.liveEffectiveDate;
  if (state.effectiveDateKey) return state.effectiveDateKey;
  if (state.effectiveDate) return String(state.effectiveDate).slice(0, 10);
  return todayIST();
}

function exportCurrent() {
  const entries = activeEntries();
  if (!entries.length) return notify('No timetable records to export.', 'warn');

  const isDev = state.env === 'development';
  const effDate = getEffectiveDateForDisplay();
  const watermark = isDev
    ? [
        `"MUSTER TIMETABLE EXPORT — [DRAFT / UNFINALIZED]"`,
        `"Section: ${state.filterSection || 'All'} | Environment: DEVELOPMENT | Generated: ${new Date().toLocaleString()}"`,
        `"Effective Date: ${effDate} | Data Source: ${state.devSource === 'production' ? 'Production Fallback' : 'Development Draft'}"`,
        `""`
      ]
    : [
        `"MUSTER TIMETABLE EXPORT — [OFFICIAL LIVE PRODUCTION]"`,
        `"Section: ${state.filterSection || 'All'} | Environment: PRODUCTION | Generated: ${new Date().toLocaleString()}"`,
        `"Effective Date: ${effDate} | Data Source: Live Published Timetable"`,
        `""`
      ];

  const header = ['Day', 'Period', '12h Time', 'Duration', 'Subject', 'Faculty', 'Room', 'Section', 'Type'];
  const csvRows = [...watermark, header.map(h => `"${h}"`).join(',')];

  entries.forEach(x => {
    csvRows.push([
      x.day,
      x.period,
      spanTimeFor(x.period, x.duration),
      x.duration,
      x.subject,
      x.teacher,
      x.room,
      x.section,
      x.type
    ].map(val => `"${String(val ?? '').replace(/"/g, '""')}"`).join(','));
  });

  const csv = csvRows.join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `Muster-Timetable-${state.filterSection || 'All'}${isDev ? '_DRAFT_' : '_LIVE_'}${todayIST()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
  notify(`${entries.length} timetable records exported to CSV.`, 'success');
}

function exportCurrentExcel() {
  const entries = activeEntries();
  const secName = state.filterSection || 'All';
  if (!entries.length) return notify('No timetable records to export.', 'warn');
  const effDate = getEffectiveDateForDisplay();

  let html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">' +
    '<head><meta http-equiv="content-type" content="application/vnd.ms-excel; charset=UTF-8">' +
    '<style>' +
    'table { border-collapse: collapse; width: 100%; font-family: Calibri, Arial, sans-serif; font-size: 11pt; }' +
    'th { background-color: #1b5e20; color: #ffffff; border: 1px solid #144017; padding: 8px; text-align: center; font-weight: bold; }' +
    'td { border: 1px solid #cccccc; padding: 6px; text-align: center; vertical-align: middle; }' +
    '.header-title { font-size: 14pt; font-weight: bold; text-align: left; color: #1b5e20; }' +
    '.sub-title { font-size: 11pt; color: #555555; text-align: left; }' +
    '.day-col { font-weight: bold; background-color: #f4f7f4; }' +
    '.lab-slot { background-color: #fff3e0; color: #e65100; font-weight: bold; }' +
    '.theory-slot { background-color: #e8f5e9; color: #1b5e20; font-weight: bold; }' +
    '</style></head><body><table>' +
    '<tr><td colspan="' + (PERIODS.length + 1) + '" class="header-title">Muster Academic Timetable · Section: ' + esc(secName) + ' (' + (state.env === 'development' ? 'DRAFT' : 'LIVE PRODUCTION') + ')</td></tr>' +
    '<tr><td colspan="' + (PERIODS.length + 1) + '" class="sub-title">Effective Date: ' + esc(effDate) + ' · Exported on ' + new Date().toLocaleString() + '</td></tr>' +
    '<tr><td></td></tr>' +
    '<tr><th>Day / Period</th>' +
    PERIODS.map(p => '<th>' + esc(p[3] || p[0]) + '<br><span style="font-size:9pt;font-weight:normal;">' + esc(format12h(p[1])) + ' - ' + esc(format12h(p[2])) + '</span></th>').join('') + '</tr>';

  getActiveDays().forEach(day => {
    html += '<tr><td class="day-col">' + day + '</td>';
    const daySlots = entries.filter(s => s.day === day);
    const starts = {};
    daySlots.forEach(s => { starts[s.period] = s; });
    const occupied = {};

    PERIODS.forEach((p, idx) => {
      const pId = p[0];
      if (occupied[pId]) return;
      const entry = starts[pId];
      if (entry) {
        const span = Math.min(4, Math.max(1, Number(entry.duration || 1)));
        for (let i = 1; i < span; i++) {
          if (PERIODS[idx + i]) occupied[PERIODS[idx + i][0]] = true;
        }
        const cls = entry.type === 'Lab' ? 'lab-slot' : 'theory-slot';
        html += '<td colspan="' + span + '" class="' + cls + '">' + esc(entry.subject) + '<br><span style="font-size:9pt;font-weight:normal;">' + esc(entry.teacher) + ' · ' + esc(entry.room) + '</span></td>';
      } else {
        html += '<td>—</td>';
      }
    });
    html += '</tr>';
  });

  html += '</table></body></html>';
  downloadBlob(html, `Muster-Timetable-${secName}-${state.env === 'development' ? 'DRAFT_' : 'LIVE_'}${todayIST()}.xls`, 'application/vnd.ms-excel;charset=utf-8');
  notify(`Excel timetable downloaded for ${secName}`, 'success');
}

function exportAllSectionsCSV() {
  const all = getAllClassesEntries();
  if (!all.length) return notify('No timetable records found across sections.', 'warn');
  const effDate = getEffectiveDateForDisplay();
  const watermark = [
    `"MUSTER MASTER TIMETABLE EXPORT — ALL SECTIONS"`,
    `"Effective Date: ${effDate} | Environment: ${state.env === 'development' ? 'DEVELOPMENT DRAFT' : 'LIVE PRODUCTION'} | Generated: ${new Date().toLocaleString()}"`,
    `""`
  ];
  const header = ['Section', 'Day', 'Period', '12h Time', 'Duration', 'Subject', 'Faculty', 'Room', 'Type', 'Effective Date', 'Environment'];
  const rows = [...watermark, header.map(h => `"${h}"`).join(',')];
  all.forEach(x => {
    rows.push([
      x.section,
      x.day,
      x.period,
      spanTimeFor(x.period, x.duration),
      x.duration || 1,
      x.subject,
      x.teacher,
      x.room,
      x.type || 'Theory',
      effDate,
      x.source || state.env
    ].map(v => `"${String(v || '').replace(/"/g, '""')}"`).join(','));
  });
  const csv = rows.join('\r\n');
  downloadBlob(csv, `Muster-All-Sections-Master-Timetable-${state.env === 'development' ? 'DRAFT_' : 'LIVE_'}${todayIST()}.csv`, 'text/csv;charset=utf-8');
  notify(`${all.length} records exported for all sections.`, 'success');
}

function exportWorkloadCSV() {
  const entries = getAllClassesEntries();
  const facultyMap = new Map();
  entries.forEach(e => {
    const f = e.teacher || 'Unassigned';
    const dur = Number(e.duration || 1);
    const isLab = e.type === 'Lab' || (e.subject || '').toLowerCase().includes('lab');
    if (!facultyMap.has(f)) facultyMap.set(f, { total: 0, theory: 0, lab: 0, sections: new Set(), subjects: new Set() });
    const r = facultyMap.get(f);
    r.total += dur;
    if (isLab) r.lab += dur; else r.theory += dur;
    if (e.section) r.sections.add(e.section);
    if (e.subject) r.subjects.add(e.subject);
  });

  const totalFaculty = facultyMap.size;
  const totalHours = Array.from(facultyMap.values()).reduce((sum, r) => sum + r.total, 0);
  const deptAvg = totalFaculty ? (totalHours / totalFaculty).toFixed(1) : '0.0';

  const isDev = state.env === 'development';
  const watermark = isDev
    ? [
        `"MUSTER FACULTY WORKLOAD REPORT — [DRAFT / UNFINALIZED]"`,
        `"Environment: DEVELOPMENT | Generated: ${new Date().toLocaleString()}"`,
        `""`
      ]
    : [
        `"MUSTER FACULTY WORKLOAD REPORT — [OFFICIAL LIVE PRODUCTION]"`,
        `"Environment: PRODUCTION | Generated: ${new Date().toLocaleString()}"`,
        `""`
      ];

  const headers = ['Faculty Name', 'Total Hours/Wk', 'Theory Hours', 'Lab Hours', 'Status', 'Dept Average', 'Sections Taught', 'Courses'];
  const rows = Array.from(facultyMap.entries()).sort((a, b) => b[1].total - a[1].total).map(([name, r]) => [
    `"${name.replace(/"/g, '""')}"`,
    r.total,
    r.theory,
    r.lab,
    r.total > 18 ? 'Heavy Load (>18h)' : (r.total >= 12 ? 'Standard (12-18h)' : 'Light (<12h)'),
    deptAvg,
    `"${Array.from(r.sections).join(', ').replace(/"/g, '""')}"`,
    `"${Array.from(r.subjects).join(', ').replace(/"/g, '""')}"`
  ]);

  const csv = [...watermark, headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  downloadBlob(csv, `Faculty_Workload_Report_${isDev ? 'DRAFT_' : 'LIVE_'}${todayIST()}.csv`, 'text/csv;charset=utf-8');
  notify('Faculty workload report exported.', 'success');
}

function exportSubjectDistributionCSV() {
  const entries = getAllClassesEntries();
  const subjectMap = new Map();
  entries.forEach(e => {
    const s = e.subject || 'Unassigned';
    const dur = Number(e.duration || 1);
    const isLab = e.type === 'Lab' || s.toLowerCase().includes('lab');
    if (!subjectMap.has(s)) subjectMap.set(s, { total: 0, theory: 0, lab: 0, teachers: new Set(), sections: new Set() });
    const r = subjectMap.get(s);
    r.total += dur;
    if (isLab) r.lab += dur; else r.theory += dur;
    if (e.teacher) r.teachers.add(e.teacher);
    if (e.section) r.sections.add(e.section);
  });

  const totalHours = Array.from(subjectMap.values()).reduce((sum, r) => sum + r.total, 0);

  const isDev = state.env === 'development';
  const watermark = isDev
    ? [
        `"MUSTER SUBJECT DISTRIBUTION REPORT — [DRAFT / UNFINALIZED]"`,
        `"Environment: DEVELOPMENT | Generated: ${new Date().toLocaleString()}"`,
        `""`
      ]
    : [
        `"MUSTER SUBJECT DISTRIBUTION REPORT — [OFFICIAL LIVE PRODUCTION]"`,
        `"Environment: PRODUCTION | Generated: ${new Date().toLocaleString()}"`,
        `""`
      ];

  const headers = ['Course Name', 'Total Hours/Wk', 'Theory Hours', 'Lab Hours', 'Theory %', 'Lab %', 'Schedule Share %', 'Faculty Assigned', 'Sections'];
  const rows = Array.from(subjectMap.entries()).sort((a, b) => b[1].total - a[1].total).map(([name, r]) => {
    const sharePct = totalHours ? ((r.total / totalHours) * 100).toFixed(1) : '0.0';
    const tPct = r.total ? Math.round((r.theory / r.total) * 100) : 100;
    const lPct = 100 - tPct;
    return [
      `"${name.replace(/"/g, '""')}"`,
      r.total,
      r.theory,
      r.lab,
      `${tPct}%`,
      `${lPct}%`,
      `${sharePct}%`,
      `"${Array.from(r.teachers).join(', ').replace(/"/g, '""')}"`,
      `"${Array.from(r.sections).join(', ').replace(/"/g, '""')}"`
    ];
  });

  const csv = [...watermark, headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  downloadBlob(csv, `Subject_Distribution_Report_${isDev ? 'DRAFT_' : 'LIVE_'}${todayIST()}.csv`, 'text/csv;charset=utf-8');
  notify('Subject distribution report exported.', 'success');
}

function exportRoomUtilizationCSV() {
  const allEntries = getAllClassesEntries();
  const roomMap = new Map();
  (_masterData.rooms || []).forEach(r => {
    const key = r.hallNo || r.name;
    roomMap.set(key, {
      name: key,
      capacity: r.capacity || '—',
      building: r.buildingId?.name || r.block || 'Academic Block',
      type: r.type || (key.toLowerCase().includes('lab') ? 'Laboratory' : 'Lecture Hall'),
      hours: 0,
      sections: new Set()
    });
  });

  allEntries.forEach(e => {
    if (!e.room) return;
    if (!roomMap.has(e.room)) {
      roomMap.set(e.room, {
        name: e.room,
        capacity: '—',
        building: 'Academic Block',
        type: e.room.toLowerCase().includes('lab') ? 'Laboratory' : 'Lecture Hall',
        hours: 0,
        sections: new Set()
      });
    }
    const r = roomMap.get(e.room);
    r.hours += Number(e.duration || 1);
    if (e.section) r.sections.add(e.section);
  });

  const standardCapacity = Math.max(1, (PERIODS.filter(p => !BREAK_PERIODS.has(p[0])).length || 9) * 5);

  const isDev = state.env === 'development';
  const watermark = isDev
    ? [
        `"MUSTER ROOM UTILIZATION REPORT — [DRAFT / UNFINALIZED]"`,
        `"Environment: DEVELOPMENT | Generated: ${new Date().toLocaleString()}"`,
        `""`
      ]
    : [
        `"MUSTER ROOM UTILIZATION REPORT — [OFFICIAL LIVE PRODUCTION]"`,
        `"Environment: PRODUCTION | Generated: ${new Date().toLocaleString()}"`,
        `""`
      ];

  const headers = ['Room / Hall No', 'Type', 'Building', 'Seating Capacity', 'Weekly Hours Scheduled', `Utilization % (${standardCapacity}h Base)`, 'Status', 'Utilizing Sections'];
  const rows = Array.from(roomMap.values()).sort((a, b) => b.hours - a.hours).map(r => {
    const utilPct = Math.min(100, Math.round((r.hours / standardCapacity) * 100));
    return [
      `"${r.name.replace(/"/g, '""')}"`,
      `"${r.type.replace(/"/g, '""')}"`,
      `"${r.building.replace(/"/g, '""')}"`,
      r.capacity,
      r.hours,
      `${utilPct}%`,
      utilPct > 70 ? 'High Load (>70%)' : (utilPct >= 30 ? 'Optimal (30-70%)' : 'Underutilized (<30%)'),
      `"${Array.from(r.sections).join(', ').replace(/"/g, '""')}"`
    ];
  });

  const csv = [...watermark, headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  downloadBlob(csv, `Room_Utilization_Report_${isDev ? 'DRAFT_' : 'LIVE_'}${todayIST()}.csv`, 'text/csv;charset=utf-8');
  notify('Room utilization report exported.', 'success');
}

function downloadBlob(content, filename, mimeType = 'text/csv;charset=utf-8;') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ── Publish Workflow (Item 6: Development Save vs Production HoD Verification) ──
async function publishDraft() {
  const classId = getSelectedClassId();
  if (!classId) return notify('Please select a class/section first.', 'warn');

  if (state.draftTemplateStatus === 'pending_approval' || state.draftState === 'submitted') {
    notify('This draft has been submitted for HoD verification and is locked for edits. Redirecting to Approvals.', 'info');
    return switchTab('approvals');
  }

  if (!state.entries.length) {
    return notify('No draft exists to publish. Create or auto-generate entries first.', 'warn');
  }

  // Item 6: Prompt user for Development Draft Save vs Production HoD Verification Submission
  openSavePublishModal();
}

function openPublishWorkflowModal(preview) {
  const conflicts = preview.conflicts || [];
  const hasConflicts = conflicts.length > 0;

  const added = preview.diff?.added || [];
  const modified = preview.diff?.modified || [];
  const removed = preview.diff?.removed || [];
  const totalChanges = added.length + modified.length + removed.length;
  const targetVer = preview.targetVersion || ((preview.draftVersion || 1) + 1);

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-bg open';
  backdrop.id = 'publish-workflow-modal';

  backdrop.innerHTML = `
    <div class="modal modal-lg" style="max-width:760px">
      <div class="modal-hd">
        <div>
          <div class="modal-eyebrow" style="color:var(--gM,#388e3c)">PRODUCTION DEPLOYMENT WORKFLOW</div>
          <h2 class="modal-title"><re-icon icon="rocket"></re-icon> Publish Timetable to Production</h2>
          <div class="modal-sub">
            Deploying <b>${esc(preview.className)}</b> · Draft v${preview.draftVersion} <re-icon icon="arrow-right"></re-icon> Production v${targetVer}
          </div>
        </div>
        <button type="button" class="modal-close" id="close-publish-modal">×</button>
      </div>

      <div class="modal-body" style="padding:10px 0 16px">
        ${hasConflicts ? `
          <div class="publish-conflict-banner">
            <div class="publish-conflict-title"><re-icon icon="alert-triangle"></re-icon> Deployment Blocked: ${conflicts.length} Conflict(s) Detected</div>
            <div>All scheduling clashes must be resolved in the draft editor before deploying to live production.</div>
            <ul class="publish-conflict-list">
              ${conflicts.map(c => `<li>${esc(c.message || c)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}

        <!-- Impact Assessment KPI Grid -->
        <div class="publish-impact-grid">
          <div class="publish-impact-card">
            <div class="publish-impact-val">${preview.stats.affectedStudentsCount}</div>
            <div class="publish-impact-lbl">Students</div>
          </div>
          <div class="publish-impact-card">
            <div class="publish-impact-val">${preview.stats.affectedTeachersCount}</div>
            <div class="publish-impact-lbl">Faculty</div>
          </div>
          <div class="publish-impact-card green">
            <div class="publish-impact-val" style="color:#16a34a">+${preview.stats.addedCount}</div>
            <div class="publish-impact-lbl">Added</div>
          </div>
          <div class="publish-impact-card amber">
            <div class="publish-impact-val" style="color:#d97706"><re-icon icon="refresh"></re-icon>${preview.stats.modifiedCount}</div>
            <div class="publish-impact-lbl">Modified</div>
          </div>
          <div class="publish-impact-card rose">
            <div class="publish-impact-val" style="color:#dc2626">−${preview.stats.removedCount}</div>
            <div class="publish-impact-lbl">Removed</div>
          </div>
          <div class="publish-impact-card">
            <div class="publish-impact-val">${preview.stats.unchangedCount}</div>
            <div class="publish-impact-lbl">Unchanged</div>
          </div>
        </div>

        <!-- Atomic Diff Breakdown Box -->
        <div class="publish-diff-container">
          <div class="publish-diff-header">
            <div style="font-size:12px;font-weight:700;color:var(--td)">Atomic Grid Differences</div>
            <div class="publish-diff-tabs" id="diff-tabs">
              <button type="button" class="publish-diff-tab active" data-tab="all">All (${totalChanges})</button>
              <button type="button" class="publish-diff-tab" data-tab="added"><re-icon icon="plus"></re-icon> Added (${added.length})</button>
              <button type="button" class="publish-diff-tab" data-tab="modified"><re-icon icon="refresh"></re-icon> Modified (${modified.length})</button>
              <button type="button" class="publish-diff-tab" data-tab="removed"><re-icon icon="trash2"></re-icon> Removed (${removed.length})</button>
            </div>
          </div>
          <div class="publish-diff-scroll" id="diff-scroll"></div>
        </div>

        <!-- Affected Faculty Chips -->
        ${preview.affectedTeachers && preview.affectedTeachers.length ? `
          <div class="publish-teachers-section">
            <div style="font-size:11.5px;font-weight:700;color:var(--td);text-transform:uppercase;letter-spacing:0.3px">
              Affected Faculty Members (${preview.affectedTeachers.length})
            </div>
            <div class="publish-teachers-list">
              ${preview.affectedTeachers.map(t => `
                <div class="publish-teacher-chip">
                  <re-icon icon="user"></re-icon> ${esc(t.name)}
                  <span class="chip-changes">${t.totalChanges} change${t.totalChanges > 1 ? 's' : ''}</span>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <!-- Notification Fan-Out Checkbox -->
        <div class="publish-opts-box">
          <label class="publish-notify-lbl">
            <input type="checkbox" id="publish-fanout-chk" checked>
            <re-icon icon="bell"></re-icon> Fan-out notifications to ${preview.stats.affectedTeachersCount} affected faculty and ${preview.stats.affectedStudentsCount} enrolled students
          </label>
        </div>

        <!-- Release Notes / Change Summary -->
        <div class="fg" style="margin-bottom:0">
          <label class="fl" style="font-weight:600;font-size:12px;margin-bottom:4px;display:block">
            Publication Change Summary / Audit Note:
          </label>
          <input type="text" id="publish-summary-input" value="Published v${targetVer} from Development Workspace (${added.length} added, ${modified.length} modified, ${removed.length} removed)" style="width:100%;box-sizing:border-box;padding:8px 12px;border:1px solid var(--br);border-radius:8px;font-size:12.5px;background:var(--bg);color:var(--td)">
        </div>
      </div>

      <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px">
        <button type="button" class="btn-out" id="cancel-publish-btn">Cancel</button>
        <button type="button" class="btn-sec" id="schedule-publish-btn" style="display:inline-flex;align-items:center;gap:6px;" ${hasConflicts ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ''}>
          <re-icon icon="clock"></re-icon> Deploy at…
        </button>
        <button type="button" class="btn-pri" id="confirm-publish-btn" ${hasConflicts ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ''}>
          ${hasConflicts ? '<re-icon icon="alert-triangle"></re-icon> Resolve Conflicts to Publish' : 'Submit for Approval <re-icon icon="rocket"></re-icon>'}
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  // Render Diff Rows
  function renderDiffRows(filter = 'all') {
    const container = backdrop.querySelector('#diff-scroll');
    if (!container) return;

    let rowsHtml = '';

    if (filter === 'all' || filter === 'added') {
      added.forEach(x => {
        rowsHtml += `
          <div class="publish-diff-row added">
            <span class="publish-diff-badge added">+ Added</span>
            <span class="publish-diff-slot-code">${esc(x.day)} P${x.period}</span>
            <div class="publish-diff-details">
              <b>${esc(x.subject)}</b>
              <span style="color:var(--tmu);font-size:11.5px"><re-icon icon="user"></re-icon> ${esc(x.teacher || 'Unassigned')} · <re-icon icon="pin"></re-icon> ${esc(x.room || 'TBA')} (${x.isLab ? 'Lab' : 'Theory'})</span>
            </div>
          </div>
        `;
      });
    }

    if (filter === 'all' || filter === 'modified') {
      modified.forEach(x => {
        const changeStr = (x.changes || []).map(ch => typeof ch === 'string' ? esc(ch) : `<b>${esc(ch.label)}:</b> ${esc(ch.from)} <re-icon icon="arrow-right"></re-icon> ${esc(ch.to)}`).join(' · ');
        rowsHtml += `
          <div class="publish-diff-row modified">
            <span class="publish-diff-badge modified"><re-icon icon="refresh"></re-icon> Modified</span>
            <span class="publish-diff-slot-code">${esc(x.day)} P${x.period}</span>
            <div class="publish-diff-details">
              <b>${esc(x.after.subject)}</b>
              <span style="color:var(--tmu);font-size:11.5px">${changeStr}</span>
            </div>
          </div>
        `;
      });
    }

    if (filter === 'all' || filter === 'removed') {
      removed.forEach(x => {
        rowsHtml += `
          <div class="publish-diff-row removed">
            <span class="publish-diff-badge removed">− Removed</span>
            <span class="publish-diff-slot-code">${esc(x.day)} P${x.period}</span>
            <div class="publish-diff-details">
              <b>${esc(x.subject)}</b>
              <span style="color:var(--tmu);font-size:11.5px"><re-icon icon="user"></re-icon> ${esc(x.teacher || 'Unassigned')} · <re-icon icon="pin"></re-icon> ${esc(x.room || 'TBA')}</span>
            </div>
          </div>
        `;
      });
    }

    if (!rowsHtml) {
      rowsHtml = `
        <div style="text-align:center;padding:24px 16px;color:var(--tmu);font-size:12.5px">
          <re-icon icon="info-circle"></re-icon> ${totalChanges === 0 ? 'Draft matches current production grid. No slot differences found.' : 'No slots match the selected diff category.'}
        </div>
      `;
    }

    container.innerHTML = rowsHtml;
  }

  renderDiffRows('all');

  // Diff Filter Tabs Handlers
  backdrop.querySelectorAll('.publish-diff-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      backdrop.querySelectorAll('.publish-diff-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderDiffRows(btn.dataset.tab);
    });
  });

  // Close handlers
  const closeModal = () => {
    backdrop.classList.remove('open');
    setTimeout(() => backdrop.remove(), 150);
  };

  backdrop.querySelector('#close-publish-modal')?.addEventListener('click', closeModal);
  backdrop.querySelector('#cancel-publish-btn')?.addEventListener('click', closeModal);

  // Deploy handler
  backdrop.querySelector('#schedule-publish-btn')?.addEventListener('click', () => {
    openScheduleDeployModal();
  });
  const confirmBtn = backdrop.querySelector('#confirm-publish-btn');
  if (confirmBtn && !hasConflicts) {
    confirmBtn.addEventListener('click', async () => {
      const summaryInput = backdrop.querySelector('#publish-summary-input');
      const publishTask = async () => {
        // Development no longer publishes straight to Production: the draft goes to the workspace
        // Submit, then approval and the push (task 1.6, rulebook ENV-2).
        await submitDevelopmentClass({
          classId: getSelectedClassId(),
          message: summaryInput?.value?.trim() || 'Submitted from Development Workspace',
          silentToast: true
        });
        await loadState();
        render();
      };
      try {
        if (typeof withBtn === 'function') {
          await withBtn(confirmBtn, { busy: 'Submitting…', done: 'Submitted', doneMs: 700, onDone: closeModal }, publishTask);
        } else {
          await publishTask();
          closeModal();
        }
      } catch (_) {
        if (typeof dbToast === 'function') dbToast('Something went wrong while submitting the class. Please try again.', 'error');
      }
    });
  }
}


async function resetDraft() {
  const confirmed = await confirmModal({
    title: 'Reset Timetable Draft',
    eyebrow: 'RESET DRAFT',
    icon: '<re-icon icon="refresh"></re-icon>',
    message: 'Reset the current draft to match the published production schedule?',
    hint: 'Any unsaved draft changes will be discarded and replaced with the active production snapshot.',
    confirmText: 'Reset Draft',
    danger: true
  });
  if (!confirmed) return;
  recordHistory('Reset to Production');
  state.entries = state.production.map(x => ({ ...x, status: 'draft', id: uid() }));
  markCurrentTabDirty();
  const saveRes = await persistState({ force: true });
  render();
  if (saveRes && saveRes.ok === false) return;
  notify('Draft reset to production snapshot.', 'info');
}

// ── Version History & Snapshot Restore (Item 1) ──
// Development history: the versions of the workspace draft (plan task 1.5). The actions of each
// 15-minute stretch close into one version; a Force Save names one. Each says what changed, who and when.
function devVersionLabel(v) {
  if (v.label) return v.label;
  const d = v.startedAt ? new Date(v.startedAt) : null;
  return d ? d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }) + ' version' : 'Version';
}
function devAuthorsText(v) {
  const names = (v.authors || []).map(a => a.name).filter(Boolean);
  return names.length ? names.join(', ') : 'Coordinator';
}
function devChangesText(v) {
  const st = v.stats || {};
  const parts = [];
  if (st.added) parts.push(`+${st.added} added`);
  if (st.changed) parts.push(`${st.changed} changed`);
  if (st.removed) parts.push(`${st.removed} removed`);
  return parts.length ? parts.join(' · ') : `${v.opCount || 0} action${v.opCount === 1 ? '' : 's'}`;
}

async function loadVersions() {
  try {
    state.loadingVersions = true;
    state.loading = true;
    setLiveSyncStatus('loading', 'Loading..');
    const classId = getSelectedClassId();
    const track = state.historyTrack || 'production';
    if (track === 'development') {
      const tabId = window.workspace?.activeTabId;
      const tabCtx = (tabId && state.tabData && state.tabData[tabId]) || null;
      const wsId = tabCtx?.devWorkspaceId || state.devWorkspaceId;
      if (!wsId) {
        state.versions = [];
      } else {
        const p = new URLSearchParams({ limit: '50' });
        if (classId) p.set('classId', classId);
        const res = await apiCall('GET', `/timetable/workspaces/${wsId}/versions?${p.toString()}`);
        state.versions = (res.versions || []).map(v => ({ ...v, _dev: true }));
      }
      return;
    }
    const params = new URLSearchParams();
    if (classId) params.set('classId', classId);
    params.set('type', track);
    const url = `/timetable/versions?${params.toString()}`;
    const data = await apiCall('GET', url);
    state.versions = Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('Failed to load timetable versions:', err);
    state.versions = [];
  } finally {
    state.loadingVersions = false;
    state.loading = false;
  }
}

// Compare any two Development versions of the open class (task 1.5).
async function openVersionCompare(aId, bId) {
  const classId = getSelectedClassId();
  const tabCtx = (window.workspace?.activeTabId && state.tabData && state.tabData[window.workspace.activeTabId]) || null;
  const wsId = tabCtx?.devWorkspaceId || state.devWorkspaceId;
  if (!wsId || !classId) return notify('Open a class in Development first.', 'warn');
  try {
    const res = await apiCall('GET', `/timetable/workspaces/${wsId}/versions/compare?a=${encodeURIComponent(aId)}&b=${encodeURIComponent(bId)}&classId=${encodeURIComponent(classId)}`);
    const label = x => esc(x.label || (x.startedAt ? new Date(x.startedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'version'));
    const slotText = s => esc(`${s.day} P${s.period}${s.span > 1 ? '-' + (Number(s.period) + Number(s.span) - 1) : ''} · ${s.subject || '—'} · ${s.teacher || '—'} · ${s.room || '—'}`);
    const rows = [
      ...res.removed.map(s => `<tr><td><span class="pill red">Removed</span></td><td>${slotText(s)}</td><td></td></tr>`),
      ...res.added.map(s => `<tr><td><span class="pill pri">Added</span></td><td></td><td>${slotText(s)}</td></tr>`),
      ...res.modified.map(m => {
        const what = (m.changes || []).map(c => `${c.label}: ${c.from} → ${c.to}`).join(' · ');
        return `<tr><td><span class="pill warn">Changed</span></td><td>${slotText(m.before || m)}</td><td>${slotText(m.after || m)}${what ? `<div style="font-size:11px;color:var(--tmu);margin-top:2px;">${esc(what)}</div>` : ''}</td></tr>`;
      })
    ];
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-bg open';
    backdrop.id = 'compare-versions-modal';
    backdrop.innerHTML = `<div class="modal modal-lg" style="max-width:840px;">
      <div class="modal-hd"><div><span class="modal-eyebrow">COMPARE VERSIONS</span>
        <h2 class="modal-title">${label(res.a)} → ${label(res.b)}</h2>
        <div class="modal-sub">${res.summary.added} added · ${res.summary.removed} removed · ${res.summary.modified} changed · ${res.summary.unchanged} unchanged</div></div>
        <button type="button" class="modal-close close-compare-modal">&times;</button></div>
      <div class="modal-body" style="max-height:60vh;overflow-y:auto;padding:16px;">
        ${rows.length ? `<table class="table" style="font-size:12px;"><thead><tr><th></th><th>Earlier version</th><th>Later version</th></tr></thead><tbody>${rows.join('')}</tbody></table>` : '<p style="text-align:center;color:var(--tmu);padding:24px;">These two versions are identical for this class.</p>'}
      </div></div>`;
    document.body.appendChild(backdrop);
    backdrop.querySelector('.close-compare-modal')?.addEventListener('click', () => backdrop.remove());
    backdrop.addEventListener('click', e => { if (e.target === backdrop) backdrop.remove(); });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t compare the versions. Please try again.', 'error');
  }
}

async function restoreVersion(vId, btn = null) {
  const v = (state.versions || []).find(x => String(x._id) === String(vId));
  if (!v) return notify('Version record not found.', 'warn');
  const targetBtn = btn || document.querySelector(`.restore-version-btn[data-version-id="${vId}"]`) || null;

  // Development versions live in the workspace: restoring puts that version of this class back
  // into the draft as logged actions, and Undo can take it back (task 1.5).
  if (v._dev) {
    const classId = getSelectedClassId();
    const tabCtx = (window.workspace?.activeTabId && state.tabData && state.tabData[window.workspace.activeTabId]) || null;
    const wsId = tabCtx?.devWorkspaceId || state.devWorkspaceId;
    if (!wsId || !classId) return notify('Open a class in Development first.', 'warn');
    const ok = await confirmModal({
      title: 'Restore Version',
      eyebrow: 'RESTORE VERSION',
      icon: '<re-icon icon="arrow-left"></re-icon>',
      message: `Restore "${esc(devVersionLabel(v))}" for ${esc(state.filterSection || 'this class')} into the draft?`,
      hint: 'The restore is logged as an edit. You can Undo it.',
      confirmText: 'Restore to Draft',
      confirmClass: 'btn-pri'
    });
    if (!ok) return;
    const restoreDevTask = async () => {
      await apiCall('POST', `/timetable/workspaces/${wsId}/versions/${vId}/restore`, { scope: 'class', classId });
      await loadState(classId, window.workspace?.activeTabId, true);
      await loadVersions();
      render();
    };
    try {
      if (typeof withBtn === 'function') {
        await withBtn(targetBtn, { busy: 'Restoring…', done: 'Restored' }, restoreDevTask);
      } else {
        await restoreDevTask();
      }
    } catch (err) {
      if (typeof dbToast === 'function') dbToast('The version wasn’t restored. Please try again.', 'error');
    }
    return;
  }

  const verLabel = v.label || (`v${v.snapshot?.version || 1}`);
  const clsName = v.className || (v.snapshot?.className) || state.filterSection || 'Class';

  const confirmed = await confirmModal({
    title: 'Restore Timetable Version',
    eyebrow: 'RESTORE VERSION SNAPSHOT',
    icon: '<re-icon icon="arrow-left"></re-icon>',
    message: `Restore version ${verLabel} for ${clsName} into Draft Editor?`,
    hint: 'This will archive the current working draft and restore this historical snapshot as the active draft.',
    confirmText: 'Restore as Draft',
    confirmClass: 'btn-pri'
  });
  if (!confirmed) return;

  const restoreProdTask = async () => {
    await apiCall('POST', `/timetable/versions/${vId}/restore`);

    // Switch to development mode & editor view
    updateWorkspaceMode('development');
    state.view = 'editor';

    // Reload state and render
    await loadState();
    render();
  };
  try {
    if (typeof withBtn === 'function') {
      await withBtn(targetBtn, { busy: 'Restoring…', done: 'Restored' }, restoreProdTask);
    } else {
      await restoreProdTask();
    }
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('The version wasn’t restored. Please try again.', 'error');
  }
}

function inspectVersion(vId) {
  const v = (state.versions || []).find(x => String(x._id) === String(vId));
  if (!v) return;

  const verLabel = v.label || (`v${v.snapshot?.version || 1}`);
  const gridSlots = v.snapshot?.grid || v.snapshot?.slots || [];
  const pubDate = v.publishedAt || v.createdAt;
  const dateStr = pubDate ? new Date(pubDate).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  const clsName = v.className || (v.snapshot?.className) || state.filterSection || 'Class';

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-bg open';
  backdrop.id = 'inspect-version-modal';
  backdrop.innerHTML = `<div class="modal modal-lg" style="max-width:840px;">
    <div class="modal-hd">
      <div>
        <span class="modal-eyebrow">VERSION SNAPSHOT</span>
        <h2 class="modal-title">${esc(verLabel)} — ${esc(clsName)}</h2>
        <div class="modal-sub">Published by <b>${esc(v.publishedBy || 'Coordinator')}</b> on ${esc(dateStr)} · ${gridSlots.length} active slots</div>
      </div>
      <button type="button" class="modal-close close-inspect-modal">&times;</button>
    </div>
    <div class="modal-body" style="max-height:60vh;overflow-y:auto;padding:16px;">
      ${!gridSlots.length ? '<p style="text-align:center;color:var(--tmu);padding:24px;">No slot records stored in this snapshot.</p>' : `
        <table class="table" style="font-size:12px;">
          <thead>
            <tr>
              <th>Day</th>
              <th>Period</th>
              <th>Subject</th>
              <th>Faculty</th>
              <th>Room</th>
              <th>Type</th>
            </tr>
          </thead>
          <tbody>
            ${gridSlots.map(s => `<tr>
              <td><b>${esc(s.day || '—')}</b></td>
              <td><span class="pill" style="font-size:11px;">P${s.period}${s.span > 1 ? `–${s.period + s.span - 1}` : ''}</span></td>
              <td><b>${esc(s.subject || s.subjectName || '—')}</b></td>
              <td>${esc(s.teacher || s.staffName || '—')}</td>
              <td><span class="pill" style="font-size:11px;">${esc(s.room || s.hallNo || '—')}</span></td>
              <td><span class="pill ${s.isLab ? 'warn' : ''}" style="font-size:10px;">${s.isLab ? 'Lab' : 'Theory'}</span></td>
            </tr>`).join('')}
          </tbody>
        </table>
      `}
    </div>
    <div class="modal-ft" style="display:flex;justify-content:space-between;align-items:center;">
      <span style="font-size:12px;color:var(--tmu);">Change Note: ${esc(v.changeSummary || 'None')}</span>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn-out close-inspect-modal">Close</button>
        ${!isUserAdminOrPrincipalReadOnly() ? '<button type="button" class="btn-pri" id="restore-from-inspect">↺ Restore this Version to Draft</button>' : ''}
      </div>
    </div>
  </div>`;

  document.body.appendChild(backdrop);

  const cleanup = () => {
    backdrop.remove();
  };
  backdrop.querySelectorAll('.close-inspect-modal').forEach(b => b.addEventListener('click', cleanup));
  backdrop.addEventListener('click', e => { if (e.target === backdrop) cleanup(); });
  backdrop.querySelector('#restore-from-inspect')?.addEventListener('click', async () => {
    cleanup();
    await restoreVersion(vId);
  });
}

// ── Class Attendance Analytics (Item 3) ──
async function loadAttendanceInsights() {
  try {
    state.loadingAttendance = true;
    state.loading = true;
    setLiveSyncStatus('loading', 'Loading..');
    const classId = getSelectedClassId() || state.filterSection;
    let url = `/timetable/class-attendance-analytics?days=${state.attendanceRange || 30}`;
    if (classId) url += `&classId=${encodeURIComponent(classId)}`;
    if (state.attendanceSubject) url += `&subjectId=${encodeURIComponent(state.attendanceSubject)}`;
    const res = await apiCall('GET', url);
    state.attendanceInsights = res.data || null;
    try {
      const pedRes = await apiCall('GET', '/timetable/analytics/pedagogical-insights');
      if (pedRes && pedRes.ok && pedRes.data) {
        state.pedagogicalInsights = pedRes.data;
      }
    } catch (_) {}
    return true;
  } catch (err) {
    console.error('Failed to load class attendance analytics:', err);
    state.attendanceInsights = null;
    if (typeof dbToast === 'function') dbToast('The insights weren’t loaded. Give it another try.', 'error');
    return false;
  } finally {
    state.loadingAttendance = false;
    state.loading = false;
  }
}

function exportAttendanceCSV() {
  const d = state.attendanceInsights;
  if (!d || !d.studentSummary || !d.studentSummary.length) {
    return notify('No attendance data available to export.', 'warn');
  }

  const clsName = d.classInfo.name || state.filterSection || 'Class';
  const days = d.timeframeDays || 30;

  const headers = ['Register No', 'Student Name', 'Roll No', 'Sessions Held', 'Sessions Attended', 'Attendance Percentage', 'Status'];
  const rows = d.studentSummary.map(s => [
    `"${(s.regNo || '').replace(/"/g, '""')}"`,
    `"${(s.name || '').replace(/"/g, '""')}"`,
    `"${(s.rollNo || '').replace(/"/g, '""')}"`,
    s.held,
    s.attended,
    `${s.percentage}%`,
    s.status === 'good' ? 'Good (>=85%)' : (s.status === 'warning' ? 'Warning (75-84%)' : 'Defaulter (<75%)')
  ]);

  const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Attendance_Report_${clsName}_${days}D_${todayIST()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  notify('Student attendance report exported successfully.', 'success');
}

// State flag and controller for Auto-Generate button disabling & singleton modal enforcement
// ── Drag & Drop Rescheduling (Structural Grid Bounds & Pin Locks Only) ──
async function moveEntryTo(id, day, period, copy) {
  if (isReadOnlyMode()) {
    return notify('Timetable is currently read-only.', 'warn');
  }
  const source = resolveSlotEntry(id) || state.entries.find(x => String(x.id || x._id) === String(id));
  if (!source) return notify('Entry no longer exists.', 'warn');

  // Rule PER-12: Pinned slots are locked against moves
  if (source.pinned) {
    return notify('Pinned slot is locked and cannot be moved (Rule PER-12).', 'warn');
  }

  // If dropped on its own slot, do nothing
  if (source.day === day && source.period === period) return;

  const currentSection = state.filterSection || source.section;
  const span = window.TTDrop.blockSpan(source);
  const structSourceErrs = checkStructuralSlot({ day, period, duration: span, span });
  if (structSourceErrs.length) return notify(structSourceErrs[0].message, 'error');

  const sourceId = String(source.id || source._id);
  const targetOccupant = state.entries.find(x =>
    x.day === day &&
    x.period === period &&
    String(x.id || x._id) !== sourceId &&
    (!currentSection || x.section === currentSection)
  );

  // CASE 1: Slot Swap (dropping on an already-occupied slot without holding Ctrl/copy)
  if (targetOccupant && !copy) {
    if (targetOccupant.pinned) {
      return notify('Target occupant is pinned and cannot be displaced.', 'warn');
    }
    const candidateSource = window.TTDrop.movedBlock(source, day, period, { section: currentSection });
    const candidateTarget = window.TTDrop.movedBlock(targetOccupant, source.day, source.period, { section: currentSection });
    const backErrs = checkStructuralSlot({ day: candidateTarget.day, period: candidateTarget.period, duration: candidateTarget.span, span: candidateTarget.span });
    if (backErrs.length) return notify(backErrs[0].message, 'error');

    recordHistory(`Swap ${source.subject} & ${targetOccupant.subject}`);
    state.entries = state.entries.map(x => {
      if (x.id === source.id) return candidateSource;
      if (x.id === targetOccupant.id) return candidateTarget;
      return x;
    });

    markCurrentTabDirty();
    render();
    persistState();
    return;
  }

  // CASE 2: Move or Copy to empty cell (entire block moves whole)
  const candidate = window.TTDrop.movedBlock(source, day, period, { id: copy ? uid() : source.id, section: currentSection });
  recordHistory(copy ? `Duplicate ${source.subject}` : `Move ${source.subject}`);
  if (copy) state.entries.push(candidate);
  else state.entries = state.entries.map(x => x.id === source.id ? candidate : x);

  markCurrentTabDirty();
  render();
  persistState();
}

function openDuplicateDayModal(sourceDay) {
  if (isReadOnlyMode()) {
    return notify('Cannot duplicate schedule: Timetable is read-only in Production.', 'warn');
  }

  const currentSection = state.filterSection;
  const sourceSlots = state.entries.filter(e => e.day === sourceDay && (!currentSection || e.section === currentSection));

  if (!sourceSlots.length) {
    return notify(`No timetable slots found on ${sourceDay} to duplicate.`, 'warn');
  }

  const otherDays = getActiveDays().filter(d => d !== sourceDay);
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-bg open';
  backdrop.id = 'duplicate-day-modal';

  backdrop.innerHTML = `
    <div class="modal modal-md" style="max-width:540px">
      <div class="modal-hd">
        <div>
          <div class="modal-eyebrow" style="color:var(--gM,#388e3c)">DAY SCHEDULE REPLICATION</div>
          <h2 class="modal-title"><re-icon icon="clipboard-list"></re-icon> Duplicate ${esc(sourceDay)}'s Schedule</h2>
          <div class="modal-sub">
            Copy all <b>${sourceSlots.length}</b> periods from ${esc(sourceDay)} to another day for <b>${esc(currentSection || 'Current Class')}</b>.
          </div>
        </div>
        <button type="button" class="modal-close" id="close-dup-modal">×</button>
      </div>

      <div class="modal-body" style="padding:12px 0 16px">
        <div class="form-grid" style="grid-template-columns:1fr;gap:14px">
          <label>
            Target Day *
            <select id="dup-target-day" style="width:100%;box-sizing:border-box;padding:8px 12px;border:1px solid var(--br);border-radius:8px;font-size:13px;background:var(--bg);color:var(--td)">
              ${otherDays.map(d => `<option value="${d}">${d}</option>`).join('')}
            </select>
          </label>

          <div>
            <span style="font-weight:600;font-size:12px;color:var(--td);display:block;margin-bottom:8px">Replication Strategy:</span>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
              <label class="dup-strat-card" id="lbl-dup-overwrite" style="display:flex;align-items:flex-start;gap:10px;background:#f0fdf4;padding:11px 13px;border-radius:10px;border:1.5px solid var(--gM,#2e7d32);cursor:pointer;transition:all .15s ease;">
                <input type="radio" name="dup-mode" value="overwrite" checked style="width:16px;height:16px;margin-top:2px;accent-color:var(--gM,#2e7d32);cursor:pointer;flex-shrink:0;">
                <div>
                  <div style="font-weight:700;font-size:12.5px;color:var(--td);line-height:1.3;">Overwrite Target Day</div>
                  <div style="font-size:11px;color:var(--tmu);margin-top:3px;line-height:1.3;">Replace existing day schedule</div>
                </div>
              </label>
              <label class="dup-strat-card" id="lbl-dup-merge" style="display:flex;align-items:flex-start;gap:10px;background:#ffffff;padding:11px 13px;border-radius:10px;border:1.5px solid var(--br,rgba(27,94,32,0.18));cursor:pointer;transition:all .15s ease;">
                <input type="radio" name="dup-mode" value="merge" style="width:16px;height:16px;margin-top:2px;accent-color:var(--gM,#2e7d32);cursor:pointer;flex-shrink:0;">
                <div>
                  <div style="font-weight:700;font-size:12.5px;color:var(--td);line-height:1.3;">Merge Schedule</div>
                  <div style="font-size:11px;color:var(--tmu);margin-top:3px;line-height:1.3;">Keep non-empty target slots</div>
                </div>
              </label>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px">
        <button type="button" class="btn-out" id="cancel-dup-btn">Cancel</button>
        <button type="button" class="btn-pri" id="confirm-dup-btn">Duplicate Schedule <re-icon icon="clipboard-list"></re-icon></button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const closeModal = () => {
    backdrop.classList.remove('open');
    setTimeout(() => backdrop.remove(), 150);
  };

  backdrop.querySelector('#close-dup-modal')?.addEventListener('click', closeModal);
  backdrop.querySelector('#cancel-dup-btn')?.addEventListener('click', closeModal);

  const cardOverwrite = backdrop.querySelector('#lbl-dup-overwrite');
  const cardMerge = backdrop.querySelector('#lbl-dup-merge');

  backdrop.querySelectorAll('input[name="dup-mode"]').forEach(r => {
    r.addEventListener('change', () => {
      const isOverwrite = backdrop.querySelector('input[name="dup-mode"]:checked')?.value === 'overwrite';
      if (cardOverwrite) {
        cardOverwrite.style.background = isOverwrite ? '#f0fdf4' : '#ffffff';
        cardOverwrite.style.borderColor = isOverwrite ? 'var(--gM,#2e7d32)' : 'var(--br,rgba(27,94,32,0.18))';
      }
      if (cardMerge) {
        cardMerge.style.background = !isOverwrite ? '#f0fdf4' : '#ffffff';
        cardMerge.style.borderColor = !isOverwrite ? 'var(--gM,#2e7d32)' : 'var(--br,rgba(27,94,32,0.18))';
      }
    });
  });

  backdrop.querySelector('#confirm-dup-btn')?.addEventListener('click', async () => {
    const targetDay = backdrop.querySelector('#dup-target-day')?.value;
    const mode = backdrop.querySelector('input[name="dup-mode"]:checked')?.value || 'overwrite';
    if (!targetDay) return notify('Please select a target day.', 'warn');

    if (isReadOnlyMode()) {
      return notify('Cannot duplicate schedule: Timetable is read-only in Production.', 'warn');
    }

    let candidateEntries = state.entries;
    if (mode === 'overwrite') {
      // Protect pinned slots on target day from silent overwrite (Rule PER-12)
      candidateEntries = candidateEntries.filter(e => !(e.day === targetDay && (!currentSection || e.section === currentSection) && !e.pinned));
    }

    const existingTargetPeriods = new Set(
      candidateEntries.filter(e => e.day === targetDay && (!currentSection || e.section === currentSection)).map(e => e.period)
    );

    const clones = [];
    sourceSlots.forEach(s => {
      if (existingTargetPeriods.has(s.period)) return;
      clones.push({
        ...s,
        id: uid(),
        day: targetDay,
        section: currentSection || s.section,
        combinedGroupId: null,
        combinedWith: [],
        pinned: false
      });
    });

    if (!clones.length) {
      return notify(`No slots to copy: target day ${targetDay} already has all periods scheduled.`, 'info');
    }

    const proposedAll = [...candidateEntries, ...clones];

    recordHistory(`Duplicate ${sourceDay} schedule to ${targetDay}`);
    state.entries = proposedAll;
    const currentTabId = window.workspace && window.workspace.activeTabId;
    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      state.tabData[currentTabId].entries = proposedAll;
    }
    markCurrentTabDirty();
    closeModal();
    render();
    persistState();
    notify(`Copied ${clones.length} slot(s) from ${sourceDay} to ${targetDay}.`, 'success');
  });
}

function canMakeDoubleEntry(entry) {
  if (!entry || entry.pinned) return false;
  const dur = Number(entry.duration || entry.span || 1);
  if (dur !== 1) return false;
  if (entry.kind === 'lab' || entry.type === 'Lab' || entry.isLab || entry.kind === 'activity' || entry.type === 'activity' || entry.activityId) return false;
  const startPeriod = parseInt(String(entry.period || '').replace(/\D/g, ''), 10);
  const maxTeachingPeriod = PERIODS.reduce((acc, row) => {
    const n = parseInt(String(row[0] || '').replace(/\D/g, ''), 10);
    return Number.isInteger(n) && n > acc ? n : acc;
  }, 9);
  if (!startPeriod || startPeriod < 1 || startPeriod >= maxTeachingPeriod) return false;
  const nextCode = `P${startPeriod + 1}`;
  if (BREAK_PERIODS && BREAK_PERIODS.has(nextCode)) return false;

  const currentSection = entry.section || state.filterSection;
  const occupiedNext = (state.entries || []).some(e =>
    e && String(e.id || e._id) !== String(entry.id || entry._id)
    && (!currentSection || e.section === currentSection)
    && e.day === entry.day
    && slotCoversPeriod(e, nextCode)
  );
  return !occupiedNext;
}

async function extendSlotDuration(entryId, btn = null) {
  if (isReadOnlyMode()) {
    return notify('Timetable is currently read-only.', 'warn');
  }
  const targetId = String(entryId);
  const entry = resolveSlotEntry(targetId) || state.entries.find(x => String(x.id || x._id) === targetId);
  if (!entry) return;
  if (entry.pinned && !isCurrentUserClassCoordinator()) {
    return notify('Only the department coordinator may modify a pinned slot (Rule PER-12).', 'error');
  }

  const currentDuration = Number(entry.duration || 1);
  if (currentDuration !== 1 && currentDuration !== 2) {
    notify('Labs and multi-period blocks must be configured via the slot dialog.', 'info');
    return;
  }
  if (currentDuration === 1 && !canMakeDoubleEntry(entry)) {
    const startPeriod = parseInt(String(entry.period).replace(/\D/g, ''), 10) || 1;
    return notify(`Cannot extend to double: P${startPeriod + 1} is already occupied or exceeds grid bounds.`, 'warn');
  }

  const nextDuration = currentDuration === 1 ? 2 : 1;
  const isCombined = entry.kind === 'combined'
    || entry.type === 'Combined'
    || (Array.isArray(entry.combinedWith) && entry.combinedWith.length > 0)
    || Boolean(entry.combinedGroupId);
  const nextKind = isCombined ? 'combined' : (nextDuration === 2 ? 'double' : 'single');
  const candidate = { ...entry, duration: nextDuration, span: nextDuration, kind: nextKind };
  const prevEntries = state.entries.slice();
  const currentTabId = window.workspace && window.workspace.activeTabId;
  const prevTabEntries = (currentTabId && state.tabData && state.tabData[currentTabId] && Array.isArray(state.tabData[currentTabId].entries))
    ? state.tabData[currentTabId].entries.slice()
    : null;

  const extendTask = async () => {
    recordHistory(nextDuration === 2 ? `Convert "${entry.subject}" single to double` : `Reset double "${entry.subject}" to single period`);
    state.entries = state.entries.map(x => String(x.id || x._id) === targetId ? candidate : x);
    if (currentTabId && state.tabData && state.tabData[currentTabId]) {
      state.tabData[currentTabId].entries = (state.tabData[currentTabId].entries || []).map(x => String(x.id || x._id) === targetId ? candidate : x);
    }
    markCurrentTabDirty();
    render();
    const saveRes = await persistState({ silentError: true });
    if (saveRes && saveRes.ok === false) throw new Error(saveRes.error || 'Extend failed');
  };

  try {
    if (typeof withBtn === 'function') {
      await withBtn(btn || null, { busy: 'Updating…', done: 'Updated' }, extendTask);
    } else {
      await extendTask();
    }
  } catch (_) {
    state.entries = prevEntries;
    if (currentTabId && state.tabData && state.tabData[currentTabId] && prevTabEntries) {
      state.tabData[currentTabId].entries = prevTabEntries;
    }
    render();
    if (typeof dbToast === 'function') dbToast('Something went wrong while extending the slot to a double period. Try again, or reload the page if it keeps happening.', 'error');
  }
}

// TIM-1: the set a class follows. A class not yet given one follows its year (II and III are Set 2).
function timingSetForClassDoc(classDoc) {
  if (classDoc && classDoc.timingSetCode) return classDoc.timingSetCode;
  const fromYear = classDoc && window.TTTime && typeof window.TTTime.timingSetForYear === 'function'
    ? window.TTTime.timingSetForYear(classDoc.year) : null;
  return fromYear || 'SET_1';
}

function bindDragDrop() {
  document.querySelectorAll('.slot[data-entry-id]').forEach(node => {
    node.addEventListener('dragstart', event => {
      if (isReadOnlyMode()) {
        event.preventDefault();
        return;
      }
      const entryId = node.dataset.entryId;
      const day = node.dataset.day;
      const period = node.dataset.period;
      const entry = resolveSlotEntry(entryId, day, period);

      // Rule PER-12: Pinned slots are locked against dragging
      if (entry && entry.pinned) {
        event.preventDefault();
        if (typeof showToast === 'function') showToast('Pinned slot is locked and cannot be moved (Rule PER-12).', 'warn');
        else notify('Pinned slot is locked and cannot be moved (Rule PER-12).', 'warn');
        return;
      }

      event.dataTransfer.effectAllowed = 'copyMove';
      event.dataTransfer.setData('text/plain', entryId);
      if (entry) {
        try {
          const payload = JSON.stringify({
            type: 'tt-slot',
            entryId: entryId,
            day: day,
            period: period,
            section: state.filterSection || entry.section,
            slot: entry
          });
          event.dataTransfer.setData('application/json', payload);
        } catch (_) {}
      }
      node.classList.add('dragging');
    });

    node.addEventListener('dragend', () => {
      node.classList.remove('dragging');
      document.querySelectorAll('.drop-target').forEach(c => c.classList.remove('drop-target'));
    });
  });

  // Drag a curriculum subject (or Blend part / 2P double) from tray onto grid
  document.querySelectorAll('.tt-tray-subj-row[draggable="true"], .tt-tray-drag-chip[draggable="true"]').forEach(trayEl => {
    trayEl.addEventListener('dragstart', event => {
      event.stopPropagation();
      if (isReadOnlyMode()) {
        event.preventDefault();
        return;
      }
      const kind = trayEl.dataset.dragKind || 'single';
      const span = kind === 'lab' ? 3 : (kind === 'double' ? 2 : 1);
      const payload = {
        type: 'tt-tray-subject',
        subject: trayEl.dataset.subject || '',
        subjectId: trayEl.dataset.subjectId || null,
        teacher: trayEl.dataset.teacher || '',
        teacherId: trayEl.dataset.teacherId || null,
        room: trayEl.dataset.room || '',
        kind,
        part: trayEl.dataset.part || 'single',
        duration: span,
        span
      };
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('text/plain', `tray:${payload.subject}`);
      try { event.dataTransfer.setData('application/json', JSON.stringify(payload)); } catch (_) {}
    });

    trayEl.addEventListener('dragend', () => {
      document.querySelectorAll('.drop-target').forEach(c => c.classList.remove('drop-target'));
    });
  });

  document.querySelectorAll('.slot-add, .slot[data-entry-id]').forEach(node => {
    node.addEventListener('dragover', event => {
      // Cross-Pane Domain Validation
      const targetPane = node.closest('.tt-tab-pane');
      const targetTabId = targetPane?.dataset?.tabId;
      const targetTab = window.workspace?.getTab(targetTabId);

      // Block drops onto analytical projections or read-only views
      if (targetTab && (targetTab.viewType !== 'section' || (state.env || targetTab.mode) !== 'development')) {
        event.dataTransfer.dropEffect = 'none';
        return;
      }

      if (!isReadOnlyMode()) {
        event.preventDefault();
        node.classList.add('drop-target');
        event.dataTransfer.dropEffect = event.ctrlKey || event.metaKey ? 'copy' : 'move';
      }
    });
    node.addEventListener('dragleave', () => node.classList.remove('drop-target'));
    node.addEventListener('drop', event => {
      event.preventDefault();
      node.classList.remove('drop-target');
      if (isReadOnlyMode()) {
        return;
      }
      const rawText = event.dataTransfer.getData('text/plain');
      let rawJson = null;
      try { rawJson = event.dataTransfer.getData('application/json'); } catch (_) {}
      const rawData = rawJson || rawText;
      if (rawData) {
        let scratchpadSlot = null;
        let traySubject = null;
        let slotDragId = null;
        try {
          if (typeof rawData === 'string' && rawData.startsWith('{')) {
            const parsed = JSON.parse(rawData);
            if (parsed && parsed.type === 'tt-scratchpad-slot') {
              scratchpadSlot = parsed.slot || parsed;
            } else if (parsed && parsed.type === 'tt-tray-subject') {
              traySubject = parsed;
            } else if (parsed && parsed.type === 'tt-slot' && parsed.entryId) {
              slotDragId = parsed.entryId;
            }
          }
        } catch (e) {}

        if (scratchpadSlot && window.TimetableScratchpad) {
          window.TimetableScratchpad.executeCellPaste(scratchpadSlot, node.dataset.day, node.dataset.period, state.filterSection);
          return;
        }
        if (traySubject) {
          const day = node.dataset.day;
          const period = node.dataset.period;
          const currentSection = state.filterSection;
          const span = Number(traySubject.duration || 1);
          const kind = traySubject.kind || 'single';
          const structErrs = checkStructuralSlot({ day, period, duration: span, span });
          if (structErrs.length) return notify(structErrs[0].message, 'error');

          const occupied = state.entries.find(x => x.day === day && (!currentSection || x.section === currentSection) && slotCoversPeriod(x, period));
          if (occupied) return notify('Target cell is already occupied.', 'error');

          const roomDoc = traySubject.room ? resolveMasterRoom(traySubject.room) : null;
          const cand = {
            id: uid(),
            day,
            period,
            duration: span,
            span,
            kind,
            part: traySubject.part || 'single',
            isLab: kind === 'lab',
            type: kind === 'lab' ? 'Lab' : 'Theory',
            subject: traySubject.subject,
            subjectId: traySubject.subjectId || null,
            teacher: traySubject.teacher || '',
            teacherId: traySubject.teacherId || null,
            room: traySubject.room || '',
            roomId: roomDoc ? roomDoc._id : null,
            section: currentSection,
            combinedWith: [],
            status: 'draft'
          };
          if (!cand.teacher || !cand.room) {
            return openEntryModal(null, { day, period, ...cand });
          }
          recordHistory(`Place ${cand.subject} from tray`);
          state.entries.push(cand);
          markCurrentTabDirty();
          render();
          persistState();
          return;
        }
        moveEntryTo(slotDragId || rawText || rawData, node.dataset.day, node.dataset.period, event.ctrlKey || event.metaKey);
      }
    });
  });
}

async function onSectionChange(newSection) {
  if (!newSection) return;

  if (window.workspace) {
    if (state.view === 'attendance') {
      state.filterSection = newSection;
  applyTimingSet(TIMING_SETS, newSection);
      setLiveSyncStatus('loading', 'Loading..');
      await loadAttendanceInsights();
      render();
  updateLiveSyncFromCurrentState();
      return;
    }
    if (state.view === 'history') {
      state.filterSection = newSection;
  applyTimingSet(TIMING_SETS, newSection);
      setLiveSyncStatus('loading', 'Loading..');
      await loadVersions();
      render();
  updateLiveSyncFromCurrentState();
      return;
    }
    if (state.view === 'exports') {
      state.filterSection = newSection;
  applyTimingSet(TIMING_SETS, newSection);
      render();
      const classId = getSelectedClassId();
      if (classId) {
        apiCall('GET', '/timetable/section/' + classId).then(sec => {
          state.entries = flattenSlots(sec.slots || {});
        }).catch(() => {
          if (typeof dbToast === 'function') dbToast('Unable to load the timetable right now. Check your connection and try again.', 'error');
        });
      }
      return;
    }
    if (state.view === 'overview' || state.view === 'workload' || state.view === 'rooms') {
      state.filterSection = newSection;
  applyTimingSet(TIMING_SETS, newSection);
      render();
      return;
    }

    // In Class Timetable: Open or activate class tab!
    // From a workspace draft, another class of that workspace opens its workspace draft too.
    const from = window.workspace.getActiveTab()?.viewParams || {};
    const newCls = (_masterData.classes || []).find(c => c.name === newSection);
    const inWs = from.workspaceId && newCls && matrixWorkspaces().some(w =>
      String(w._id) === String(from.workspaceId) && (w.classIds || []).map(String).includes(String(newCls._id)));
    const cfg = classTabConfig(newSection, inWs ? { workspaceId: from.workspaceId, workspaceName: from.workspaceName } : {});
    if (window.workspace.tabs.has(cfg.id)) {
      window.workspace.activateTab(cfg.id);
    } else {
      window.workspace.openTab(cfg);
    }

    // Ensure tabstrip & viewport container are visible and full-page is hidden
    const tabstripBar = document.getElementById('tt-tabstrip-bar');
    const viewportContainer = document.getElementById('viewport-container');
    const fullPage = document.getElementById('tt-full-page-container');
    if (tabstripBar) tabstripBar.style.display = '';
    if (viewportContainer) viewportContainer.style.display = '';
    if (fullPage) {
      fullPage.style.display = 'none';
      fullPage.innerHTML = '';
    }
    state.view = 'grid';
    document.querySelectorAll('.sb-item[data-view]').forEach(x => x.classList.toggle('act', x.dataset.view === 'grid'));
    return;
  }

  state.filterSection = newSection;
  applyTimingSet(TIMING_SETS, newSection);
  await loadState();
  if (state.view === 'history') await loadVersions();
  if (state.view === 'attendance') await loadAttendanceInsights();
  render();
}

// ── Event Bindings ──

// ── HOD Hotfix Fast-Lane & Scheduled Go-Live UI ──

function openScheduleDeployModal(commitTrackId = null) {
  document.getElementById('schedule-deploy-modal')?.remove();
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-bg open';
  backdrop.id = 'schedule-deploy-modal';
  backdrop.style.zIndex = '10500';

  const minIso = new Date(Date.now() + 5 * 60 * 1000).toISOString().slice(0, 16);

  backdrop.innerHTML = `
    <div class="modal" style="max-width:500px;border-radius:12px;overflow:hidden;">
      <div class="modal-hd" style="background:#f0fdf4;border-bottom:1px solid #bbf7d0;padding:16px 20px;display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
        <div>
          <div style="display:flex;align-items:center;gap:8px;color:#166534;">
            <span style="font-size:20px;">🕒</span>
            <h3 style="margin:0;font-size:16px;font-weight:700;">Scheduled Production Deployment</h3>
          </div>
          <p style="margin:4px 0 0;font-size:12px;color:#15803d;">
            Schedule an approved timetable commit for future activation (e.g. semester start date).
          </p>
        </div>
        <button type="button" class="modal-close" id="close-schedule-modal-x" aria-label="Close">×</button>
      </div>
      <div class="modal-bd" style="padding:20px;display:flex;flex-direction:column;gap:14px;">
        <div class="fg">
          <label class="fl" style="font-weight:600;font-size:12px;margin-bottom:4px;display:block">Go-Live Date & Time (IST):</label>
          <input type="datetime-local" id="schedule-golive-input" class="fi" min="${minIso}" style="width:100%;box-sizing:border-box;padding:8px 12px;font-size:14px;">
        </div>
        <div id="schedule-countdown-chip" style="background:#f8fafc;border:1px solid #e2e8f0;padding:10px 14px;border-radius:8px;font-size:12px;color:#475569;display:flex;align-items:center;gap:6px;">
          <span>🕒</span> <span>Select a future date and time above.</span>
        </div>
        <div style="background:#fffbeb;border:1px solid #fef3c7;padding:10px 14px;border-radius:8px;font-size:11.5px;color:#92400e;">
          <b>Pre-Flight Notice:</b> If physical room maintenance or faculty leaves are scheduled prior to this date, Stage 0 Deploy Gate will verify them automatically at go-live.
        </div>
      </div>
      <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:10px;padding:14px 20px;background:#f9fafb;border-top:1px solid #e5e7eb;">
        <button type="button" class="btn-out" id="cancel-schedule-modal">Cancel</button>
        <button type="button" class="btn-pri" id="confirm-schedule-btn" disabled style="display:inline-flex;align-items:center;gap:6px;opacity:0.5;cursor:not-allowed;">
          🕒 Confirm Scheduled Deploy
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);

  const onScheduleKey = (e) => { if (e.key === 'Escape') closeModal(); };
  const closeModal = () => {
    document.removeEventListener('keydown', onScheduleKey);
    backdrop.classList.remove('open');
    setTimeout(() => backdrop.remove(), 150);
  };

  document.addEventListener('keydown', onScheduleKey);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
  backdrop.querySelector('#close-schedule-modal-x')?.addEventListener('click', closeModal);
  backdrop.querySelector('#cancel-schedule-modal')?.addEventListener('click', closeModal);

  const input = backdrop.querySelector('#schedule-golive-input');
  const chip = backdrop.querySelector('#schedule-countdown-chip');
  const confirmBtn = backdrop.querySelector('#confirm-schedule-btn');

  input?.addEventListener('input', () => {
    const val = input.value;
    if (!val) {
      confirmBtn.disabled = true;
      confirmBtn.style.opacity = '0.5';
      confirmBtn.style.cursor = 'not-allowed';
      chip.innerHTML = '<span>🕒</span> <span>Select a future date and time above.</span>';
      return;
    }
    const targetDate = new Date(val);
    const diffMs = targetDate.getTime() - Date.now();
    if (diffMs <= 0) {
      confirmBtn.disabled = true;
      confirmBtn.style.opacity = '0.5';
      confirmBtn.style.cursor = 'not-allowed';
      chip.innerHTML = '<span style="color:#dc2626;">⚠ Go-live timestamp must be in the future.</span>';
      return;
    }
    const days = Math.floor(diffMs / (24 * 3600 * 1000));
    const hours = Math.floor((diffMs % (24 * 3600 * 1000)) / (3600 * 1000));
    const mins = Math.floor((diffMs % (3600 * 1000)) / (60 * 1000));
    chip.innerHTML = `<span style="color:#166534;font-weight:600;">🕒 Deploys in ${days}d ${hours}h ${mins}m (${targetDate.toLocaleString('en-IN')})</span>`;
    confirmBtn.disabled = false;
    confirmBtn.style.opacity = '1';
    confirmBtn.style.cursor = 'pointer';
  });

  confirmBtn?.addEventListener('click', async () => {
    const val = input.value;
    if (!val) return;
    const goLiveAt = new Date(val).toISOString();

    const scheduleTask = async () => {
      if (commitTrackId) {
        await apiCall('POST', `/timetable/commits/${commitTrackId}/schedule`, { goLiveAt });
      } else {
        // A draft is scheduled by submitting it with a go-live time (task 1.6).
        await submitDevelopmentClass({
          classId: getSelectedClassId(),
          message: 'Scheduled future deployment from Development Workspace',
          goLiveAt,
          silentToast: true
        });
      }
      document.querySelectorAll('.modal-backdrop.open').forEach(m => m.classList.remove('open'));
      await loadState();
      render();
    };

    try {
      if (typeof withBtn === 'function') {
        await withBtn(confirmBtn, { busy: 'Scheduling…', done: 'Scheduled', doneMs: 700, onDone: closeModal }, scheduleTask);
      } else {
        await scheduleTask();
        closeModal();
      }
    } catch (_) {
      if (typeof dbToast === 'function') {
        dbToast(
          commitTrackId
            ? 'Something went wrong while scheduling the deployment. Please try again.'
            : 'Something went wrong while submitting the class. Please try again.',
          'error'
        );
      }
    }
  });
}

// ── WCAG AA Accessibility Overhaul: Matrix Keyboard Navigation ──

function setupMatrixKeyboardNavigation() {
  const grid = document.querySelector('.tt-grid');
  if (!grid) return;
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-label', 'Weekly Timetable Matrix');

  let announcer = document.getElementById('tt-a11y-announcer');
  if (!announcer) {
    announcer = document.createElement('div');
    announcer.id = 'tt-a11y-announcer';
    announcer.className = 'sr-only';
    announcer.setAttribute('aria-live', 'polite');
    announcer.setAttribute('aria-atomic', 'true');
    announcer.style.cssText = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;';
    document.body.appendChild(announcer);
  }

  if (grid._a11yKeyHandler) {
    grid.removeEventListener('keydown', grid._a11yKeyHandler);
  }

  grid._a11yKeyHandler = function(e) {
    const activeBtn = document.activeElement?.closest('button.slot');
    if (!activeBtn || !grid.contains(activeBtn)) return;

    const currentDay = activeBtn.dataset.day;
    const currentPeriod = activeBtn.dataset.period;
    if (!currentDay || !currentPeriod) return;

    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const dayIdx = days.indexOf(currentDay);
    const pNum = parseInt(currentPeriod.replace(/\D/g, ''), 10) || 1;

    let targetDay = currentDay;
    let targetP = pNum;

    if (e.key === 'ArrowRight') {
      targetP = Math.min(9, pNum + 1);
    } else if (e.key === 'ArrowLeft') {
      targetP = Math.max(1, pNum - 1);
    } else if (e.key === 'ArrowDown') {
      if (dayIdx >= 0 && dayIdx < days.length - 1) targetDay = days[dayIdx + 1];
    } else if (e.key === 'ArrowUp') {
      if (dayIdx > 0) targetDay = days[dayIdx - 1];
    } else if (e.key === 'Escape') {
      document.querySelectorAll('.modal-backdrop.open').forEach(m => {
        m.classList.remove('open');
        setTimeout(() => m.remove(), 150);
      });
      return;
    } else {
      return;
    }

    e.preventDefault();
    const targetPeriodCode = `P${targetP}`;
    const targetBtn = grid.querySelector(`button.slot[data-day="${targetDay}"][data-period="${targetPeriodCode}"]`)
      || grid.querySelector(`button.slot[data-day="${targetDay}"][data-period="${targetP}"]`);

    if (targetBtn) {
      targetBtn.focus();
      const sub = targetBtn.querySelector('.slot-subject')?.textContent?.trim() || 'Empty';
      const fac = targetBtn.querySelector('.slot-staff')?.textContent?.trim() || '';
      const rm = targetBtn.querySelector('.slot-room-row')?.textContent?.trim() || '';
      announcer.textContent = `${targetDay}, Period ${targetP}: ${sub} ${fac} ${rm}`;
    }
  };

  grid.addEventListener('keydown', grid._a11yKeyHandler);
}

function bindView() {
  const isMatrixView = state.view === 'grid' || state.view === 'production' || state.view === 'editor';
  if (isMatrixView) {
    setupMatrixKeyboardNavigation();
  }
  if (state.view === 'dashboard') {
    bindDashboardCockpit();
    return;
  }
  if (state.view === 'subjects') {
    bindSubjectsView();
    return;
  }
  if (state.view === 'autogen') {
    if (window.TTAutogen && typeof window.TTAutogen.mount === 'function') {
      const fp = document.getElementById('tt-full-page-container');
      const from = window.TTAutogenOpen || {
        fresh: false,
        workspaceId: (typeof activeTabWorkspaceId === 'function' ? activeTabWorkspaceId() : '') || (state?.workspace?._id || ''),
        classId: (typeof getSelectedClassId === 'function' ? getSelectedClassId() : '') || (state?.selectedClassId || '')
      };
      window.TTAutogenOpen = null;
      window.TTAutogen.mount(fp, from);
    }
    return;
  }

  if (isMatrixView) {
    bindDragDrop();
  }

  // Context menu on slots is handled globally via delegated document listener in bindGlobal()

  // Section filter - opens newly selected class in a new tab
  $('#section-filter')?.addEventListener('change', async e => {
    onSectionChange(e.target.value);
  });

  // Search
  $('#entry-search')?.addEventListener('input', e => {
    state.search = e.target.value;
    const cursorPos = e.target.selectionStart;
    const clearBtn = $('#entry-search-clear');
    if (clearBtn) {
      clearBtn.style.display = state.search ? 'flex' : 'none';
    }
    render();
    const searchEl = $('#entry-search');
    if (searchEl) {
      searchEl.focus();
      if (typeof cursorPos === 'number') searchEl.setSelectionRange(cursorPos, cursorPos);
    }
  });

  // Inline Search Clear button ('x')
  $('#entry-search-clear')?.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    state.search = '';
    render();
    const searchEl = $('#entry-search');
    if (searchEl) {
      searchEl.value = '';
      searchEl.focus();
    }
  });

  $('#clear-filters')?.addEventListener('click', () => {
    state.search = '';
    state.filterSection = SECTIONS[0] || '';
    loadState().then(async () => {
      if (state.view === 'history') await loadVersions();
      if (state.view === 'attendance') await loadAttendanceInsights();
      render();
    });
  });

  // Action buttons
  $('#add-entry-btn')?.addEventListener('click', () => {
    if (!isReadOnlyMode()) {
      if (!state.entries.length) {
        state.showEmptyGrid = true;
        if (!state.showEmptyGridSections) state.showEmptyGridSections = new Set();
        if (state.filterSection) state.showEmptyGridSections.add(state.filterSection);
        const activeTab = window.workspace?.getActiveTab();
        if (activeTab && state.tabData && state.tabData[activeTab.id]) {
          state.tabData[activeTab.id].showEmptyGrid = true;
        }
        render();
      }
      openEntryModal();
    } else {
      notify(state.draftTemplateStatus === 'pending_approval' ? 'This draft is locked for HoD verification.' : 'Production is view-only. Switch to Development to edit drafts.', 'warn');
    }
  });
  $('#empty-add')?.addEventListener('click', (e) => {
    e.preventDefault();
    if (!isReadOnlyMode()) {
      openBlankMatrix();
    } else {
      notify(state.draftTemplateStatus === 'pending_approval' ? 'This draft is locked for HoD verification.' : 'Production is view-only. Switch to Development to edit drafts.', 'warn');
    }
  });
  $('#export-btn')?.addEventListener('click', exportCurrent);
  $('#view-compare-btn')?.addEventListener('click', () => {
    if (window.TimetableCompare) {
      window.TimetableCompare.showModal({
        workspaceId: state.devWorkspaceId || state.workspaceId || state.activeWorkspaceId,
        classId: getSelectedClassId()
      });
    }
  });
  $('#share-ws-btn')?.addEventListener('click', () => {
    if (window.TimetableShare && state.devWorkspaceId) {
      window.TimetableShare.openShareModal({
        workspaceId: state.devWorkspaceId,
        workspaceName: state.devWorkspaceName || 'Timetable Workspace'
      });
    }
  });
  $('#comments-ws-btn')?.addEventListener('click', () => {
    if (window.TimetableShare && state.devWorkspaceId) {
      window.TimetableShare.openComments({
        workspaceId: state.devWorkspaceId,
        draftId: state.devWorkspaceId,
        classId: getSelectedClassId() || '',
        className: state.filterSection || '',
        canComment: canUserComment()
      });
    }
  });
  if (!window._ttCollabEventsBound) {
    window._ttCollabEventsBound = true;
    window.addEventListener('timetable:peer-op', async (ev) => {
      const detail = ev.detail || {};
      const curClassId = getSelectedClassId();
      if (state.env === 'development' && state.devWorkspaceId && String(detail.workspaceId || detail.draftId || '') === String(state.devWorkspaceId)) {
        if (!state.dirty && curClassId) {
          await loadState(curClassId, window.workspace?.activeTabId, true).catch(() => {});
          render();
        } else {
          notify('Peer updated this draft workspace.', 'info');
        }
      }
    });
    window.addEventListener('timetable:access-revoked', () => {
      state.activeShares = [];
      state.workspaceCapabilities = null;
      if (state.env === 'development' && !canAccessDev()) {
        updateWorkspaceMode('production');
        loadState().then(() => render()).catch(() => {});
      }
    });
  }
  $('#compare-draft')?.addEventListener('click', () => {
    switchEnv('development');
  });

  // Workload sub-tabs
  $('#tab-workload-fac')?.addEventListener('click', () => {
    state.workloadTab = 'faculty';
    render();
  });
  $('#tab-workload-sch')?.addEventListener('click', () => {
    state.workloadTab = 'schedule';
    render();
  });
  $('#tab-workload-set')?.addEventListener('click', () => {
    state.workloadTab = 'settings';
    render();
  });
  if (window.TTWorkloadView && typeof window.TTWorkloadView.bind === 'function') {
    window.TTWorkloadView.bind();
  }

  // Report & analytics exports
  $('#export-workload-btn')?.addEventListener('click', exportWorkloadCSV);
  $('#export-workload-csv-btn')?.addEventListener('click', exportWorkloadCSV);
  $('#export-subjects-btn')?.addEventListener('click', exportSubjectDistributionCSV);
  $('#export-subjects-csv-btn')?.addEventListener('click', exportSubjectDistributionCSV);
  $('#export-rooms-btn')?.addEventListener('click', exportRoomUtilizationCSV);
  $('#export-rooms-csv-btn')?.addEventListener('click', exportRoomUtilizationCSV);

  // Version history buttons

  const histContainer = document.getElementById('tt-history-module-container');
  if (histContainer && window.TimetableHistoryView) {
    const hv = new window.TimetableHistoryView(histContainer);
    hv.load({
      lens: state.env || 'production',
      workspaceId: state.activeWorkspaceId,
      deptId: state.deptId,
      embedded: true
    });
  }

  $('#refresh-versions-btn')?.addEventListener('click', async () => {
    notify('Refreshing version logs…', 'saving');
    await loadVersions();
    render();
    notify('Version history updated.', 'success');
  });
  document.querySelectorAll('.restore-version-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const vid = btn.dataset.versionId;
      if (vid) restoreVersion(vid, btn);
    });
  });
  document.querySelectorAll('.inspect-version-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const vid = btn.dataset.versionId;
      if (vid) inspectVersion(vid);
    });
  });
  // Compare two Development versions: tick two rows, then the button
  const compareBtn = $('#compare-versions-btn');
  const compareBoxes = [...document.querySelectorAll('.compare-version-cb')];
  const ticked = () => compareBoxes.filter(b => b.checked);
  compareBoxes.forEach(box => {
    box.addEventListener('change', () => {
      if (ticked().length > 2) box.checked = false; // two at most
      if (compareBtn) compareBtn.disabled = ticked().length !== 2;
    });
  });
  compareBtn?.addEventListener('click', () => {
    const [a, b] = ticked().map(x => x.dataset.versionId);
    // older first: the list is newest first
    const order = (state.versions || []).map(v => String(v._id));
    const pair = [a, b].sort((x, y) => order.indexOf(y) - order.indexOf(x));
    if (pair.length === 2) openVersionCompare(pair[0], pair[1]);
  });

  // Attendance Insights buttons & controls
  document.querySelectorAll('.att-range-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      state.attendanceRange = parseInt(btn.dataset.days, 10) || 30;
      await loadAttendanceInsights();
      render();
    });
  });

  $('#att-subject-filter')?.addEventListener('change', async e => {
    state.attendanceSubject = e.target.value;
    await loadAttendanceInsights();
    render();
  });

  $('#att-student-search')?.addEventListener('input', e => {
    state.attendanceSearch = e.target.value;
    render();
    const input = $('#att-student-search');
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });

  $('#export-attendance-csv')?.addEventListener('click', exportAttendanceCSV);
  $('#refresh-attendance-btn')?.addEventListener('click', async () => {
    const btn = $('#refresh-attendance-btn');
    const refreshTask = async () => {
      const ok = await loadAttendanceInsights();
      render();
      if (!ok) throw new Error('Refresh failed');
    };
    try {
      if (typeof withBtn === 'function') {
        await withBtn(btn, { busy: 'Refreshing…', done: 'Refreshed' }, refreshTask);
      } else {
        await refreshTask();
      }
    } catch (_) {}
  });

  // Faculty Schedule Filter (Item 8)
  $('#faculty-filter')?.addEventListener('change', e => {
    state.selectedFaculty = e.target.value;
    render();
  });

  // Hall Occupancy Map Day Tab Binding
  document.querySelectorAll('.tt-hall-day-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      state.hallMapDay = btn.dataset.day;
      render();
    });
  });

  // Commit Approvals Tracker (Phase 9.2: FEAT-9, PUB-4, PUB-5, PUB-11..14)
  const commitMount = document.getElementById('tt-commit-approvals-mount');
  if (commitMount && window.TimetableApprovals && typeof window.TimetableApprovals.renderCommitTracker === 'function') {
    window.TimetableApprovals.renderCommitTracker(commitMount, state.commitApprovals || [], {
      onRefresh: async () => {
        await Promise.all([loadCommitApprovals(), loadState().catch(() => {})]);
        render();
      }
    });
  }
  $('#refresh-commit-approvals-btn')?.addEventListener('click', async () => {
    notify('Refreshing push approvals…', 'saving');
    await loadCommitApprovals();
    render();
    notify('Push approvals updated.', 'success');
  });

  $('#add-preset-btn')?.addEventListener('click', () => openPresetModal(null));
  document.querySelectorAll('.edit-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const pid = btn.dataset.presetId;
      const found = LAYOUT_PRESETS.find(p => (p._id || p.id) === pid);
      openPresetModal(found || { _id: pid, name: 'Standard Preset', timingSet: 'SET_1' });
    });
  });
  document.querySelectorAll('.delete-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const pid = btn.dataset.presetId;
      deletePreset(pid);
    });
  });

  // Duplicate Day Schedule buttons (Item 10)
  document.querySelectorAll('.duplicate-day-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const day = btn.dataset.day;
      if (day) openDuplicateDayModal(day);
    });
  });

  // Slot Resize Handles (Item 10)
  document.querySelectorAll('.slot-resize-handle').forEach(handle => {
    handle.addEventListener('click', e => {
      e.stopPropagation();
      if (isReadOnlyMode()) return;
      const entryId = handle.dataset.entryId;
      if (entryId) extendSlotDuration(entryId);
    });
  });

  // Slot clicks (1-click to select, double-click for details modal)
  document.querySelectorAll('.slot[data-entry-id]').forEach(node => {
    node.addEventListener('click', (e) => {
      handleSlotClick(node, e);
    });
    node.addEventListener('dblclick', (e) => {
      handleSlotDblClick(node, e);
    });
  });

  // Empty slot clicks
  document.querySelectorAll('.slot-add').forEach(node => node.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isReadOnlyMode()) {
      notify(state.draftTemplateStatus === 'pending_approval' ? 'This draft is locked for HoD verification.' : 'Production is view-only. Switch to Development to edit drafts.', 'warn');
      return;
    }
    if (window.TimetableScratchpad && typeof window.TimetableScratchpad.setFocusedCell === 'function') {
      window.TimetableScratchpad.setFocusedCell(node.dataset.day, node.dataset.period, state.filterSection);
    }
    openEntryModal(null, { day: node.dataset.day, period: node.dataset.period });
  }));

  // Free slot scheduling
  document.querySelectorAll('[id^="free-"]').forEach(node => node.addEventListener('click', () => {
    if (isReadOnlyMode()) return;
    const parts = node.id.slice(5).split('-');
    openEntryModal(null, { day: parts[0], period: parts[1] });
  }));

  // Print button
  document.querySelectorAll('#print-btn').forEach(btn => btn.addEventListener('click', () => {
    const effDate = getEffectiveDateForDisplay();
    const meta = document.getElementById('print-meta');
    if (meta) {
      meta.textContent = `Section: ${state.filterSection || 'All'} · Academic Timetable · Effective Date: ${effDate} · Generated: ${new Date().toLocaleDateString()}`;
    }
    const phMeta = document.querySelector('.ph-meta');
    if (phMeta) {
      phMeta.textContent = `Section: ${state.filterSection || 'All'} · Academic Timetable · Effective Date: ${effDate} · Generated: ${new Date().toLocaleDateString()}`;
    }
    window.print();
  }));

  // Academic Calendar Syllabus Horizon modal (Item 12)
  $('#open-syllabus-coverage-btn')?.addEventListener('click', () => {
    const target = document.getElementById('teaching-periods-coverage-section');
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      openSyllabusCoverageModal();
    }
  });
}

function bindGlobal() {
  // Hide context menu and deselect slot on outer click
  document.addEventListener('click', event => {
    if (!event.target.closest('#tt-context-menu')) hideContextMenu();
    if (!event.target.closest('.slot, .modal, .modal-bg, .tt-scratchpad-drawer, .tt-scratchpad-fab, #tt-context-menu, .tt-custom-dropdown, .tt-cascade-dropdown, button, input, select, textarea, [contenteditable="true"]')) {
      if (state.selectedId) {
        state.selectedId = null;
        document.querySelectorAll('.slot.selected').forEach(el => el.classList.remove('selected'));
      }
    }
  });

  // Delegated section filter change listener (opens new tab)
  document.addEventListener('change', e => {
    if (e.target && e.target.id === 'section-filter') {
      onSectionChange(e.target.value);
    }
  });

  // Delegated click listener for all toolbar, action, and export buttons (Item 4)
  document.addEventListener('click', e => {
    const notifBellBtn = e.target.closest('#tt-notif-bell-btn');
    if (notifBellBtn) {
      e.preventDefault();
      e.stopPropagation();
      switchTab('notifications');
      return;
    }

    // Force Save Button click (Topbar or floating pill)
    const forceSaveBtn = e.target.closest('#tt-topbar-force-save-btn, #tt-pill-force-save-btn, .tt-force-save-btn');
    if (forceSaveBtn) {
      e.preventDefault();
      e.stopPropagation();
      forceSaveTimetable();
      return;
    }

    // In-input search clear click ('x')
    const searchClear = e.target.closest('#entry-search-clear, .tt-cascade-search-clear');
    if (searchClear) {
      e.preventDefault();
      e.stopPropagation();
      state.search = '';
      render();
      const searchEl = document.getElementById('entry-search');
      if (searchEl) {
        searchEl.value = '';
        searchEl.focus();
      }
      return;
    }

    // Teaching Periods & Syllabus Coverage Swap Handlers (Development Mode)
    const editDirectBtn = e.target.closest('#slot-modal-edit-entry-btn, .btn-slot-card-edit, .btn-edit-single-slot');
    if (editDirectBtn) {
      e.preventDefault();
      e.stopPropagation();
      const coverageModal = document.getElementById('subject-coverage-slot-modal');
      if (coverageModal) {
        coverageModal.classList.remove('open');
        coverageModal.remove();
      }
      return;
    }

    const swapSubjBtn = e.target.closest('.btn-swap-subject');
    if (swapSubjBtn) {
      e.preventDefault();
      e.stopPropagation();
      const subject = swapSubjBtn.dataset.subject;
      const teacher = swapSubjBtn.dataset.teacher;
      openSubjectOnlySwapModal(subject, teacher);
      return;
    }

    const swapTeacherBtn = e.target.closest('.btn-swap-teacher');
    if (swapTeacherBtn) {
      e.preventDefault();
      e.stopPropagation();
      const subject = swapTeacherBtn.dataset.subject;
      const teacher = swapTeacherBtn.dataset.teacher;
      openTeacherOnlySwapModal(subject, teacher);
      return;
    }

    // Freeze Day & Timing headers toggle
    const freezeBtn = e.target.closest('.btn-freeze-toggle, .th-freeze-btn');
    if (freezeBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleFreezePanes();
      return;
    }

    // Cascade Department trigger
    const deptTrigger = e.target.closest('#tt-dept-trigger');
    if (deptTrigger) {
      e.preventDefault();
      e.stopPropagation();
      toggleDeptDropdown(deptTrigger);
      return;
    }

    // Cascade Batch trigger
    const batchTrigger = e.target.closest('#tt-batch-trigger');
    if (batchTrigger) {
      e.preventDefault();
      e.stopPropagation();
      toggleBatchDropdown(batchTrigger);
      return;
    }

    // Cascade Item selection (Dept or Batch)
    const cascadeItem = e.target.closest('.tt-cascade-item');
    if (cascadeItem) {
      e.preventDefault();
      const type = cascadeItem.dataset.type;
      const val = cascadeItem.dataset.value;
      if (type === 'dept') selectDepartment(val);
      else if (type === 'batch') selectBatch(val);
      return;
    }

    // Cascade Reset button click (Reset Dept or Reset Batch)
    const cascadeResetBtn = e.target.closest('.tt-cascade-reset');
    if (cascadeResetBtn) {
      e.preventDefault();
      const action = cascadeResetBtn.dataset.action;
      if (action === 'reset-dept') selectDepartment('all');
      else if (action === 'reset-batch') selectBatch('all');
      return;
    }

    // 0e0. Class selector card left header click
    const classCardHeader = e.target.closest('#tt-class-selector-card .tt-class-selector-left');
    if (classCardHeader) {
      e.preventDefault();
      e.stopPropagation();
      toggleClassDropdown(classCardHeader);
      return;
    }

    // Custom Class/Section Dropdown trigger
    const classTrigger = e.target.closest('#tt-class-dropdown-trigger');
    if (classTrigger) {
      e.preventDefault();
      e.stopPropagation();
      toggleClassDropdown(classTrigger);
      return;
    }

    // Custom Class/Section Dropdown option item
    const classItem = e.target.closest('#tt-class-options-list .tt-dropdown-item');
    if (classItem && classItem.dataset.value) {
      e.preventDefault();
      selectClassSection(classItem.dataset.value, classItem);
      return;
    }

    // Custom Class/Section Search clear button
    const clearSearchBtn = e.target.closest('#tt-class-search-clear');
    if (clearSearchBtn) {
      e.preventDefault();
      const dd = clearSearchBtn.closest('#tt-class-dropdown');
      const sInput = dd ? dd.querySelector('#tt-class-search-input') : document.getElementById('tt-class-search-input');
      if (sInput) {
        sInput.value = '';
        filterClassDropdown('', sInput);
        sInput.focus();
      }
      return;
    }

    // 0g1. Custom Faculty Dropdown trigger or card header click
    const facultyTrigger = e.target.closest('#tt-faculty-dropdown-trigger, #tt-faculty-selector-card .tt-class-selector-left');
    if (facultyTrigger) {
      e.preventDefault();
      e.stopPropagation();
      toggleFacultyDropdown(facultyTrigger);
      return;
    }

    // 0g2. Custom Faculty Dropdown option item
    const facultyItem = e.target.closest('#tt-faculty-options-list .tt-dropdown-item');
    if (facultyItem && facultyItem.dataset.value) {
      e.preventDefault();
      selectFaculty(facultyItem.dataset.value);
      return;
    }

    // 0g3. Custom Faculty Search clear button
    const clearFacultySearchBtn = e.target.closest('#tt-faculty-search-clear');
    if (clearFacultySearchBtn) {
      e.preventDefault();
      const dd = clearFacultySearchBtn.closest('#tt-faculty-dropdown');
      const sInput = dd ? dd.querySelector('#tt-faculty-search-input') : document.getElementById('tt-faculty-search-input');
      if (sInput) {
        sInput.value = '';
        filterFacultyDropdown('', sInput);
        sInput.focus();
      }
      return;
    }

    // 0g4. Custom Room Dropdown trigger or card header click
    const roomTrigger = e.target.closest('#tt-room-dropdown-trigger, #tt-room-selector-card .tt-class-selector-left');
    if (roomTrigger) {
      e.preventDefault();
      e.stopPropagation();
      toggleRoomDropdown(roomTrigger);
      return;
    }

    // 0g5. Custom Room Dropdown option item
    const roomItem = e.target.closest('#tt-room-options-list .tt-dropdown-item');
    if (roomItem && roomItem.dataset.value) {
      e.preventDefault();
      selectRoom(roomItem.dataset.value);
      return;
    }

    // 0g6. Custom Room Search clear button
    const clearRoomSearchBtn = e.target.closest('#tt-room-search-clear');
    if (clearRoomSearchBtn) {
      e.preventDefault();
      const dd = clearRoomSearchBtn.closest('#tt-room-dropdown');
      const sInput = dd ? dd.querySelector('#tt-room-search-input') : document.getElementById('tt-room-search-input');
      if (sInput) {
        sInput.value = '';
        filterRoomDropdown('', sInput);
        sInput.focus();
      }
      return;
    }

    // Close all Cascade / Custom Dropdowns if clicked outside
    if (!e.target.closest('#tt-dept-dropdown') && !e.target.closest('#tt-batch-dropdown') && !e.target.closest('#tt-class-dropdown') && !e.target.closest('#tt-faculty-dropdown') && !e.target.closest('#tt-room-dropdown') && !e.target.closest('#tt-subj-dept-dropdown') && !e.target.closest('#tt-subj-reg-dropdown') && !e.target.closest('#tt-subj-dropdown') && !e.target.closest('#att-subject-dropdown') && !e.target.closest('#tt-room-selector-card .tt-class-selector-left') && !e.target.closest('#tt-faculty-selector-card .tt-class-selector-left') && !e.target.closest('#tt-class-selector-card .tt-class-selector-left') && !e.target.closest('#tt-subject-selector-card .tt-class-selector-left')) {
      closeCascadeDropdowns();
      closeFacultyDropdown();
      closeRoomDropdown();
    }

    // Publish Draft button
    const pubBtn = e.target.closest('#publish-draft, .btn-publish-draft');
    if (pubBtn) {
      e.preventDefault();
      publishDraft();
      return;
    }

    // Undo button
    const undoBtn = e.target.closest('#undo-btn, .btn-undo');
    if (undoBtn) {
      e.preventDefault();
      if (!undoBtn.disabled && !undoBtn.classList.contains('disabled')) {
        performUndo(e);
      }
      return;
    }

    // Redo button
    const redoBtn = e.target.closest('#redo-btn, .btn-redo');
    if (redoBtn) {
      e.preventDefault();
      if (!redoBtn.disabled && !redoBtn.classList.contains('disabled')) {
        performRedo(e);
      }
      return;
    }

    // Add Entry button
    const addBtn = e.target.closest('#add-entry-btn, .btn-add-entry, #empty-add');
    if (addBtn) {
      e.preventDefault();
      if (addBtn.id === 'empty-add') {
        if (isReadOnlyMode()) {
          notify(state.draftTemplateStatus === 'pending_approval' ? 'This draft is locked for HoD verification.' : 'Production is view-only. Switch to Development to edit drafts.', 'warn');
          return;
        }
        openBlankMatrix();
        return;
      }

      if (isReadOnlyMode()) {
        const slotEl = e.target.closest('button.slot');
        if (slotEl && slotEl.dataset.sessionId) {
          window.openAttendanceInspector(slotEl.dataset.sessionId);
          return;
        }
        notify(state.draftTemplateStatus === 'pending_approval' ? 'This draft is locked for HoD verification.' : 'Production is view-only. Switch to Development to edit drafts.', 'warn');
        return;
      }
      if (!state.entries.length) {
        state.showEmptyGrid = true;
        if (!state.showEmptyGridSections) state.showEmptyGridSections = new Set();
        if (state.filterSection) state.showEmptyGridSections.add(state.filterSection);
        const activeTab = window.workspace?.getActiveTab();
        if (activeTab && state.tabData && state.tabData[activeTab.id]) {
          state.tabData[activeTab.id].showEmptyGrid = true;
        }
        render();
      }
      openEntryModal();
      return;
    }

    // Auto-Generate button — opens dedicated 5-step AutoGen Studio
    const autoGenBtn = e.target.closest('#autogen-btn, .btn-autogen');
    if (autoGenBtn) {
      e.preventDefault();
      if (autoGenBtn.disabled || autoGenBtn.classList.contains('disabled')) return;
      if (!canRunAutoGenUi()) {
        return notify('Only the department timetable coordinator may run Autogen (Rule ROLE-3).', 'error');
      }
      // From a workspace draft AutoGen runs in that workspace; from a main draft it starts a new one.
      const curCls = getSelectedClassId();
      window.TTAutogenOpen = { fresh: true, workspaceId: activeTabWorkspaceId(), classId: curCls ? String(curCls) : '' };
      switchTab('autogen');
      return;
    }

    // Workspace draft: back to the workspace's page
    const backWsBtn = e.target.closest('#tt-back-to-workspace-btn');
    if (backWsBtn) {
      e.preventDefault();
      (async () => {
        if (state.dirty) await persistState().catch(() => {});
        openWorkspacePage(backWsBtn.dataset.workspaceId);
      })();
      return;
    }

    // Clear Draft button
    const clearBtn = e.target.closest('#clear-draft-btn, .btn-clear-draft');
    if (clearBtn) {
      e.preventDefault();
      if (isReadOnlyMode()) {
        notify(state.draftTemplateStatus === 'pending_approval' ? 'This draft is locked for HoD verification.' : 'Timetable is currently read-only in production.', 'warn');
        return;
      }
      clearDraft();
      return;
    }

    // Reset Draft button
    const resetBtn = e.target.closest('#reset-draft, .btn-reset-draft');
    if (resetBtn) {
      e.preventDefault();
      if (isReadOnlyMode()) {
        notify(state.draftTemplateStatus === 'pending_approval' ? 'This draft is locked for HoD verification.' : 'Timetable is currently read-only in production.', 'warn');
        return;
      }
      resetDraft();
      return;
    }

    // Compare Draft button
    const compBtn = e.target.closest('#compare-draft');
    if (compBtn) {
      e.preventDefault();
      switchEnv('development');
      return;
    }

    const viewCompBtn = e.target.closest('#view-compare-btn');
    if (viewCompBtn) {
      e.preventDefault();
      if (window.TimetableCompare) {
        window.TimetableCompare.showModal({
          workspaceId: state.workspaceId || state.activeWorkspaceId,
          classId: getSelectedClassId()
        });
      }
      return;
    }

    // Export current CSV button
    const expCsvBtn = e.target.closest('#export-btn');
    if (expCsvBtn) {
      e.preventDefault();
      exportCurrent();
      return;
    }

    // Export current Excel button
    const expXlsBtn = e.target.closest('#export-excel-btn');
    if (expXlsBtn) {
      e.preventDefault();
      exportCurrentExcel();
      return;
    }

    // Export All Sections CSV button
    const expAllBtn = e.target.closest('#export-all-sections-btn');
    if (expAllBtn) {
      e.preventDefault();
      exportAllSectionsCSV();
      return;
    }

    // Export Workload CSV button
    const expWkBtn = e.target.closest('#export-workload-btn, #export-workload-csv-btn');
    if (expWkBtn) {
      e.preventDefault();
      exportWorkloadCSV();
      return;
    }

    // Export Room Matrix CSV button
    const expRmBtn = e.target.closest('#export-rooms-btn, #export-rooms-csv-btn');
    if (expRmBtn) {
      e.preventDefault();
      exportRoomUtilizationCSV();
      return;
    }

    // Export Subject Distribution CSV button
    const expSubBtn = e.target.closest('#export-subjects-btn, #export-subjects-csv-btn');
    if (expSubBtn) {
      e.preventDefault();
      exportSubjectDistributionCSV();
      return;
    }

    // Print button
    const printBtn = e.target.closest('#print-btn');
    if (printBtn) {
      e.preventDefault();
      window.print();
      return;
    }

    // Slot click to select
    const slotEl = e.target.closest('.slot[data-entry-id]');
    if (slotEl && !e.target.closest('.slot-resize-handle, .slot-change-btn')) {
      handleSlotClick(slotEl, e);
      return;
    }

    // Empty slot + click to add
    const emptySlot = e.target.closest('.slot-add');
    if (emptySlot) {
      if (isReadOnlyMode()) {
        notify(state.draftTemplateStatus === 'pending_approval' ? 'This draft is locked for HoD verification.' : 'Production is view-only. Switch to Development to edit drafts.', 'warn');
        return;
      }
      openEntryModal(null, { day: emptySlot.dataset.day, period: emptySlot.dataset.period });
      return;
    }
  });

  // Delegated slot double click -> Open details popup window
  document.addEventListener('dblclick', e => {
    const slotEl = e.target.closest('.slot[data-entry-id]');
    if (slotEl && !e.target.closest('.slot-resize-handle, .slot-change-btn')) {
      handleSlotDblClick(slotEl, e);
    }
  });

  // Delegated slot right-click -> Open context menu cleanly across tabs, re-renders & read-only modes
  document.addEventListener('contextmenu', e => {
    if (e.target.closest('#tt-context-menu')) {
      e.preventDefault();
      return;
    }
    const directSlot = e.target.closest('.slot');
    const tdEl = !directSlot ? e.target.closest('.tt-grid td') : null;
    const slotEl = directSlot || (tdEl ? tdEl.querySelector('.slot[data-day][data-period]') : null);
    if (!slotEl || e.target.closest('.slot-resize-handle, .slot-change-btn')) return;
    const day = slotEl.dataset.day;
    const period = slotEl.dataset.period;
    if (!day || !period) return;
    const pool = (typeof activeEntries === 'function' ? activeEntries() : state.entries) || [];
    const entry = slotEl.dataset.entryId
      ? (resolveSlotEntry(slotEl.dataset.entryId, day, period) || pool.find(x => String(x.id || x._id) === String(slotEl.dataset.entryId)))
      : null;
    showContextMenu(e, entry, { day, period });
  });

  bindContextMenuElement(contextMenu());

  // Nav items in sidebar (with ?tab= URL sync)
  const approvalsSbItem = document.querySelector('.sb-item[data-view="approvals"]');
  if (approvalsSbItem) {
    approvalsSbItem.style.display = canAccessApprovals() ? '' : 'none';
  }

  document.querySelectorAll('.sb-item[data-view]').forEach(node => node.addEventListener('click', () => {
    switchTab(node.dataset.view);
  }));

  // Mode toggle (Development vs Production with In-Tab State)
  document.getElementById('envToggleWrapper')?.addEventListener('click', (e) => {
    const wrapper = e.currentTarget;
    if (wrapper && wrapper.classList.contains('disabled') && wrapper.title) {
      notify(wrapper.title, 'info');
    }
  });
  document.querySelectorAll('.mode-toggle .mode').forEach((node) => node.addEventListener('click', async () => {
    const targetMode = node.dataset.mode || (node.classList.contains('mode-dev') ? 'development' : 'production');
    await switchEnv(targetMode);
  }));

  // Modal actions (Slot modal)
  document.querySelectorAll('.close-modal').forEach(node => node.addEventListener('click', (e) => closeModal(e)));
  $('#save-slot')?.addEventListener('click', saveEntry);
  $('#delete-slot')?.addEventListener('click', () => {
    if (state.selectedId) deleteEntry(state.selectedId);
  });
  $('#copy-slot')?.addEventListener('click', () => {
    const entry = resolveSlotEntry(state.selectedId) || state.entries.find(x => String(x.id || x._id) === String(state.selectedId));
    if (entry) {
      state.clipboard = { ...entry, id: null };
      if (window.TimetableScratchpad && typeof window.TimetableScratchpad.recordSlotCopy === 'function') {
        window.TimetableScratchpad.recordSlotCopy(entry, state.filterSection || entry.section);
      }
      closeModal();
      notify(`Slot "${entry.subject}" copied to clipboard.`, 'success');
    }
  });
  $('#stash-slot')?.addEventListener('click', (event) => {
    const entry = resolveSlotEntry(state.selectedId) || state.entries.find(x => String(x.id || x._id) === String(state.selectedId));
    if (entry) {
      const stashBtn = $('#stash-slot');
      closeModal();
      if (window.TimetableScratchpad) {
        window.TimetableScratchpad.saveSlotToStash(entry, state.filterSection || entry.section, {
          sourceEl: stashBtn,
          sourceEvent: event,
          id: entry.id || entry._id
        });
      }
    }
  });
  $('#slot-modal')?.addEventListener('click', e => {
    if (e.target.id === 'slot-modal') closeModal();
  });

  // Modal actions (Preset modal)
  document.querySelectorAll('.close-preset-modal').forEach(node => node.addEventListener('click', closePresetModal));
  $('#save-preset')?.addEventListener('click', savePreset);
  $('#preset-modal')?.addEventListener('click', e => {
    if (e.target.id === 'preset-modal') closePresetModal();
  });
  $('#preset-modal')?.addEventListener('modal:before-close', e => {
    e.preventDefault();
    closePresetModal();
  });
  $('#tt-subject-modal')?.addEventListener('modal:before-close', e => {
    e.preventDefault();
    closeTtSubjectModal();
  });
  $('#slot-modal')?.addEventListener('modal:before-close', e => {
    e.preventDefault();
    closeModal();
  });

  // Modal actions (Confirm pop modal)
  $('#accept-confirm-btn')?.addEventListener('click', () => closeConfirmModal(true));
  $('#cancel-confirm-btn')?.addEventListener('click', () => closeConfirmModal(false));
  $('#close-confirm-modal')?.addEventListener('click', () => closeConfirmModal(false));
  $('#confirm-modal')?.addEventListener('click', e => {
    if (e.target.id === 'confirm-modal') closeConfirmModal(false);
  });
  $('#confirm-modal')?.addEventListener('modal:before-close', e => {
    if (_confirmResolver) {
      e.preventDefault();
      closeConfirmModal(false);
    }
  });

  // Modal actions (Comment pop modal)
  $('#save-comment-btn')?.addEventListener('click', () => {
    const val = $('#slot-comment-input')?.value.trim() ?? '';
    closeCommentModal(val);
  });
  $('#cancel-comment-btn')?.addEventListener('click', () => closeCommentModal(null));
  $('#close-comment-modal')?.addEventListener('click', () => closeCommentModal(null));
  $('#comment-modal')?.addEventListener('click', e => {
    if (e.target.id === 'comment-modal') closeCommentModal(null);
  });
  $('#comment-modal')?.addEventListener('modal:before-close', e => {
    e.preventDefault();
    closeCommentModal(null);
  });
  $('#slot-comment-input')?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
      e.preventDefault();
      const val = $('#slot-comment-input')?.value.trim() ?? '';
      closeCommentModal(val);
    }
  });

  // Live filter for custom class & faculty dropdown search input & tab launcher
  document.addEventListener('input', e => {
    if (e.target && e.target.id === 'tt-class-search-input') {
      filterClassDropdown(e.target.value, e.target);
    }
    if (e.target && e.target.id === 'tt-faculty-search-input') {
      filterFacultyDropdown(e.target.value, e.target);
    }
    if (e.target && e.target.id === 'tt-room-search-input') {
      filterRoomDropdown(e.target.value, e.target);
    }
    if (e.target && e.target.id === 'tt-launcher-search') {
      const q = (e.target.value || '').toLowerCase().trim();
      const listEl = document.getElementById('tt-launcher-section-list');
      if (listEl) {
        listEl.querySelectorAll('.tt-launcher-item').forEach(item => {
          const sec = (item.dataset.section || '').toLowerCase();
          item.style.display = (!q || sec.includes(q)) ? 'flex' : 'none';
        });
      }
    }
  });

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      const hubSearch = document.getElementById('tt-hub-search-input') || document.getElementById('tt-prod-search-input');
      if (hubSearch && state.view === 'grid' && (!window.workspace || window.workspace.activeTabId === 'main-matrix')) {
        e.preventDefault();
        hubSearch.focus();
        hubSearch.select?.();
        return;
      }
      if (window.workspace && typeof window.workspace.activateTab === 'function') {
        e.preventDefault();
        switchTab('grid', { sync: true, activateMainMatrix: true });
        setTimeout(() => {
          const el = document.getElementById('tt-hub-search-input') || document.getElementById('tt-prod-search-input');
          el?.focus();
          el?.select?.();
        }, 30);
        return;
      }
    }
    if (e.key === 'Escape') {
      hideContextMenu();
      closeCascadeDropdowns();
      closeFacultyDropdown();
      closeRoomDropdown();
      if ($('#confirm-modal')?.classList.contains('open')) {
        closeConfirmModal(false);
        return;
      }
      if ($('#comment-modal')?.classList.contains('open')) {
        closeCommentModal(null);
        return;
      }
      closeModal();
      closePresetModal();
      const gen = document.getElementById('generator-review');
      if (gen) gen.remove();
      const autoGen = document.getElementById('autogen-modal');
      if (autoGen) autoGen.remove();
      const subModal = document.getElementById('substitute-finder-modal');
      if (subModal) subModal.remove();
      const saveModal = document.getElementById('save-publish-modal');
      if (saveModal) saveModal.remove();
    }
    // Enter in search input selects the first visible class option
    if (e.target && e.target.id === 'tt-class-search-input' && e.key === 'Enter') {
      e.preventDefault();
      const dd = e.target.closest('#tt-class-dropdown') || document;
      const firstVis = Array.from(dd.querySelectorAll('#tt-class-options-list .tt-dropdown-item')).find(el => el.style.display !== 'none');
      if (firstVis && firstVis.dataset.value) {
        selectClassSection(firstVis.dataset.value, firstVis);
      }
      return;
    }
    // Enter in faculty search input selects the first visible faculty option
    if (e.target && e.target.id === 'tt-faculty-search-input' && e.key === 'Enter') {
      e.preventDefault();
      const dd = e.target.closest('#tt-faculty-dropdown') || document;
      const firstVis = Array.from(dd.querySelectorAll('#tt-faculty-options-list .tt-dropdown-item')).find(el => el.style.display !== 'none');
      if (firstVis && firstVis.dataset.value) {
        selectFaculty(firstVis.dataset.value);
      }
      return;
    }
    // Enter in room search input selects the first visible room option
    if (e.target && e.target.id === 'tt-room-search-input' && e.key === 'Enter') {
      e.preventDefault();
      const dd = e.target.closest('#tt-room-dropdown') || document;
      const firstVis = Array.from(dd.querySelectorAll('#tt-room-options-list .tt-dropdown-item')).find(el => el.style.display !== 'none');
      if (firstVis && firstVis.dataset.value) {
        selectRoom(firstVis.dataset.value);
      }
      return;
    }
    // Enter, Space or ArrowDown on trigger opens class dropdown
    if (e.target && (e.target.id === 'tt-class-dropdown-trigger' || e.target.closest('#tt-class-dropdown-trigger')) && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown')) {
      e.preventDefault();
      openClassDropdown(e.target);
      return;
    }
    // Enter, Space or ArrowDown on trigger opens faculty dropdown
    if (e.target && (e.target.id === 'tt-faculty-dropdown-trigger' || e.target.closest('#tt-faculty-dropdown-trigger')) && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown')) {
      e.preventDefault();
      openFacultyDropdown(e.target);
      return;
    }
    // Enter, Space or ArrowDown on trigger opens room dropdown
    if (e.target && (e.target.id === 'tt-room-dropdown-trigger' || e.target.closest('#tt-room-dropdown-trigger')) && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown')) {
      e.preventDefault();
      openRoomDropdown(e.target);
      return;
    }
    // Ctrl+S or Cmd+S shortcut
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      if (isReadOnlyMode()) {
        return notify('Timetable is currently read-only.', 'warn');
      }
      publishDraft();
      return;
    }
    // Undo shortcut: Ctrl+Z or Cmd+Z
    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
      if (!e.target.matches('input, select, textarea')) {
        e.preventDefault();
        if (isReadOnlyMode()) {
          return notify('Timetable is read-only in this mode.', 'warn');
        }
        performUndo(e);
      }
    }
    // Redo shortcut: Ctrl+Y or Cmd+Y or Ctrl+Shift+Z
    if (((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'z' || e.key === 'Z'))) {
      if (!e.target.matches('input, select, textarea')) {
        e.preventDefault();
        if (isReadOnlyMode()) {
          return notify('Timetable is read-only in this mode.', 'warn');
        }
        performRedo(e);
      }
    }
    // Ctrl+C or Cmd+C shortcut: copy selected slot
    if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C') && !e.shiftKey) {
      if (!e.target.matches('input, select, textarea, [contenteditable="true"]')) {
        const selId = state.selectedId;
        const entry = selId ? (resolveSlotEntry(selId) || (state.entries || []).find(x => String(x.id || x._id) === String(selId))) : null;
        if (entry) {
          e.preventDefault();
          state.clipboard = { ...entry, id: null };
          if (window.TimetableScratchpad && typeof window.TimetableScratchpad.recordSlotCopy === 'function') {
            window.TimetableScratchpad.recordSlotCopy(entry, state.filterSection || entry.section);
          }
          notify(`Slot "${entry.subject}" copied to clipboard.`, 'success');
        }
      }
    }
    // Ctrl+V or Cmd+V shortcut: paste clipboard into focused/selected cell
    if ((e.ctrlKey || e.metaKey) && (e.key === 'v' || e.key === 'V') && !e.shiftKey) {
      if (!e.target.matches('input, select, textarea, [contenteditable="true"]')) {
        if (state.clipboard) {
          const focusedCell = window.TimetableScratchpad?.getFocusedCell ? window.TimetableScratchpad.getFocusedCell() : null;
          const targetDay = focusedCell?.day || (state.selectedId && resolveSlotEntry(state.selectedId)?.day);
          const targetPeriod = focusedCell?.period || (state.selectedId && resolveSlotEntry(state.selectedId)?.period);
          if (targetDay && targetPeriod && !isReadOnlyMode()) {
            e.preventDefault();
            if (window.TimetableScratchpad && typeof window.TimetableScratchpad.executeCellPaste === 'function') {
              window.TimetableScratchpad.executeCellPaste(state.clipboard, targetDay, targetPeriod, state.filterSection);
            }
          }
        }
      }
    }
  });
}

// Global exports for Timetable & Workspace Integrations
window.state = state;
window.isReadOnlyMode = isReadOnlyMode;
window.recordHistory = recordHistory;
window.markCurrentTabDirty = markCurrentTabDirty;
window.persistState = persistState;
window.activeEntries = activeEntries;
// Clean Matrix editor mode (no global conflictsFor exposed)
window.confirmModal = confirmModal;
window.render = render;
window.selectSlot = selectSlot;
window.handleSlotClick = handleSlotClick;
window.handleSlotDblClick = handleSlotDblClick;
window.renderTeachingPeriodsCoverage = renderTeachingPeriodsCoverage;
window.openSubjectOnlySwapModal = openSubjectOnlySwapModal;
window.openTeacherOnlySwapModal = openTeacherOnlySwapModal;

// ── Bootstrap ──
document.addEventListener('DOMContentLoaded', () => {
  if (window.MusterNotifications && typeof window.MusterNotifications.watchBell === 'function') {
    window.MusterNotifications.watchBell({ badgeId: 'nbadge' });
  }
  initApp();
});

window.toggleBlendFields = function(isChecked) {
  const bf = document.getElementById('tt-subj-blend-fields');
  if (bf) bf.style.display = isChecked ? 'grid' : 'none';
};


function canRunAutoGenUi(u) {
  const user = u || state.user || (typeof getUser === 'function' ? getUser() : null);
  if (state.workspaceCapabilities && typeof state.workspaceCapabilities.canRunAutogen === 'boolean') {
    return state.workspaceCapabilities.canRunAutogen;
  }
  return Boolean(typeof isUserTTC === 'function' && isUserTTC(user));
}

// ── Workspace pages and drafts ──

/** Opens the Workspaces Hub tab inside Timetable Matrix; workspaceId opens that workspace, { publish: true } opens its publish dialog. */
async function openWorkspacePage(workspaceId, opts = {}) {
  if (state.env !== 'development' && canAccessDev()) {
    await switchEnv('development');
  }
  window.TTHubOpen = workspaceId ? { workspaceId: String(workspaceId), publish: Boolean(opts.publish) } : { list: true };
  switchTab('grid', { sync: true, activateMainMatrix: true });
}
window.openWorkspacePage = openWorkspacePage;

/** Opens a workspace's draft of a class as a matrix tab. */
window.openWorkspaceDraft = async function openWorkspaceDraft({ workspaceId, workspaceName, className }) {
  if (state.dirty) await persistState().catch(() => {});
  if (state.env !== 'development') await switchEnv('development');
  switchTab('grid', { sync: true });
  openOrActivateClassTab(className, { workspaceId: String(workspaceId), workspaceName: workspaceName || '' });
};

/** Opens a class's main Development draft as a matrix tab. */
window.openMainDraft = async function openMainDraft(className) {
  if (state.dirty) await persistState().catch(() => {});
  if (state.env !== 'development') await switchEnv('development');
  switchTab('grid', { sync: true });
  openOrActivateClassTab(className);
};

/** Drops what open class tabs and the analytic views have loaded, so they read the drafts again. */
window.invalidateTimetableCaches = function invalidateTimetableCaches() {
  state._hubNeedsRefresh = true;
  invalidateSlotSourceCache('development');
  Object.values(state.tabData || {}).forEach(td => { if (td && !td.dirty) td.devLoaded = false; });
  if (window.workspace && window.workspace.tabs) window.workspace.tabs.forEach(t => { t.renderedEnv = null; });
};

/** A read-only matrix of any grid, drawn like the Timetable Matrix (used by AutoGen to view an option). */
window.renderReadOnlyMatrix = function renderReadOnlyMatrix(className, gridSlots) {
  const keep = { filterSection: state.filterSection, substitutions: state.substitutions, activeLeaves: state.activeLeaves, activeExams: state.activeExams, activeOverlay: state.activeOverlay, selectedId: state.selectedId, env: state.env };
  try {
    Object.assign(state, { filterSection: className, substitutions: [], activeLeaves: [], activeExams: [], activeOverlay: null, selectedId: null, env: 'development' });
    applyTimingSet(TIMING_SETS, className);
    const teachers = _masterData.teachers || [];
    const rooms = _masterData.rooms || [];
    const entries = flattenSlots((gridSlots || []).map(s => ({
      ...s,
      teacher: s.teacher || s.teacherName || (teachers.find(t => String(t._id) === String(s.teacherId || '')) || {}).fullName || '',
      room: s.room || s.hallName || (rooms.find(r => String(r._id) === String(s.roomId || s.hallId || '')) || {}).hallNo || ''
    })));
    return grid(entries, false);
  } finally {
    Object.assign(state, keep);
    applyTimingSet(TIMING_SETS, state.filterSection);
  }
};

// ── Database User State Synchronization ──
let _userStateSyncTimer = null;
function syncUserStateToDb(partialState = {}, btn = null) {
  clearTimeout(_userStateSyncTimer);
  _userStateSyncTimer = setTimeout(async () => {
    const syncTask = async () => {
      const token = typeof getToken === 'function' ? getToken() : null;
      const safeWsId = state.activeWorkspaceId || null;
      const payload = {
        env: state.env || 'production',
        activeWorkspaceId: safeWsId,
        prefs: { freezePanes: state.freezePanes !== false },
        ...partialState
      };
      if (window.workspace && typeof window.workspace.serializeTabs === 'function') {
        payload.openTabs = window.workspace.serializeTabs();
      }
      const res = await fetch('/api/timetable/user-state', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': 'Bearer ' + token } : {})
        },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error('Failed to sync view settings');
      return res;
    };
    try {
      if (typeof withBtn === 'function') {
        await withBtn(btn || null, { busy: 'Saving…', done: 'Saved' }, syncTask);
      } else {
        await syncTask();
      }
    } catch (err) {
      console.warn('[syncUserStateToDb] Warning:', err);
      if (typeof dbToast === 'function') dbToast('Something went wrong while saving your view settings. Please try again in a moment.', 'error');
    }
  }, 1000);
}
window.syncUserStateToDb = syncUserStateToDb;

window.addEventListener('pagehide', () => {
  try {
    const token = typeof getToken === 'function' ? getToken() : null;
    const safeWsId = state.activeWorkspaceId || null;
    const payload = {
      env: state.env || 'production',
      activeWorkspaceId: safeWsId,
      prefs: { freezePanes: state.freezePanes !== false }
    };
    if (window.workspace && typeof window.workspace.serializeTabs === 'function') {
      payload.openTabs = window.workspace.serializeTabs();
    }
    fetch('/api/timetable/user-state', {
      method: 'PUT',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': 'Bearer ' + token } : {})
      },
      body: JSON.stringify(payload)
    });
  } catch (_) {}
});
