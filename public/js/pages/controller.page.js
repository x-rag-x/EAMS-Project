// ── CONTROLLER SHELL STATE & SERVER IST DATE ──
var _serverDateIST = null;

var LEGACY_PAGE_MAP = {
  'board':         { page: 'dashboard', tab: 'board' },
  'dash':          { page: 'dashboard', tab: 'overview' },
  'inbox':         { page: 'inbox', tab: null },
  'attendance':    { page: 'attendance', tab: 'daily' },
  'leaves':        { page: 'students', tab: 'leaves' },
  'faculty-leave': { page: 'staff', tab: 'leaves' },
  'participation': { page: 'students', tab: 'participation' },
  'teachers':      { page: 'staff', tab: 'directory' },
  'students':      { page: 'students', tab: 'directory' },
  'records':       { page: 'attendance', tab: 'records' },
  'defaulters':    { page: 'attendance', tab: 'defaulters' },
  'reports':       { page: 'attendance', tab: 'reports' },
  'broadcast':     { page: 'broadcast', tab: 'compose' },
  'audit':         { page: 'policy-audit', tab: 'audit' },
  'tt-verify':     { page: 'timetable', tab: 'verify' },
  'timetable':     { page: 'timetable', tab: 'view' },
  'workload':      { page: 'staff', tab: 'workload' },
  'calendar':      { page: 'timetable', tab: 'calendar' },
  'settings':      { page: 'policy-audit', tab: 'policy' },
  'profile':       { page: 'profile', tab: null }
};

var _activePage = 'dashboard';
var _activeTabs = {
  dashboard: 'board',
  timetable: 'view',
  attendance: 'daily',
  students: 'directory',
  staff: 'directory',
  broadcast: 'compose',
  'policy-audit': 'policy'
};

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDDMMYYYY(val) {
  if (!val) return '—';
  if (typeof val === 'string') {
    var m = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[3] + '-' + m[2] + '-' + m[1];
    if (/^\d{2}-\d{2}-\d{4}$/.test(val.trim())) return val.trim();
  }
  var d = new Date(val);
  if (isNaN(d.getTime())) return String(val);
  var day = String(d.getDate()).padStart(2, '0');
  var month = String(d.getMonth() + 1).padStart(2, '0');
  var year = d.getFullYear();
  return day + '-' + month + '-' + year;
}

function formatDatesDDMMYYYY(dates) {
  if (!dates) return '—';
  if (Array.isArray(dates)) {
    if (!dates.length) return '—';
    return dates.map(formatDDMMYYYY).join(', ');
  }
  return formatDDMMYYYY(dates);
}

// ── CONTROLLER PORTAL JAVASCRIPT
var currentUser = getUser();
var controllerContext = null;
var selectedDeptFilter = '';
var activeLeaveTab = 'student';
var leaveFilterStatus = 'all';
var cachedLeaves = [];
var cachedDefaulters = [];
var cachedFaculty = [];
var cachedStudents = [];
var cachedMonthlyReport = [];
var cachedSemReport = [];
var cachedTimetables = [];

// Action modal state
var pendingLeaveAction = null; // { type: 'approve'|'reject', ids: [] }

(function init() {
  if (!currentUser) return;

  var loaderMsgEl = document.getElementById('loader-msg');
  function setLoaderMsg(idx, text) {
    if (!loaderMsgEl) return;
    loaderMsgEl.textContent = text;
    for (var s = 0; s < 4; s++) {
      var dot = document.getElementById('lstep-' + s);
      if (dot) dot.className = 'loader-step' + (s < idx ? ' done' : s === idx ? ' active' : '');
    }
  }

  var LOADER_STEPS = [
    { t: 0, msg: 'Connecting to Controller Hub…' },
    { t: 250, msg: 'Evaluating Jurisdiction & Permissions…' },
    { t: 500, msg: 'Hydrating Department Metrics…' },
    { t: 750, msg: 'Ready.' }
  ];

  LOADER_STEPS.forEach(function (s, i) {
    setTimeout(function () { setLoaderMsg(i, s.msg); }, s.t);
  });

  // Set today's date in pickers
  var todayISO = todayIST();
  var attPicker = document.getElementById('att-date-picker');
  if (attPicker) attPicker.value = todayISO;
  var recPicker = document.getElementById('records-date-picker');
  if (recPicker) recPicker.value = todayISO;
  var monthPicker = document.getElementById('rpt-month-picker');
  if (monthPicker) monthPicker.value = todayISO.slice(0, 7);

  // Set topbar date
  var dateBadge = document.getElementById('topbar-date-label');
  if (dateBadge) {
    var d = new Date();
    dateBadge.textContent = d.toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }

  // Bootstrap controller context from backend
  fetchControllerInit().then(function () {
    var loader = document.getElementById('page-loader');
    if (loader) {
      loader.classList.add('loader-fade');
      setTimeout(function () { loader.style.display = 'none'; }, 350);
    }
    var shell = document.getElementById('app-shell');
    if (shell) shell.classList.add('vis');

    // Initial Load: the address picks the page and tab (/hod/attendance/daily; old #attendance/daily links are
    // rewritten by the router). controller.routes.js applies the role-aware default for a bare /hod.
    var initialHash = window.location.hash ? window.location.hash.replace(/^#\/?/, '') : '';
    if (window.ControllerRoutes) {
      window.ControllerRoutes.start();
    } else if (initialHash) {
      var parts = initialHash.split('/');
      nav(parts[0], parts[1]);
    } else {
      if (isCtrlPrincipal()) {
        nav('dashboard', 'overview');
      } else {
        nav('dashboard', 'board');
      }
    }
    initRealtimeStream();
    if (window.MusterNotifications && typeof window.MusterNotifications.watchBell === 'function') {
      window.MusterNotifications.watchBell({ badgeId: 'ctrl-notif-bell-badge' });
    }
  });
})();

// ── REAL-TIME SSE STREAM & LIVE INDICATOR ──
var _controllerEventSource = null;
var _fallbackPollTimer = null;
var _reconnectTimeout = null;

function setLiveIndicator(state, text) {
  var indicator = document.getElementById('topbar-live-status');
  var textEl = document.getElementById('topbar-live-text');
  if (!indicator || !textEl) return;

  indicator.classList.remove('live', 'polling', 'error', 'stale');
  if (state) indicator.classList.add(state);

  if (state === 'polling' || state === 'error') {
    if (window.CtrlSSEGuard) window.CtrlSSEGuard.markStale();
  } else if (state === 'live') {
    if (window.CtrlSSEGuard) window.CtrlSSEGuard.markFresh();
  }

  if (text) {
    textEl.textContent = text;
  } else if (state === 'live') {
    textEl.textContent = 'Live';
  } else if (state === 'polling') {
    textEl.textContent = 'Live';
  } else if (state === 'error') {
    textEl.textContent = 'Offline';
  } else {
    textEl.textContent = 'Live';
  }
}

function isLiveBoardActive() {
  var boardPage = document.getElementById('pg-board');
  return Boolean(boardPage && boardPage.classList.contains('act'));
}

function startFallbackPolling() {
  if (_fallbackPollTimer) return;
  _fallbackPollTimer = setInterval(function () {
    if (isLiveBoardActive()) {
      reloadLiveBoardData();
    }
  }, 20000);
}

function stopFallbackPolling() {
  if (_fallbackPollTimer) {
    clearInterval(_fallbackPollTimer);
    _fallbackPollTimer = null;
  }
}

function initRealtimeStream() {
  var token = getToken();
  if (!token) return;

  setLiveIndicator('live', 'Live');

  if (typeof window.EventSource === 'undefined') {
    startFallbackPolling();
    return;
  }

  fetch('/api/controller/stream-ticket', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json'
    }
  })
    .then(function (res) {
      if (!res.ok) throw new Error('Ticket status ' + res.status);
      return res.json();
    })
    .then(function (ticketData) {
      if (!ticketData.ok || !ticketData.ticket) throw new Error(ticketData.error || 'No ticket');

      if (_controllerEventSource) {
        try { _controllerEventSource.close(); } catch (_) {}
        _controllerEventSource = null;
      }

      var sseUrl = '/api/controller/stream?ticket=' + encodeURIComponent(ticketData.ticket);
      var es = new EventSource(sseUrl);
      _controllerEventSource = es;

      es.onopen = function () {
        setLiveIndicator('live', 'Live');
        stopFallbackPolling();
      };

      es.onerror = function () {
        setLiveIndicator('reconnecting', 'Reconnecting');
        try { es.close(); } catch (_) {}
        _controllerEventSource = null;
        startFallbackPolling();

        if (_reconnectTimeout) clearTimeout(_reconnectTimeout);
        _reconnectTimeout = setTimeout(function () {
          initRealtimeStream();
        }, 30000);
      };

      es.addEventListener('session.update', function () {
        if (isLiveBoardActive()) reloadLiveBoardData();
      });

      es.addEventListener('session.nudge', function () {
        if (isLiveBoardActive()) reloadLiveBoardData();
      });

      es.addEventListener('alert.new', function () {
        loadLiveAlerts();
      });

      es.addEventListener('alert.resolved', function () {
        loadLiveAlerts();
      });

      es.addEventListener('calendar:holiday', function () {
        if (isLiveBoardActive()) reloadLiveBoardData();
      });

      es.addEventListener('attendance:lock-extended', function () {
        if (isLiveBoardActive()) reloadLiveBoardData();
      });
    })
    .catch(function (err) {
      console.warn('[Controller SSE Init]:', err.message);
      if (typeof dbToast === 'function') dbToast('Connecting to live updates didn’t work', 'error', err);
      setLiveIndicator('live', 'Live');
      startFallbackPolling();
    });
}

window.addEventListener('beforeunload', function () {
  if (_controllerEventSource) {
    try { _controllerEventSource.close(); } catch (_) {}
  }
  stopFallbackPolling();
});

window.setLiveIndicator = setLiveIndicator;
window.initRealtimeStream = initRealtimeStream;

function fetchControllerInit() {
  var token = getToken();
  return fetch('/api/controller/init?_t=' + Date.now(), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
    .then(function (r) {
      if (!r.ok) {
        if (r.status === 403) {
          dbToast('Access denied: HOD or Principal credentials required.');
          var fallbackUrl = (window.Guard && typeof window.Guard.resolveSafeRedirectUrl === 'function')
            ? window.Guard.resolveSafeRedirectUrl('/home')
            : '/teacher';
          window.location.replace(fallbackUrl);
          return null;
        }
      }
      return r.json();
    })
    .then(function (data) {
      if (!data || data.error) return;

      controllerContext = data.context || {};
      _serverDateIST = data.serverDateIST || null;
      if (window.CtrlAccess) {
        window.CtrlAccess.initFromPayload(data);
      }
      if (_serverDateIST) {
        var istBadge = document.getElementById('topbar-date-label');
        if (istBadge) {
          var istParts = _serverDateIST.split('-');
          if (istParts.length === 3) {
            var istDate = new Date(Date.UTC(Number(istParts[0]), Number(istParts[1]) - 1, Number(istParts[2]), 12, 0, 0));
            istBadge.textContent = istDate.toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
          }
        }
      }
      hydrateControllerHeader(controllerContext);

      // Populate Department dropdown if Principal
      if (isCtrlPrincipal()) {
        var wrap = document.getElementById('dept-filter-wrap');
        var select = document.getElementById('global-dept-select');
        if (wrap && select) {
          wrap.style.display = 'flex';
          var depts = data.departments || [];
          select.innerHTML = '<option value="">All Departments (College-wide)</option>' +
            depts.map(function (d) {
              return '<option value="' + escapeHtml(String(d._id || '')) + '">' + escapeHtml(String(d.name || '')) + ' (' + escapeHtml(String(d.code || d.threeLetterCode || '')) + ')</option>';
            }).join('');
        }

        // Show principal-specific dashboard widgets
        var compCard = document.getElementById('principal-comparison-card');
        if (compCard) compCard.style.display = 'block';
        var hodCard = document.getElementById('principal-hod-card');
        if (hodCard) hodCard.style.display = 'block';
      }

      // Update badge counts
      if (data.badges) {
        var leaveBadge = document.getElementById('sb-leave-badge');
        if (leaveBadge) {
          var count = data.badges.totalPendingLeaves || 0;
          leaveBadge.textContent = count;
          leaveBadge.style.display = count > 0 ? 'inline-block' : 'none';
        }
      }
      updateCtrlTtVerificationBadge();
    })
    .catch(function (err) {
      console.error('[Controller Init Error]:', err);
      if (typeof dbToast === 'function') dbToast('Couldn’t load your dashboard context', 'error', err);
    });
}

function isCtrlPrincipal() {
  return window.CtrlAccess ? window.CtrlAccess.isPrincipal : Boolean(controllerContext && controllerContext.role === 'principal');
}

function canCtrl(key) {
  return window.CtrlAccess ? window.CtrlAccess.can(key) : false;
}

function hydrateControllerHeader(ctx) {
  var scopeText = document.getElementById('scope-text');
  var scopeIcon = document.getElementById('scope-icon');
  if (scopeText && scopeIcon) {
    if (isCtrlPrincipal()) {
      scopeIcon.innerHTML = '<re-icon icon="chalkboard"></re-icon>';
      scopeText.textContent = 'Institutional Scope (All Departments)';
    } else {
      scopeIcon.innerHTML = '<re-icon icon="building2"></re-icon>';
      scopeText.textContent = 'HOD Jurisdiction: ' + (ctx.deptName || ctx.deptCode || 'Department');
    }
  }

  var titleEl = document.getElementById('sidebar-role-title');
  var subEl = document.getElementById('sidebar-role-subtitle');
  if (titleEl && subEl) {
    if (isCtrlPrincipal()) {
      titleEl.textContent = 'Principal Hub';
      subEl.textContent = 'COLLEGE EXECUTIVE';
    } else {
      titleEl.textContent = 'HOD Portal';
      subEl.textContent = (ctx.deptCode || 'DEPT') + ' JURISDICTION';
    }
  }

  window.controllerCtx = ctx;
  var authorTag = document.getElementById('broadcast-author-tag');
  if (authorTag) {
    authorTag.textContent = isCtrlPrincipal() ? 'Principal Directive' : ('HOD · ' + (ctx.deptCode || 'Department'));
  }
  if (typeof syncControllerBroadcastTypeUI === 'function') {
    syncControllerBroadcastTypeUI();
  }
}

function onGlobalDeptChange(val) {
  selectedDeptFilter = val;
  var actPage = document.querySelector('.ctrl-page.act');
  if (actPage) {
    var pageId = actPage.id.replace('pg-', '');
    loadSectionData(pageId);
  }
}

// ── NAVIGATION ROUTING ──
// ── NAVIGATION ROUTING & TAB MANAGER ──
function nav(pageId, tabId) {
  // Support legacy pageId calls:
  if (LEGACY_PAGE_MAP[pageId]) {
    var mapped = LEGACY_PAGE_MAP[pageId];
    if (!tabId && mapped.tab) tabId = mapped.tab;
    pageId = mapped.page;
  }

  if (window.CtrlHttp && typeof window.CtrlHttp.resetNavigationAbort === 'function') {
    window.CtrlHttp.resetNavigationAbort();
  }
  if (pageId !== 'notifications' && window.MusterNotifications && typeof window.MusterNotifications.unmount === 'function') {
    window.MusterNotifications.unmount();
  }

  _activePage = pageId;

  // Deactivate all top-level pages
  var allPages = document.querySelectorAll('.ctrl-page');
  allPages.forEach(function (p) { p.classList.remove('act'); });

  // Activate target top-level page
  var targetPage = document.getElementById('pg-' + pageId);
  if (targetPage) targetPage.classList.add('act');

  // Update sidebar active buttons
  var allNavs = document.querySelectorAll('.sb-item');
  allNavs.forEach(function (n) {
    if (n.getAttribute('data-page') === pageId) {
      n.classList.add('act');
      n.setAttribute('aria-current', 'page');
    } else {
      n.classList.remove('act');
      n.removeAttribute('aria-current');
    }
  });

  // Close mobile sidebar
  if (window.MusterSidebar) window.MusterSidebar.closeDrawer();

  // Activate tab if page has tabs
  var activeTab = tabId || _activeTabs[pageId] || null;
  if (activeTab) {
    _activeTabs[pageId] = activeTab;
    activatePageTab(pageId, activeTab);
  }

  // URL plan 7c: the address follows the page and tab (/hod/attendance/daily); a new page is a new history entry
  if (window.MusterRouter) window.MusterRouter.go({ legacyTab: pageId, legacySub: activeTab });

  loadSectionData(pageId, activeTab);
}

var CTRL_TAB_MAP = {
  dashboard: {
    board:    { btn: 'tab-btn-dash-board',    panel: 'pg-board' },
    overview: { btn: 'tab-btn-dash-overview', panel: 'pg-dash' },
    alerts:   { btn: 'tab-btn-dash-alerts',   panel: 'tab-dash-alerts' }
  },
  timetable: {
    view:     { btn: 'tab-btn-tt-view',       panel: 'tab-tt-view' },
    verify:   { btn: 'tab-btn-tt-verify',     panel: 'pg-tt-verify' },
    calendar: { btn: 'tab-btn-tt-calendar',   panel: 'pg-calendar' }
  },
  attendance: {
    overview:   { btn: 'tab-btn-att-overview',   panel: 'tab-att-overview' },
    daily:      { btn: 'tab-btn-att-daily',      panel: 'tab-att-daily' },
    defaulters: { btn: 'tab-btn-att-defaulters', panel: 'pg-defaulters' },
    records:    { btn: 'tab-btn-att-records',    panel: 'pg-records' },
    reports:    { btn: 'tab-btn-att-reports',    panel: 'pg-reports' }
  },
  students: {
    directory:     { btn: 'tab-btn-stu-directory',     panel: 'tab-stu-directory' },
    participation: { btn: 'tab-btn-stu-participation', panel: 'pg-participation' },
    leaves:        { btn: 'tab-btn-stu-leaves',        panel: 'pg-leaves' }
  },
  staff: {
    directory:  { btn: 'tab-btn-staff-directory',  panel: 'pg-teachers' },
    workload:   { btn: 'tab-btn-staff-workload',   panel: 'pg-workload' },
    leaves:     { btn: 'tab-btn-staff-leaves',     panel: 'pg-faculty-leave' },
    compliance: { btn: 'tab-btn-staff-compliance', panel: 'tab-staff-compliance' }
  },
  broadcast: {
    compose: { btn: 'tab-btn-bc-compose', panel: 'tab-bc-compose' },
    history: { btn: 'tab-btn-bc-history', panel: 'tab-bc-history' }
  },
  'policy-audit': {
    policy: { btn: 'tab-btn-pa-policy', panel: 'pg-settings' },
    audit:  { btn: 'tab-btn-pa-audit',  panel: 'pg-audit' }
  }
};

function activatePageTab(pageId, tabId) {
  var parent = document.getElementById('pg-' + pageId);
  if (!parent) return;

  var pageMap = CTRL_TAB_MAP[pageId];
  if (pageMap) {
    var targetKey = pageMap[tabId] ? tabId : Object.keys(pageMap)[0];
    Object.keys(pageMap).forEach(function (key) {
      var entry = pageMap[key];
      var isTarget = (key === targetKey);
      var btnEl = document.getElementById(entry.btn);
      var panelEl = document.getElementById(entry.panel);
      if (btnEl) {
        btnEl.classList.toggle('act', isTarget);
        btnEl.setAttribute('aria-selected', isTarget ? 'true' : 'false');
      }
      if (panelEl) {
        panelEl.classList.toggle('act', isTarget);
      }
    });
    return;
  }

  // Fallback for any future unmapped page (scoped to direct top-level tablist only)
  var topTablist = parent.querySelector(':scope > .ctrl-tabs');
  var tabs = topTablist ? topTablist.querySelectorAll('.ctrl-tab') : [];
  tabs.forEach(function (t) {
    var idMatch = t.id && t.id.toLowerCase().includes(tabId.toLowerCase());
    var clickMatch = t.getAttribute('onclick') && t.getAttribute('onclick').includes("'" + tabId + "'");
    var matched = Boolean(idMatch || clickMatch);
    t.classList.toggle('act', matched);
    t.setAttribute('aria-selected', matched ? 'true' : 'false');
  });

  var panels = parent.querySelectorAll(':scope > .ctrl-tab-panel');
  panels.forEach(function (p) {
    var match = (p.id === 'tab-' + pageId + '-' + tabId) ||
                (p.id === 'tab-tt-' + tabId) ||
                (p.id === 'tab-' + tabId) ||
                (p.id === 'pg-' + tabId) ||
                (p.id === 'pg-tt-' + tabId) ||
                (p.id === tabId);
    p.classList.toggle('act', match);
  });
}

function switchDashboardTab(tabId) { nav('dashboard', tabId); }
function switchTimetableTab(tabId) { nav('timetable', tabId); }
function switchAttendanceTab(tabId) { nav('attendance', tabId); }
function switchStudentTab(tabId) { nav('students', tabId); }
function switchStaffTab(tabId) { nav('staff', tabId); }
function switchBroadcastTab(tabId) { nav('broadcast', tabId); }
function switchPolicyAuditTab(tabId) { nav('policy-audit', tabId); }

// Listen for browser forward/backward hashchange
window.addEventListener('hashchange', function () {
  var hash = window.location.hash ? window.location.hash.replace(/^#\/?/, '') : '';
  if (!hash) return;
  var parts = hash.split('/');
  nav(parts[0], parts[1]);
});

function toggleSidebar() {
  if (window.MusterSidebar) window.MusterSidebar.toggle();
}

// Account menu (shared sidebar): Profile is a view on this page. Registered here, not at the end of the
// file, so an error further down cannot leave the menu pointing at another page.
if (window.MusterSidebar) {
  window.MusterSidebar.configure({
    profile: function () { nav('profile'); },
    notifications: function () { nav('notifications'); }
  });
}

function loadSectionData(pageId, tabId) {
  if (LEGACY_PAGE_MAP[pageId]) {
    var mapped = LEGACY_PAGE_MAP[pageId];
    if (!tabId && mapped.tab) tabId = mapped.tab;
    pageId = mapped.page;
  }

  switch (pageId) {
    case 'dashboard':
      if (tabId === 'overview') {
        loadDashboardData();
      } else if (tabId === 'alerts') {
        loadLiveAlerts();
      } else {
        reloadLiveBoardData();
      }
      break;
    case 'inbox':
      loadInboxData();
      break;
    case 'timetable':
      if (tabId === 'verify') {
        updateCtrlTtVerificationBadge();
      } else if (tabId === 'calendar') {
        loadAcademicCalendar();
      } else {
        loadTimetableClasses();
      }
      break;
    case 'attendance':
      if (tabId === 'overview') {
        loadAttendanceOverview();
      } else if (tabId === 'defaulters') {
        loadDefaultersData();
      } else if (tabId === 'records') {
        loadPeriodRecords();
      } else if (tabId === 'reports') {
        switchReportTab(window._activeReportTab || 'daily');
      } else {
        loadDailyAttendance();
      }
      break;
    case 'students':
      if (tabId === 'participation') {
        loadParticipationTracker();
      } else if (tabId === 'leaves') {
        loadLeavesData();
      } else {
        loadStudentsData();
      }
      break;
    case 'staff':
      if (tabId === 'workload') {
        loadWorkloadSection();
      } else if (tabId === 'leaves') {
        loadFacultyLeaveData();
      } else if (tabId === 'compliance') {
        loadStaffCompliance();
      } else {
        loadFacultyData();
      }
      break;
    case 'broadcast':
      loadBroadcastHistory();
      break;
    case 'policy-audit':
      if (tabId === 'audit') {
        loadAuditLogData();
      } else {
        loadDeptSettings();
      }
      break;
    case 'profile':
      if (window.CtrlSkeleton) window.CtrlSkeleton.form('profile-content', 4);
      if (window.MusterProfile) window.MusterProfile.show('profile-content');
      break;
    case 'notifications':
      if (window.MusterNotifications && typeof window.MusterNotifications.mount === 'function') {
        var notifMount = document.getElementById('ctrl-notifications-mount');
        if (notifMount) {
          if (window.CtrlSkeleton) window.CtrlSkeleton.list(notifMount, 5);
          window.MusterNotifications.mount({ el: notifMount, portal: 'controller' });
        }
      }
      break;
  }
}

var _attOverviewScope = 'weekly';
var _attOverviewData = null;
var _attChartTableView = false;

function setAttendanceOverviewScope(scope, btn) {
  _attOverviewScope = scope || 'weekly';
  var toggle = document.getElementById('att-scope-toggle');
  if (toggle) {
    toggle.querySelectorAll('.ctrl-seg-btn').forEach(function (b) { b.classList.remove('act'); });
  }
  if (btn) btn.classList.add('act');
  loadAttendanceOverview();
}

function toggleAttendanceChartView() {
  _attChartTableView = !_attChartTableView;
  var chartWrap = document.getElementById('att-overview-chart-wrap');
  var tableWrap = document.getElementById('att-overview-table-wrap');
  var toggleBtn = document.getElementById('att-chart-view-toggle');

  if (_attChartTableView) {
    if (chartWrap) chartWrap.style.display = 'none';
    if (tableWrap) tableWrap.style.display = 'block';
    if (toggleBtn) toggleBtn.innerHTML = '<re-icon icon="line-chart" size="13"></re-icon> View as Chart';
  } else {
    if (chartWrap) chartWrap.style.display = 'block';
    if (tableWrap) tableWrap.style.display = 'none';
    if (toggleBtn) toggleBtn.innerHTML = '<re-icon icon="table" size="13"></re-icon> View as Table';
  }
}

function loadAttendanceOverview() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.kpiStart(['att-overview-headline']);
  var token = getToken();
  var url = '/api/controller/attendance/overview?range=' + encodeURIComponent(_attOverviewScope) + '&_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (data.error) throw new Error(data.error);
      _attOverviewData = data;

      // Update KPI
      var hl = document.getElementById('att-overview-headline');
      if (hl) hl.textContent = (data.headlinePct != null ? data.headlinePct : 0) + '%';

      var deltaEl = document.getElementById('att-overview-delta');
      if (deltaEl) {
        var d = data.delta || 0;
        var sign = d > 0 ? '+' : '';
        var col = d >= 0 ? '#16a34a' : '#dc2626';
        deltaEl.innerHTML = '<span style="color:' + col + ';font-weight:700;">' + sign + d + '%</span> vs previous ' + escapeHtml(_attOverviewScope);
      }

      var threshEl = document.getElementById('att-overview-threshold');
      if (threshEl) threshEl.textContent = (data.threshold || 75) + '%';

      renderAttendanceSvgChart(data.trend || [], data.threshold || 75);
      renderAttendanceTable(data.trend || [], data.threshold || 75);
      renderClassRankings(data.rankings || []);
    })
    .catch(function (err) {
      console.error('[Attendance Overview Load Error]:', err);
      var hl = document.getElementById('att-overview-headline');
      if (hl) hl.textContent = '—%';
    })
    .finally(function () {
      if (window.CtrlSkeleton) window.CtrlSkeleton.kpiEnd(['att-overview-headline']);
    });
}

function renderAttendanceSvgChart(trend, threshold) {
  var svg = document.getElementById('att-overview-svg');
  if (!svg) return;

  if (!trend || !trend.length) {
    svg.innerHTML = '<text x="400" y="120" text-anchor="middle" fill="var(--tmu)" font-size="13">No attendance trend data available for this range</text>';
    return;
  }

  var W = 800;
  var H = 240;
  var padL = 50;
  var padR = 30;
  var padT = 25;
  var padB = 40;
  var plotW = W - padL - padR;
  var plotH = H - padT - padB;

  var points = [];
  var n = trend.length;
  var stepX = n > 1 ? (plotW / (n - 1)) : (plotW / 2);

  trend.forEach(function (pt, i) {
    var x = padL + (n > 1 ? (i * stepX) : (plotW / 2));
    var yVal = Math.min(100, Math.max(0, pt.pct || 0));
    var y = padT + plotH - (yVal / 100 * plotH);
    points.push({ x: x, y: y, pct: yVal, label: pt.label || pt.date, date: pt.date });
  });

  // Threshold Y
  var threshY = padT + plotH - (threshold / 100 * plotH);

  // SVG elements
  var svgContent = '';

  // Grid lines: 25%, 50%, 75%, 100%
  [25, 50, 75, 100].forEach(function (val) {
    var gy = padT + plotH - (val / 100 * plotH);
    svgContent += '<line x1="' + padL + '" y1="' + gy + '" x2="' + (W - padR) + '" y2="' + gy + '" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="3,3" />' +
      '<text x="' + (padL - 8) + '" y="' + (gy + 4) + '" text-anchor="end" fill="#94a3b8" font-size="10.5" font-family="monospace">' + val + '%</text>';
  });

  // Benchmark line
  svgContent += '<line x1="' + padL + '" y1="' + threshY + '" x2="' + (W - padR) + '" y2="' + threshY + '" stroke="#ef4444" stroke-width="1.5" stroke-dasharray="4,4" />' +
    '<text x="' + (W - padR) + '" y="' + (threshY - 6) + '" text-anchor="end" fill="#dc2626" font-size="10.5" font-weight="700">Benchmark ' + threshold + '%</text>';

  // Area Fill under path
  if (points.length > 1) {
    var pathD = 'M ' + points[0].x + ' ' + points[0].y;
    for (var i = 1; i < points.length; i++) {
      pathD += ' L ' + points[i].x + ' ' + points[i].y;
    }
    var areaD = pathD + ' L ' + points[points.length - 1].x + ' ' + (padT + plotH) + ' L ' + points[0].x + ' ' + (padT + plotH) + ' Z';
    svgContent += '<path d="' + areaD + '" fill="rgba(27,77,62,0.12)" />';
    svgContent += '<path d="' + pathD + '" fill="none" stroke="var(--gD, #1b4d3e)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />';
  }

  // Dots & X-axis Labels
  points.forEach(function (pt) {
    var dotCol = pt.pct >= threshold ? 'var(--gD, #1b4d3e)' : '#dc2626';
    svgContent += '<circle cx="' + pt.x + '" cy="' + pt.y + '" r="4.5" fill="#fff" stroke="' + dotCol + '" stroke-width="2">' +
      '<title>' + escapeHtml(pt.date) + ': ' + pt.pct + '%</title>' +
    '</circle>';

    svgContent += '<text x="' + pt.x + '" y="' + (padT + plotH + 20) + '" text-anchor="middle" fill="var(--tmu, #64748b)" font-size="11" font-family="monospace">' + escapeHtml(pt.label) + '</text>';
    svgContent += '<text x="' + pt.x + '" y="' + (pt.y - 8) + '" text-anchor="middle" fill="' + dotCol + '" font-size="10" font-weight="700">' + pt.pct + '%</text>';
  });

  svg.innerHTML = svgContent;
}

function renderAttendanceTable(trend, threshold) {
  var tbody = document.getElementById('att-overview-tbody');
  if (!tbody) return;

  if (!trend || !trend.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="text-center">No trend records found.</td></tr>';
    return;
  }

  tbody.innerHTML = trend.map(function (row) {
    var pct = row.pct != null ? row.pct : 0;
    var standing = pct >= threshold
      ? '<span class="status-tag approved">' + pct + '% (Benchmark Met)</span>'
      : '<span class="status-tag rejected">' + pct + '% (Below Threshold)</span>';

    return '<tr>' +
      '<td><strong>' + escapeHtml(row.date || row.label) + '</strong></td>' +
      '<td>' + (row.held || 0) + '</td>' +
      '<td>' + (row.attended || 0) + '</td>' +
      '<td><strong>' + pct + '%</strong></td>' +
      '<td>' + standing + '</td>' +
    '</tr>';
  }).join('');
}

function renderClassRankings(rankings) {
  var container = document.getElementById('att-class-ranking-container');
  if (!container) return;

  if (!rankings || !rankings.length) {
    container.innerHTML = '<div style="text-align:center;padding:20px;color:var(--tmu);">No class performance metrics available for this period.</div>';
    return;
  }

  container.innerHTML = rankings.map(function (c, idx) {
    var pct = c.pct != null ? c.pct : 0;
    var barCol = pct >= 75 ? 'var(--gD, #1b4d3e)' : pct >= 65 ? '#d97706' : '#dc2626';

    return '<div style="display:flex;align-items:center;gap:12px;">' +
      '<div style="width:28px;font-size:12px;font-weight:700;color:var(--tmu);text-align:right;">#' + (idx + 1) + '</div>' +
      '<div style="width:160px;font-size:13px;font-weight:600;color:var(--td);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(c.name) + '</div>' +
      '<div style="flex:1;background:var(--bg2,#f1f5f9);height:12px;border-radius:6px;overflow:hidden;position:relative;">' +
        '<div style="width:' + pct + '%;height:100%;background:' + barCol + ';border-radius:6px;transition:width 0.4s ease;"></div>' +
      '</div>' +
      '<div style="width:55px;font-size:12.5px;font-weight:700;color:' + barCol + ';text-align:right;">' + pct + '%</div>' +
    '</div>';
  }).join('');
}


function loadStaffCompliance() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('staff-compliance-tbody', 6, 6);
  var token = getToken();
  var url = '/api/controller/staff/compliance?_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('staff-compliance-tbody');
  var gapList = document.getElementById('staff-coverage-gaps-list');
  var gapCard = document.getElementById('staff-coverage-gaps-card');

  if (tbody) tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(6, 5) : '';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (data.error) throw new Error(data.error);

      // Render Coverage Gaps
      if (gapList && gapCard) {
        var gaps = (data.coverageGaps && data.coverageGaps.missingAdvisorClasses) || [];
        var tot = (data.coverageGaps && data.coverageGaps.totalClasses) || 0;
        var assigned = (data.coverageGaps && data.coverageGaps.assignedAdvisorsCount) || 0;

        if (gaps.length === 0) {
          gapCard.style.borderLeftColor = '#16a34a';
          gapList.innerHTML = '<div style="color:#166534;display:flex;align-items:center;gap:8px;font-weight:600;">' +
            '<re-icon icon="check-circle" size="16" style="color:#16a34a;"></re-icon>' +
            'Complete Coverage: All ' + tot + ' class sections have active assigned Class Advisors.' +
          '</div>';
        } else {
          gapCard.style.borderLeftColor = '#dc2626';
          gapList.innerHTML = '<div style="color:#dc2626;font-weight:700;margin-bottom:6px;display:flex;align-items:center;gap:6px;">' +
            '<re-icon icon="alert-triangle" size="15"></re-icon> ' + gaps.length + ' class section(s) currently lack an assigned Class Advisor:' +
          '</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px;">' +
            gaps.map(function (g) {
              return '<span class="badge" style="background:#fef2f2;color:#dc2626;border:1px solid #fecaca;font-size:11.5px;padding:3px 8px;border-radius:6px;">' +
                escapeHtml(g.className + (g.section ? (' ' + g.section) : '')) + (g.deptName ? (' (' + escapeHtml(g.deptName) + ')') : '') +
              '</span>';
            }).join('') +
          '</div>';
        }
      }

      // Render Punctuality Table
      if (tbody) {
        var list = data.compliance || [];
        if (!list.length) {
          tbody.innerHTML = '<tr><td colspan="6" class="text-center" style="padding:24px;color:var(--tmu);">No class sessions recorded for staff in the last 30 days.</td></tr>';
          return;
        }

        tbody.innerHTML = list.map(function (t) {
          var rate = t.punctualityRate != null ? t.punctualityRate : 100;
          var standing = rate >= 90
            ? '<span class="status-tag approved" style="font-weight:700;">' + rate + '% (Excellent)</span>'
            : rate >= 75
              ? '<span class="status-tag pending" style="font-weight:700;">' + rate + '% (Good)</span>'
              : '<span class="status-tag rejected" style="font-weight:700;">' + rate + '% (Needs Attention)</span>';

          return '<tr>' +
            '<td><strong>' + escapeHtml(t.teacherName) + '</strong></td>' +
            '<td>' + escapeHtml(t.deptCode || '—') + '</td>' +
            '<td>' + (t.totalSessions || 0) + '</td>' +
            '<td>' + (t.onTimeSessions || 0) + ' / ' + ((t.onTimeSessions || 0) + (t.lateSessions || 0)) + '</td>' +
            '<td><strong>' + rate + '%</strong></td>' +
            '<td>' + standing + '</td>' +
          '</tr>';
        }).join('');
      }
    })
    .catch(function (err) {
      console.error('[Staff Compliance Error]:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="text-center" style="color:var(--danger);padding:20px;">Failed to load compliance: ' + escapeHtml(err.message) + '</td></tr>';
    });
}


// ── REAL-TIME LIVE BOARD ─
var _cachedBoardSessions = [];
var _problemsOnly = false;
var _timeMachineActive = false;
var _tmDate = null;
var _tmTime = null;
var _currentSessionActionId = null;
var _subCandidatesCache = [];
var _currentStudentRecord = null;

function reloadLiveBoardData() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.cards('board-tiles-container', 6);
  var token = getToken();
  var url = '/api/controller/board?_t=' + Date.now();
  if (_timeMachineActive && _tmDate) {
    url += '&date=' + encodeURIComponent(_tmDate);
    if (_tmTime) url += '&at=' + encodeURIComponent(_tmTime);
  }
  if (selectedDeptFilter) {
    url += '&deptId=' + encodeURIComponent(selectedDeptFilter);
  }

  var container = document.getElementById('board-tiles-container');
  if (container) {
    container.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.cards(6, false) : '';
  }

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (!data || data.error) throw new Error(data?.error || 'Failed to load board');

      var sum = data.summary || {};
      var runningEl = document.getElementById('kpi-running');
      if (runningEl) runningEl.textContent = sum.running != null ? sum.running : (data.runningNowCount != null ? data.runningNowCount : 0);

      var onTimeEl = document.getElementById('kpi-on-time');
      if (onTimeEl) onTimeEl.textContent = sum.onTime != null ? sum.onTime : (data.onTimeCount != null ? data.onTimeCount : 0);

      var inWinEl = document.getElementById('kpi-in-window');
      if (inWinEl) inWinEl.textContent = sum.inWindow != null ? sum.inWindow : (data.inWindowCount != null ? data.inWindowCount : 0);

      var overEl = document.getElementById('kpi-overdue');
      if (overEl) overEl.textContent = sum.overdue != null ? sum.overdue : (data.overdueCount != null ? data.overdueCount : 0);

      var subEl = document.getElementById('kpi-needs-sub');
      if (subEl) subEl.textContent = sum.needsSub != null ? sum.needsSub : (data.needsSubCount != null ? data.needsSubCount : 0);

      var turnoutEl = document.getElementById('kpi-present-pct');
      if (turnoutEl) turnoutEl.textContent = (sum.presentPct != null ? sum.presentPct : (data.turnoutRate != null ? data.turnoutRate : '—')) + '%';

      _cachedBoardSessions = data.sessions || data.tiles || [];
      filterBoardTiles();

      var matrixView = document.getElementById('board-view-matrix');
      if (matrixView && matrixView.style.display !== 'none') {
        loadDayMatrix();
      }

      loadLiveAlerts();
      setLiveIndicator('live', 'Live');
    })
    .catch(function (err) {
      console.error('[Live Board Load Error]:', err);
      if (container) {
        container.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:40px;color:var(--tmu);">Failed to load live sessions: ' + escapeHtml(err.message) + '</div>';
      }
    });
}

function filterBoardTiles() {
  var yearVal = document.getElementById('board-year-select')?.value || '';
  var secVal = document.getElementById('board-sec-select')?.value || '';
  var searchVal = (document.getElementById('board-search-input')?.value || '').toLowerCase().trim();

  var filtered = _cachedBoardSessions.filter(function (s) {
    if (yearVal && String(s.year) !== yearVal) return false;
    if (secVal && String(s.section).toUpperCase() !== secVal.toUpperCase()) return false;
    if (_problemsOnly) {
      var isProblem = s.isOverdue || s.needsSub || (s.flags && s.flags.includes('unresolved_sub')) || s.overdue || s.status === 'overdue' || s.status === 'unresolved_sub';
      if (!isProblem) return false;
    }
    if (searchVal) {
      var match = (s.className || '').toLowerCase().includes(searchVal) ||
        (s.teacherName || '').toLowerCase().includes(searchVal) ||
        (s.subjectName || '').toLowerCase().includes(searchVal) ||
        (s.subjectCode || '').toLowerCase().includes(searchVal) ||
        (s.room || '').toLowerCase().includes(searchVal);
      if (!match) return false;
    }
    return true;
  });

  renderBoardTiles(filtered);
}

function renderBoardTiles(sessions) {
  var container = document.getElementById('board-tiles-container');
  if (!container) return;

  if (!sessions.length) {
    container.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:48px 20px;color:var(--tmu);font-size:13.5px;">No classroom sessions match the active criteria.</div>';
    return;
  }

  container.innerHTML = sessions.map(function (s) {
    var id = s._id || s.sessionId || s.id;
    var isMarked = s.isMarked || s.status === 'marked' || s.marked;
    var isOverdue = s.isOverdue || s.overdue || s.status === 'overdue';
    var needsSub = s.needsSub || (s.flags && s.flags.includes('unresolved_sub')) || s.status === 'unresolved_sub';
    var inWindow = s.inWindow || s.status === 'in_window';

    var cardBorder = needsSub ? 'border-left: 4px solid #ef4444;' :
      isOverdue ? 'border-left: 4px solid #dc2626;' :
      inWindow ? 'border-left: 4px solid #f59e0b;' :
      isMarked ? 'border-left: 4px solid #10b981;' : 'border-left: 4px solid #6366f1;';

    var statusPill = '';
    if (isMarked) {
      statusPill = '<span class="tile-status marked" style="background:#ecfdf5;color:#059669;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;"><re-icon icon="check-circle" size="12"></re-icon> Marked' + (s.turnoutPct != null ? (' (' + s.turnoutPct + '%)') : '') + '</span>';
    } else if (needsSub) {
      statusPill = '<span class="tile-status" style="background:#fef2f2;color:#dc2626;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;"><re-icon icon="alert-triangle" size="12"></re-icon> Needs Sub</span>';
    } else if (isOverdue) {
      statusPill = '<span class="tile-status" style="background:#fef2f2;color:#dc2626;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;"><re-icon icon="alert-circle" size="12"></re-icon> Overdue &gt;10m</span>';
    } else if (inWindow) {
      statusPill = '<span class="tile-status" style="background:#fffbeb;color:#d97706;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;"><re-icon icon="timer" size="12"></re-icon> In Window &lt;10m</span>';
    } else {
      statusPill = '<span class="tile-status" style="background:#f1f5f9;color:#475569;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;">Scheduled</span>';
    }

    var actionBtns = '';
    if (!isMarked) {
      if (isOverdue) {
        actionBtns += '<button class="btn btn-sm btn-sec" style="font-size:11px;padding:3px 7px;" onclick="nudgeTeacherSession(\'' + id + '\')" title="Send urgent reminder nudge to teacher"><re-icon icon="bell" size="12"></re-icon> Nudge</button> ';
      }
      actionBtns += '<button class="btn btn-sm btn-sec" style="font-size:11px;padding:3px 7px;" onclick="openSubstituteModal(\'' + id + '\', \'' + escapeHtml(s.teacherName || '') + '\', \'Period ' + (s.periodNumber || '—') + ' · ' + escapeHtml(s.className || '') + '\')" title="Assign substitute"><re-icon icon="refresh" size="12"></re-icon> Sub</button> ';
      actionBtns += '<button class="btn btn-sm btn-sec" style="font-size:11px;padding:3px 7px;" onclick="openMoveRoomModal(\'' + id + '\', \'' + escapeHtml(s.room || '') + '\')" title="Move Room"><re-icon icon="pin" size="12"></re-icon> Room</button> ';
      actionBtns += '<button class="btn btn-sm btn-sec" style="font-size:11px;padding:3px 7px;color:#ef4444;" onclick="openCancelSessionModal(\'' + id + '\', \'' + (s.periodNumber || '—') + '\', \'' + escapeHtml(s.className || '') + '\')" title="Cancel Period"><re-icon icon="x" size="12"></re-icon></button> ';
    }
    actionBtns += '<button class="btn btn-sm btn-sec" style="font-size:11px;padding:3px 7px;" onclick="openSessionNoteModal(\'' + id + '\')" title="Attach Note"><re-icon icon="file-text" size="12"></re-icon></button> ';
    actionBtns += '<button class="btn btn-sm btn-pri" style="font-size:11px;padding:3px 7px;" onclick="openClassDrawer(\'' + (s.classId || id) + '\')" title="Open Class Live View"><re-icon icon="maximize" size="12"></re-icon> Live</button>';

    return '<div class="card" style="padding:14px;display:flex;flex-direction:column;gap:10px;' + cardBorder + '">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px;">' +
        '<div style="cursor:pointer;" onclick="openClassDrawer(\'' + (s.classId || id) + '\')" title="Click to view real-time class roster">' +
          '<div style="font-size:14px;font-weight:700;color:var(--td);display:flex;align-items:center;gap:6px;">' +
            escapeHtml(s.className || 'Class') + ' <re-icon icon="external-link" size="11" style="color:var(--tmu);"></re-icon>' +
          '</div>' +
          '<div style="font-size:12px;color:var(--tmu);margin-top:2px;">Period ' + (s.periodNumber || '—') + (s.start ? (' · ' + s.start + '–' + s.end) : '') + '</div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:6px;">' +
          '<span class="badge" style="background:#f1f5f9;color:#334155;font-weight:600;"><re-icon icon="pin" size="10"></re-icon> ' + escapeHtml(s.room || 'TBD') + '</span>' +
          statusPill +
        '</div>' +
      '</div>' +
      '<div style="font-size:13px;color:var(--td);">' +
        '<div><strong>Subject:</strong> ' + escapeHtml(s.subjectName || s.subjectCode || '—') + '</div>' +
        '<div style="color:var(--tmu);margin-top:2px;"><strong>Faculty:</strong> ' + escapeHtml(s.teacherName || 'Faculty') + (s.isSubstitute ? ' <span class="chip chip-blue" style="font-size:10px;">Sub</span>' : '') + '</div>' +
      '</div>' +
      '<div style="display:flex;justify-content:flex-end;gap:4px;flex-wrap:wrap;margin-top:auto;border-top:1px solid #f1f5f9;padding-top:8px;">' +
        actionBtns +
      '</div>' +
    '</div>';
  }).join('');
}

function switchLiveBoardView(view) {
  var btnGrid = document.getElementById('btn-view-grid');
  var btnMatrix = document.getElementById('btn-view-matrix');
  var viewGrid = document.getElementById('board-view-grid');
  var viewMatrix = document.getElementById('board-view-matrix');

  if (view === 'grid') {
    if (btnGrid) btnGrid.classList.add('act');
    if (btnMatrix) btnMatrix.classList.remove('act');
    if (viewGrid) viewGrid.style.display = 'block';
    if (viewMatrix) viewMatrix.style.display = 'none';
  } else {
    if (btnMatrix) btnMatrix.classList.add('act');
    if (btnGrid) btnGrid.classList.remove('act');
    if (viewGrid) viewGrid.style.display = 'none';
    if (viewMatrix) viewMatrix.style.display = 'block';
    loadDayMatrix();
  }
}

function loadDayMatrix() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('matrix-tbody', 8, 5);
  var tbody = document.getElementById('matrix-tbody');
  if (!tbody) return;
  tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(9, 5) : '';

  var token = getToken();
  var url = '/api/controller/day-matrix?_t=' + Date.now();
  if (_timeMachineActive && _tmDate) url += '&date=' + encodeURIComponent(_tmDate);

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (!data || data.error) throw new Error(data?.error || 'Failed to load day matrix');
      renderDayMatrix(data.sections || data.matrix || data.rows || []);
    })
    .catch(function (err) {
      console.error('[Day Matrix Error]:', err);
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:30px;color:var(--tmu);">Failed to load day matrix: ' + escapeHtml(err.message) + '</td></tr>';
    });
}

function renderDayMatrix(rows) {
  var tbody = document.getElementById('matrix-tbody');
  if (!tbody) return;

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:30px;color:var(--tmu);">No class sections found for today.</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map(function (row) {
    var cellsHtml = '';
    var renderedPeriods = new Set();
    for (var p = 1; p <= 9; p++) {
      if (renderedPeriods.has(p)) continue;
      var period = null;
      if (Array.isArray(row.periods)) {
        period = row.periods.find(function (x) { return x.periodNumber === p; });
      } else if (row.periods && typeof row.periods === 'object') {
        period = row.periods[p] || row.periods[String(p)] || row.periods['P' + p];
      }
      if (!period) period = row['p' + p];

      if (period && (period.subject || period.subjectCode || period.subjectName)) {
        var subName = period.subjectCode || period.subjectName || period.subject || '';
        var facName = period.teacherName || period.teacher || '';
        var isMarked = period.status === 'marked' || period.isMarked || period.state === 'marked';
        var isOverdue = period.status === 'overdue' || period.state === 'overdue';
        var inWindow = period.status === 'in_window' || period.state === 'in_window';
        var bg = isMarked ? '#ecfdf5' : isOverdue ? '#fef2f2' : inWindow ? '#fffbeb' : '#f8fafc';
        var col = isMarked ? '#059669' : isOverdue ? '#dc2626' : inWindow ? '#d97706' : '#334155';
        var span = Math.max(1, Number(period.span || 1));
        for (var off = 0; off < span; off++) renderedPeriods.add(p + off);
        var colspanAttr = span > 1 ? ' colspan="' + span + '"' : '';

        cellsHtml += '<td' + colspanAttr + ' style="background:' + bg + ';color:' + col + ';padding:8px 6px;text-align:center;border:1px solid #e2e8f0;font-size:11px;">' +
          '<div style="font-weight:700;">' + escapeHtml(subName) + '</div>' +
          '<div style="font-size:10px;opacity:0.85;">' + escapeHtml(facName) + '</div>' +
        '</td>';
      } else {
        renderedPeriods.add(p);
        cellsHtml += '<td style="color:#94a3b8;font-size:11px;text-align:center;border:1px solid #e2e8f0;padding:8px 6px;">—</td>';
      }
    }

    return '<tr>' +
      '<td style="font-weight:700;color:var(--td);border:1px solid #e2e8f0;padding:10px 12px;">' + escapeHtml(row.className || row.name || 'Class') + '</td>' +
      cellsHtml +
    '</tr>';
  }).join('');
}

function toggleTimeMachine() {
  var bar = document.getElementById('time-machine-bar');
  var btn = document.getElementById('btn-view-timemachine');
  if (!bar) return;
  if (bar.style.display === 'none' || !bar.style.display) {
    bar.style.display = 'flex';
    if (btn) btn.classList.add('act');
    var tmDate = document.getElementById('tm-date-picker');
    if (tmDate && !tmDate.value) tmDate.value = todayIST();
  } else {
    resetLiveTimeMachine();
  }
}

function applyTimeMachine() {
  var dateVal = document.getElementById('tm-date-picker')?.value;
  var timeVal = document.getElementById('tm-time-picker')?.value;
  if (!dateVal) {
    dbToast('Please select a replay date.');
    return;
  }
  _timeMachineActive = true;
  _tmDate = dateVal;
  _tmTime = timeVal || '09:15';
  var lbl = document.getElementById('tm-active-label');
  if (lbl) lbl.style.display = 'inline-flex';
  reloadLiveBoardData();
}

function resetLiveTimeMachine() {
  _timeMachineActive = false;
  _tmDate = null;
  _tmTime = null;
  var bar = document.getElementById('time-machine-bar');
  if (bar) bar.style.display = 'none';
  var lbl = document.getElementById('tm-active-label');
  if (lbl) lbl.style.display = 'none';
  var btn = document.getElementById('btn-view-timemachine');
  if (btn) btn.classList.remove('act');
  reloadLiveBoardData();
}

function toggleProblemsOnly() {
  _problemsOnly = !_problemsOnly;
  var btn = document.getElementById('btn-problems-toggle');
  if (btn) {
    if (_problemsOnly) btn.classList.add('act');
    else btn.classList.remove('act');
  }
  filterBoardTiles();
}

function generateTodaySessions() {
  var token = getToken();
  var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="generateTodaySessions"]');
  withBtn(btn, { busy: 'Syncing Timetable…', done: 'Synced Timetable' }, function () {
    return fetch('/api/controller/sessions/generate', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ date: todayIST() })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      reloadLiveBoardData();
      return res;
    });
  }).catch(function (err) {
    console.error('[Sync Timetable Error]:', err);
    if (typeof dbToast === 'function') dbToast('Couldn’t sync today’s class sessions', 'error', err);
  });
}

function confirmDeclareHoliday() {
  var dateVal = document.getElementById('hol-date')?.value;
  var typeVal = document.getElementById('hol-type')?.value || 'holiday';
  var descVal = document.getElementById('hol-desc')?.value || '';

  if (!dateVal) {
    dbToast('Please select an event/holiday date.');
    return;
  }
  if (!descVal.trim()) {
    dbToast('Please provide a reason or event description.');
    return;
  }

  var token = getToken();
  var btn = document.getElementById('btn-confirm-holiday');
  withBtn(btn, {
    busy: 'Creating…',
    done: 'Created',
    doneMs: 700,
    onDone: function () { closeModal('m-declare-holiday'); }
  }, function () {
    return fetch('/api/controller/calendar/holiday', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        date: dateVal,
        type: typeVal,
        comments: descVal.trim()
      })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      reloadLiveBoardData();
      return res;
    });
  }).catch(function (err) {
    console.error('[Declare Holiday Error]:', err);
    if (typeof dbToast === 'function') dbToast('The event wasn’t declared', 'error', err);
  });
}

function confirmExtendAttendanceLock() {
  var minsVal = document.getElementById('lock-ext-mins')?.value || 60;
  var reasonVal = document.getElementById('lock-ext-reason')?.value || '';

  if (!reasonVal.trim()) {
    dbToast('Please provide justification for extending the lock.');
    return;
  }

  var token = getToken();
  var btn = document.getElementById('btn-confirm-extend-lock');
  withBtn(btn, {
    busy: 'Updating…',
    done: 'Updated',
    doneMs: 700,
    onDone: function () { closeModal('m-extend-lock'); }
  }, function () {
    return fetch('/api/controller/attendance/extend-lock', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        minutes: Number(minsVal),
        reason: reasonVal.trim()
      })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      reloadLiveBoardData();
      return res;
    });
  }).catch(function (err) {
    console.error('[Extend Lock Error]:', err);
    if (typeof dbToast === 'function') dbToast('Something went wrong while extending the attendance lock', 'error', err);
  });
}

function loadLiveAlerts() {
  var list = document.getElementById('board-alerts-list');
  var fullList = document.getElementById('full-alerts-container');
  var badge = document.getElementById('alerts-count-badge');
  var sbBadge = document.getElementById('sb-live-alert-badge');
  if (!list && !fullList) return;

  if (window.CtrlSkeleton) {
    if (list) window.CtrlSkeleton.list(list, 3);
    if (fullList) window.CtrlSkeleton.list(fullList, 5);
  }

  var token = getToken();
  fetch('/api/controller/alerts?status=active', {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    var alerts = data.alerts || [];
    _activeAlerts = alerts;
    if (badge) badge.textContent = alerts.length;
    if (sbBadge) {
      sbBadge.textContent = alerts.length;
      sbBadge.style.display = alerts.length > 0 ? 'inline-block' : 'none';
    }

    if (!alerts.length) {
      var emptyHtml = '<div class="ctrl-empty-state"><div style="font-weight:700;color:var(--gD);">All Clear</div><div style="font-size:12.5px;color:var(--tmu);">No active operational alerts. System running smoothly.</div></div>';
      if (list) list.innerHTML = '<div style="text-align:center;padding:24px 10px;color:var(--tdi);font-size:12px;">No active alerts. System running smoothly.</div>';
      if (fullList) fullList.innerHTML = emptyHtml;
      return;
    }

    var rendered = alerts.map(function (a) {
      var id = escapeHtml(a._id || a.id || '');
      var sevBg = a.severity === 'critical' ? 'var(--danger-lt)' : a.severity === 'warning' ? 'var(--warn-lt)' : 'var(--gLt)';
      var sevCol = a.severity === 'critical' ? 'var(--danger)' : a.severity === 'warning' ? 'var(--warn)' : 'var(--gD)';
      var sevBr = a.severity === 'critical' ? 'var(--danger-br)' : a.severity === 'warning' ? 'var(--warn-br)' : 'var(--gLr)';
      var timeStr = a.createdAt ? new Date(a.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      return '<div class="alert-item" style="padding:12px 14px;border-radius:12px;background:' + sevBg + ';border:1px solid ' + sevBr + ';margin-bottom:10px;">' +
        '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">' +
          '<div style="font-size:13px;font-weight:700;color:' + sevCol + ';">' + escapeHtml(a.title || a.message || 'Alert') + '</div>' +
          '<span style="font-size:11px;color:var(--tdi);font-family:\'JetBrains Mono\',monospace;">' + escapeHtml(timeStr) + '</span>' +
        '</div>' +
        '<div style="font-size:12px;color:var(--tmu);margin-top:4px;line-height:1.5;">' + escapeHtml(a.description || (a.context && a.context.reason) || '') + '</div>' +
        '<div style="display:flex;gap:6px;justify-content:flex-end;margin-top:8px;">' +
          '<button type="button" class="btn btn-sm btn-sec" style="font-size:11px;padding:3px 9px;" onclick="ackAlert(\'' + id + '\')">Acknowledge</button>' +
          '<button type="button" class="btn btn-sm btn-pri" style="font-size:11px;padding:3px 9px;" onclick="resolveAlert(\'' + id + '\')">Resolve</button>' +
        '</div>' +
      '</div>';
    }).join('');

    if (list) list.innerHTML = rendered;
    if (fullList) fullList.innerHTML = rendered;
  })
  .catch(function (err) {
    console.error('[Live Alerts Error]:', err);
    var errHtml = '<div class="ctrl-inline-error"><span>Could not load active alerts.</span><button type="button" class="btn btn-sm btn-sec" onclick="loadLiveAlerts()">Retry</button></div>';
    if (list) list.innerHTML = errHtml;
    if (fullList) fullList.innerHTML = errHtml;
    if (typeof dbToast === 'function') dbToast('Couldn’t load the alerts. Wait a few seconds and try again.', 'error');
  });
}
var loadLiveAlertsRail = loadLiveAlerts;

function ackAlert(id) {
  var token = getToken();
  var btn = document.querySelector('[onclick*="ackAlert(\'' + id + '\')"]');
  withBtn(btn, { busy: 'Acknowledging…', done: 'Acknowledged' }, function () {
    return fetch('/api/controller/alerts/' + id + '/ack', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' }
    })
    .then(function (r) {
      if (!r.ok) throw new Error('Request failed');
      loadLiveAlerts();
      return r;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Acknowledging the alert didn’t work', 'error', _dbErr);
  });
}

function resolveAlert(id) {
  var token = getToken();
  var btn = document.querySelector('[onclick*="resolveAlert(\'' + id + '\')"]');
  withBtn(btn, { busy: 'Resolving…', done: 'Resolved' }, function () {
    return fetch('/api/controller/alerts/' + id + '/resolve', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' }
    })
    .then(function (r) {
      if (!r.ok) throw new Error('Request failed');
      loadLiveAlerts();
      return r;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('The alert wasn’t resolved', 'error', _dbErr);
  });
}

function nudgeTeacherSession(sessionId) {
  var token = getToken();
  var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="nudgeTeacherSession(\'' + sessionId + '\')"]');
  withBtn(btn, { busy: 'Nudging…', done: 'Nudged' }, function () {
    return fetch('/api/controller/sessions/' + sessionId + '/nudge', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' }
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Something went wrong while sending the reminder', 'error', _dbErr);
  });
}

// Live Board Session Modals
function openSubstituteModal(sessionId, teacherName, periodInfo) {
  var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
    ? event.target.closest('button')
    : document.getElementById('drawer-btn-sub');
  _currentSessionActionId = sessionId;
  var desc = document.getElementById('sub-modal-session-desc');
  if (desc) desc.textContent = periodInfo || 'Period Assignment';
  var list = document.getElementById('sub-candidates-list');
  if (list) list.innerHTML = '<div style="padding:20px;text-align:center;color:#94a3b8;font-size:12px;"><div class="spin" style="margin:0 auto 10px;"></div>Searching available faculty…</div>';

  var modal = document.getElementById('substitute-picker-modal');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }

  var token = getToken();
  var loadSubs = function () {
    return fetch('/api/controller/free-teachers?_t=' + Date.now(), {
      headers: { 'Authorization': 'Bearer ' + token }
    })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (data) {
      var candidates = data.freeTeachers || data.candidates || [];
      _subCandidatesCache = candidates;
      renderSubstituteCandidates(candidates);
      return candidates;
    });
  };
  (btn && typeof withBtn === 'function' ? withBtn(btn, { busy: 'Loading…', done: 'Loaded' }, loadSubs) : loadSubs())
    .catch(function () {
      if (list) list.innerHTML = '<div style="padding:20px;text-align:center;color:#ef4444;font-size:12px;">Unable to load available faculty.</div>';
      if (typeof dbToast === 'function') dbToast('Something went wrong while loading the available faculty. Try again, or reload the page if it keeps happening.', 'error');
    });
}

function renderSubstituteCandidates(candidates) {
  var list = document.getElementById('sub-candidates-list');
  if (!list) return;
  if (!candidates.length) {
    list.innerHTML = '<div style="padding:20px;text-align:center;color:#94a3b8;font-size:12px;">No free faculty found at this period.</div>';
    return;
  }
  list.innerHTML = candidates.map(function (c) {
    var trackId = c.trackId || c._id;
    return '<label style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;cursor:pointer;">' +
      '<div style="display:flex;align-items:center;gap:10px;">' +
        '<input type="radio" name="sub-candidate-radio" value="' + trackId + '">' +
        '<div>' +
          '<div style="font-size:13px;font-weight:700;color:var(--td);">' + escapeHtml(c.fullName || c.name || 'Faculty') + '</div>' +
          '<div style="font-size:11.5px;color:var(--tmu);">' + escapeHtml(c.department || c.deptCode || '') + ' · ' + escapeHtml(c.designation || 'Faculty') + '</div>' +
        '</div>' +
      '</div>' +
      '<button type="button" class="btn btn-sm btn-pri" style="font-size:11px;padding:3px 8px;" onclick="confirmAssignSubstituteFromRadio(\'' + trackId + '\')">Assign</button>' +
    '</label>';
  }).join('');
}

function filterSubstituteCandidates(query) {
  var q = (query || '').toLowerCase().trim();
  if (!q) {
    renderSubstituteCandidates(_subCandidatesCache);
    return;
  }
  var filtered = _subCandidatesCache.filter(function (c) {
    return (c.fullName || c.name || '').toLowerCase().includes(q) ||
      (c.department || c.deptCode || '').toLowerCase().includes(q) ||
      (c.designation || '').toLowerCase().includes(q);
  });
  renderSubstituteCandidates(filtered);
}

function confirmAssignSubstituteFromRadio(trackId) {
  if (!_currentSessionActionId) return;
  var reason = document.getElementById('sub-assign-reason')?.value || '';
  var token = getToken();
  var btn = document.querySelector('[onclick*="confirmAssignSubstituteFromRadio(\'' + trackId + '\')"]');

  withBtn(btn, {
    busy: 'Assigning…',
    done: 'Assigned',
    doneMs: 700,
    onDone: function () { closeSubstituteModal(); }
  }, function () {
    return fetch('/api/controller/sessions/' + _currentSessionActionId + '/substitute', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ substituteTrackId: trackId, reason: reason })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      reloadLiveBoardData();
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t assign the substitute', 'error', _dbErr);
  });
}

function closeSubstituteModal() {
  var modal = document.getElementById('substitute-picker-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
  _currentSessionActionId = null;
}

function openCancelSessionModal(sessionId, period, className) {
  _currentSessionActionId = sessionId;
  var pEl = document.getElementById('cancel-modal-period');
  var cEl = document.getElementById('cancel-modal-class');
  if (pEl) pEl.textContent = period;
  if (cEl) cEl.textContent = className;
  var reason = document.getElementById('cancel-session-reason');
  if (reason) reason.value = '';
  var modal = document.getElementById('cancel-session-modal');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }
}

function closeCancelSessionModal() {
  var modal = document.getElementById('cancel-session-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
  _currentSessionActionId = null;
}

function confirmCancelSession() {
  if (!_currentSessionActionId) return;
  var reason = document.getElementById('cancel-session-reason')?.value || '';
  if (!reason.trim()) {
    dbToast('Cancellation reason is required.');
    return;
  }
  var token = getToken();
  var btn = document.querySelector('[onclick*="confirmCancelSession"]');
  withBtn(btn, {
    busy: 'Confirming Cancellation…',
    done: 'Confirmed Cancellation',
    doneMs: 700,
    onDone: function () { closeCancelSessionModal(); }
  }, function () {
    return fetch('/api/controller/sessions/' + _currentSessionActionId + '/cancel', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: reason.trim() })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      reloadLiveBoardData();
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t cancel the period', 'error', _dbErr);
  });
}

function openMoveRoomModal(sessionId, currentRoom) {
  _currentSessionActionId = sessionId;
  var input = document.getElementById('move-room-name');
  if (input) input.value = currentRoom || '';
  var modal = document.getElementById('move-room-modal');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }
}

function closeMoveRoomModal() {
  var modal = document.getElementById('move-room-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
  _currentSessionActionId = null;
}

function confirmMoveRoom() {
  if (!_currentSessionActionId) return;
  var room = document.getElementById('move-room-name')?.value || '';
  var reason = document.getElementById('move-room-reason')?.value || '';
  if (!room.trim()) {
    dbToast('Room name/number is required.');
    return;
  }
  var token = getToken();
  var btn = document.querySelector('[onclick*="confirmMoveRoom"]');
  withBtn(btn, {
    busy: 'Relocating…',
    done: 'Relocated',
    doneMs: 700,
    onDone: function () { closeMoveRoomModal(); }
  }, function () {
    return fetch('/api/controller/sessions/' + _currentSessionActionId + '/room', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: room.trim(), reason: reason.trim() })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      reloadLiveBoardData();
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t move the class to the new room', 'error', _dbErr);
  });
}

function openSessionNoteModal(sessionId) {
  _currentSessionActionId = sessionId;
  var text = document.getElementById('session-note-text');
  if (text) text.value = '';
  var modal = document.getElementById('session-note-modal');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }
}

function closeSessionNoteModal() {
  var modal = document.getElementById('session-note-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
  _currentSessionActionId = null;
}

function confirmSaveSessionNote() {
  if (!_currentSessionActionId) return;
  var note = document.getElementById('session-note-text')?.value || '';
  if (!note.trim()) {
    dbToast('Please enter note text.');
    return;
  }
  var token = getToken();
  var btn = document.querySelector('[onclick*="confirmSaveSessionNote"]');
  withBtn(btn, {
    busy: 'Saving Note…',
    done: 'Saved Note',
    doneMs: 700,
    onDone: function () { closeSessionNoteModal(); }
  }, function () {
    return fetch('/api/controller/sessions/' + _currentSessionActionId + '/note', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: note.trim() })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      reloadLiveBoardData();
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t save the note', 'error', _dbErr);
  });
}

// Student record (Admin stx-drawer layout) & warning letter
var _ctrlStuDrawerState = { tab: 'overview', overview: null };

function _ctrlStuInitials(name) {
  var words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
}

function _ctrlStuDate(value) {
  if (!value) return '—';
  var d = new Date(value);
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return isNaN(d.getTime()) ? escapeHtml(String(value)) : d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}

function _ctrlStuBand(pct) {
  if (pct === null || pct === undefined) return null;
  if (pct < 75) return { cls: 'low', text: 'Below 75%', standing: 'Below 75%' };
  if (pct < 85) return { cls: 'mid', text: '75 to 84%', standing: 'Watch' };
  return { cls: 'ok', text: '85% and over', standing: 'On track' };
}

function _ctrlStuRing(pct) {
  if (pct === null || pct === undefined) return '<span class="stx-ring" style="--p:0"><span>—</span></span>';
  var b = _ctrlStuBand(pct);
  return '<span class="stx-ring ' + (b.cls === 'ok' ? '' : b.cls) + '" style="--p:' + Math.max(0, Math.min(100, Number(pct))) + '"><span>' + Math.round(pct) + '%</span></span>';
}

function _ctrlStuAttCell(pct) {
  var b = _ctrlStuBand(pct);
  if (!b) return '<span class="stx-att none">—</span>';
  return '<span class="stx-att ' + b.cls + '"><span class="bar"><i style="width:' + Math.max(0, Math.min(100, Number(pct))) + '%"></i></span><b>' + Math.round(pct) + '%</b></span>';
}

function _renderCtrlStudentDrawer() {
  var box = document.getElementById('stx-drawer');
  if (!box) return;
  var d = _ctrlStuDrawerState.overview;
  if (!d || !d.profile) {
    box.innerHTML = '<div style="padding:36px 24px;text-align:center;color:var(--st-mut);">Loading student profile…</div>';
    return;
  }

  var p = d.profile;
  var a = d.attendance || { percentage: null, held: 0, present: 0, absent: 0, bySubject: [], byMonth: [] };
  var acts = Array.isArray(d.activities) ? d.activities : [];
  var leaves = Array.isArray(d.leaves) ? d.leaves : [];
  var t = d.trust || { score: 100, locked: false, devices: [], history: [] };
  var tab = _ctrlStuDrawerState.tab || 'overview';

  var val = function (v, fb) { return escapeHtml(v === null || v === undefined || v === '' ? (fb || '—') : String(v)); };
  var tile = function (label, value, note) { return '<div class="stx-tile"><small>' + label + '</small><b>' + value + '</b><span>' + note + '</span></div>'; };
  var section = function (title, body) { return '<section class="stx-box"><h4>' + title + '</h4>' + body + '</section>'; };
  var listRow = function (title, sub, right) { return '<div class="stx-item"><span><b>' + title + '</b><small>' + sub + '</small></span><span>' + right + '</span></div>'; };
  var none = function (text) { return '<p class="stx-none">' + text + '</p>'; };
  var when = function (x) { return x.from ? (x.from === x.to || !x.to ? _ctrlStuDate(x.from) : _ctrlStuDate(x.from) + ' to ' + _ctrlStuDate(x.to)) : '—'; };

  var b = _ctrlStuBand(a.percentage);
  var standing = !b ? 'No classes yet' : b.standing;
  var restricted = Boolean(p.status) && p.status !== 'active';
  var statusBadge = '<span class="stx-status ' + (restricted ? 'off' : 'on') + '">' + (restricted ? 'Restricted' : 'Active') + '</span>';

  var bodyHtml = '';
  if (tab === 'overview') {
    var months = (a.byMonth && a.byMonth.length)
      ? '<div class="stx-months">' + a.byMonth.map(function (m) {
          return '<div title="' + escapeHtml(m.month + ' ' + m.year + ': ' + m.present + ' of ' + m.held) + '"><b>' + Number(m.percentage) + '%</b><span><i style="height:' + Number(m.percentage) + '%"></i></span><small>' + escapeHtml(m.month) + '</small></div>';
        }).join('') + '</div>'
      : none('No attendance recorded yet.');
    var kv = [
      ['Department', p.deptCode || p.deptName],
      ['Class', p.className],
      ['Class advisor', p.advisorName],
      ['Hall', p.hallNo],
      ['Batch', p.batch],
      ['Course', [p.courseType, p.branch].filter(function (x) { return x && x !== 'None'; }).join(' · ')],
      ['Roll no.', p.rollNo],
      ['Track ID', p.trackId],
      ['Email', p.email],
      ['Username', p.username]
    ];
    bodyHtml = '<div class="stx-tiles"><div class="stx-tile withring">' + _ctrlStuRing(a.percentage) + '<span><small>Attendance</small><b>' + standing + '</b></span></div>' +
      tile('Residency', p.residency === 'hostel' ? 'Hosteller' : 'Day scholar', val(p.hostelName, ' ')) +
      tile('Admission', val(p.admissionType), val(p.courseType, ' ')) +
      tile('Account', p.status === 'active' ? 'Active' : 'Restricted', p.lastSignIn ? 'Last sign-in ' + _ctrlStuDate(p.lastSignIn) : 'Never signed in') + '</div>' +
      section('Attendance by month', months) +
      section('Profile', '<div class="stx-kv">' + kv.map(function (x) { return '<div><span>' + x[0] + '</span><b>' + val(x[1]) + '</b></div>'; }).join('') + '</div>');
  } else if (tab === 'attendance') {
    bodyHtml = !a.held
      ? none('No classes have been recorded for this student yet.')
      : '<div class="stx-summary">' + _ctrlStuRing(a.percentage) + tile('Held', a.held, 'periods') + tile('Present', a.present, 'periods') + tile('Absent', a.absent, 'periods') + '</div>' +
        section('By subject', (a.bySubject || []).map(function (s) {
          return listRow(val(s.name), val(s.code, ' ') + ' · ' + Number(s.present) + ' of ' + Number(s.held), _ctrlStuAttCell(s.percentage));
        }).join(''));
  } else if (tab === 'academic') {
    bodyHtml = section('Activities', acts.length ? acts.map(function (ac) {
      return listRow(val(ac.name), val(ac.organizer, ' ') + ' · ' + when(ac), '<span class="stx-pill">' + val(ac.status) + '</span>');
    }).join('') : none('No activities yet.'));
  } else if (tab === 'leaves') {
    var allLeaves = leaves.map(function (l) {
      return listRow(val(l.type), when(l) + (l.reason ? ' · ' + escapeHtml(l.reason) : ''), '<span class="stx-pill">' + val(l.status) + '</span>');
    }).concat(acts.map(function (ac) {
      return listRow('On duty · ' + val(ac.name), when(ac), '<span class="stx-pill blue">' + val(ac.status) + '</span>');
    }));
    bodyHtml = section('Leaves and on duty', allLeaves.length ? allLeaves.join('') : none('No leaves yet.'));
  } else if (tab === 'trust') {
    bodyHtml = '<div class="stx-tiles two">' + tile('Trust score', Number(t.score), t.locked ? 'Self-attendance locked' : 'out of 100') +
      tile('Devices', (t.devices || []).length, 'registered') + '</div>' +
      section('Bound devices', (t.devices || []).length ? t.devices.map(function (x) {
        return listRow(val(x.name), 'Bound ' + _ctrlStuDate(x.boundAt) + ' · last seen ' + _ctrlStuDate(x.lastSeenAt), '<span class="stx-pill">' + val(x.status) + '</span>');
      }).join('') : none('No device is bound.')) +
      section('Score history', (t.history || []).length ? t.history.map(function (h) {
        return listRow(val(String(h.type || '').replace(/_/g, ' ').toLowerCase()), _ctrlStuDate(h.at), '<b class="' + (h.delta < 0 ? 'neg' : 'pos') + '">' + (h.delta > 0 ? '+' : '') + Number(h.delta) + '</b> <small>now ' + Number(h.after) + '</small>');
      }).join('') : none('No changes yet.'));
  }

  var TABS = [['overview', 'Overview'], ['attendance', 'Attendance'], ['academic', 'Activities'], ['leaves', 'Leaves'], ['trust', 'Trust & devices']];
  box.innerHTML = '<header class="stx-dhead">' +
    '<span class="stx-av xl">' + escapeHtml(_ctrlStuInitials(p.name)) + '</span>' +
    '<div><h3>' + val(p.name) + '</h3><p><span class="mono">' + val(p.regNo) + '</span> · <span class="stx-cls">' + val(p.className) + '</span> ' +
    escapeHtml([p.deptCode || p.deptName, p.batch].filter(Boolean).join(' · ')) + ' ' + statusBadge + '</p></div>' +
    '<span class="push"><button type="button" class="stx-btn" onclick="generateWarningLetterFromCurrent()"><re-icon icon="file-text" size="14"></re-icon> Warning Letter</button>' +
    '<button type="button" class="stx-ib" onclick="closeStudentRecordModal()" aria-label="Close"><re-icon icon="x" size="16"></re-icon></button></span></header>' +
    '<nav class="stx-tabs">' + TABS.map(function (tb) {
      return '<button type="button" data-ctrl-stutab="' + tb[0] + '" aria-pressed="' + (tb[0] === tab) + '">' + tb[1] + '</button>';
    }).join('') + '</nav>' +
    '<div class="stx-dbody">' + bodyHtml + '</div>';

  box.querySelectorAll('[data-ctrl-stutab]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      _ctrlStuDrawerState.tab = btn.getAttribute('data-ctrl-stutab') || 'overview';
      _renderCtrlStudentDrawer();
    });
  });
}

function openStudentRecordModal(trackId) {
  var modal = document.getElementById('student-record-modal');
  var box = document.getElementById('stx-drawer');
  _ctrlStuDrawerState = { tab: 'overview', overview: null };
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }
  if (box) {
    box.innerHTML = '<div style="padding:48px 24px;text-align:center;color:var(--st-mut);">Loading student profile…</div>';
  }

  var token = getToken();
  fetch('/api/controller/students/' + encodeURIComponent(trackId) + '/record', {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    if (!data || data.error) throw new Error((data && data.error) || 'Failed to load student');
    _currentStudentRecord = data;
    _ctrlStuDrawerState.overview = data.overview || {
      profile: {
        name: (data.student && data.student.name) || (data.profile && data.profile.fullName) || 'Student',
        regNo: (data.student && data.student.registerNo) || (data.profile && data.profile.registerNo) || '—',
        rollNo: (data.student && data.student.rollNo) || '—',
        trackId: (data.profile && data.profile.trackId) || trackId,
        className: (data.profile && data.profile.className) || '—',
        deptCode: (data.profile && data.profile.deptCode) || '',
        deptName: (data.profile && data.profile.deptName) || '',
        advisorName: (data.profile && data.profile.advisorName) || '',
        email: (data.profile && data.profile.email) || '',
        status: 'active'
      },
      attendance: {
        percentage: data.stats ? data.stats.overallPct : null,
        held: data.stats ? data.stats.totalHeld : 0,
        present: data.stats ? data.stats.totalAtt : 0,
        absent: data.stats ? Math.max(0, (data.stats.totalHeld || 0) - (data.stats.totalAtt || 0)) : 0,
        bySubject: [],
        byMonth: []
      },
      activities: data.ods || [],
      leaves: data.leaves || [],
      trust: { score: 100, locked: false, devices: [], history: [] }
    };
    _renderCtrlStudentDrawer();
  })
  .catch(function () {
    if (box) {
      box.innerHTML = '<div class="stx-empty" style="padding:40px 24px;text-align:center;"><b>Could not open this student</b><p style="color:var(--st-mut);margin:6px 0 14px;">Loading the student didn’t work. Try again.</p><button type="button" class="stx-btn" onclick="closeStudentRecordModal()">Close</button></div>';
    }
    if (typeof dbToast === 'function') dbToast('Loading the student record didn’t work. Please try again.', 'error');
  });
}

function closeStudentRecordModal() {
  var modal = document.getElementById('student-record-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = '';
  }
  _currentStudentRecord = null;
  _ctrlStuDrawerState = { tab: 'overview', overview: null };
}

function _applyWarningLetterInstitution(inst) {
  inst = inst || {};
  var clgName = String(inst.institutionConfiguredName || '').trim();
  var banner = document.getElementById('wl-no-inst-banner');
  var nameEl = document.getElementById('wl-inst-name');
  var contactEl = document.getElementById('wl-inst-contact');
  var printBtn = document.getElementById('wl-print-btn');

  if (!clgName) {
    if (banner) banner.style.display = 'block';
    if (nameEl) nameEl.textContent = 'College Name Not Set — Ask Sudo Admin to Configure in Settings';
    if (contactEl) contactEl.textContent = '';
    if (printBtn) {
      printBtn.disabled = true;
      printBtn.title = 'Set Institution Name in Settings first (ask Sudo Admin)';
    }
    if (typeof dbToast === 'function') {
      dbToast('College name is not set in Settings. Ask Sudo Admin to set it first.', 'warn');
    }
    return false;
  }

  if (banner) banner.style.display = 'none';
  if (nameEl) nameEl.textContent = clgName.toUpperCase();
  if (contactEl) {
    var parts = [];
    if (inst.institutionAddress) parts.push(inst.institutionAddress);
    if (inst.institutionPhone) parts.push('Tel: ' + inst.institutionPhone);
    if (inst.institutionEmail) parts.push('Email: ' + inst.institutionEmail);
    contactEl.textContent = parts.join(' · ');
  }
  if (printBtn) {
    printBtn.disabled = false;
    printBtn.title = '';
  }
  return true;
}

function generateWarningLetterFromCurrent() {
  if (!_currentStudentRecord) return;
  var st = _currentStudentRecord.student || {};
  var prof = _currentStudentRecord.profile || {};
  var stats = _currentStudentRecord.stats || {};
  var math = _currentStudentRecord.math || {};
  var sName = st.name || prof.fullName || 'Student';
  var sReg = st.registerNo || prof.registerNo || '—';
  var sRoll = st.rollNo || '—';
  var sClass = st.className || prof.className || '—';

  var wlRef = document.getElementById('wl-ref-no');
  if (wlRef) wlRef.textContent = 'MUSTER/WL/' + new Date().getFullYear() + '/' + (sReg !== '—' ? sReg : '001');
  var wlDate = document.getElementById('wl-date');
  if (wlDate) wlDate.textContent = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  var wlParent = document.getElementById('wl-parent-name');
  if (wlParent) wlParent.innerHTML = 'The Parent / Guardian of <strong>' + escapeHtml(sName) + '</strong>';
  var wlDetails = document.getElementById('wl-student-details');
  if (wlDetails) wlDetails.textContent = 'Roll No: ' + sRoll + ' · Register No: ' + sReg + ' · Class: ' + sClass;

  var wlBody = document.getElementById('wl-letter-body');
  if (wlBody) {
    var pct = stats.overallPct != null ? stats.overallPct : 0;
    var held = stats.totalHeld || 0;
    var att = stats.totalAtt || 0;
    var thresh = math.threshold || 75;
    wlBody.innerHTML = '<p>Dear Parent / Guardian,</p>' +
      '<p>This is to bring to your urgent notice that your ward <strong>' + escapeHtml(sName) + '</strong> (Register No: <strong>' + escapeHtml(sReg) + '</strong>, Class: <strong>' + escapeHtml(sClass) + '</strong>) currently has an overall attendance of <strong>' + pct + '%</strong> (' + att + ' of ' + held + ' classes attended), which is below the institutional minimum requirement of <strong>' + thresh + '%</strong>.</p>' +
      '<p>You are requested to advise your ward to attend all upcoming classes regularly to avoid condonation or examination eligibility restrictions.</p>';
  }

  var cachedInst = (window.Guard && window.Guard.publicSettings && window.Guard.publicSettings.institution) || (window._pubSettings && window._pubSettings.institution) || {};
  _applyWarningLetterInstitution(cachedInst);

  var modal = document.getElementById('warning-letter-modal');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }

  fetch('/api/settings/public?_t=' + Date.now())
    .then(function (r) { return r.json(); })
    .then(function (pub) {
      if (pub && pub.institution) {
        if (window.Guard) window.Guard.publicSettings = pub;
        _applyWarningLetterInstitution(pub.institution);
      }
    })
    .catch(function () {});
}

function closeWarningLetterModal() {
  var modal = document.getElementById('warning-letter-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
}

function printWarningLetter() {
  var printBtn = document.getElementById('wl-print-btn');
  if (printBtn && printBtn.disabled) {
    if (typeof dbToast === 'function') {
      dbToast('Set the Institution Name in Settings first (ask Sudo Admin) before printing.', 'warn');
    }
    return;
  }
  window.print();
}



// ── DASHBOARD OVERVIEW ───
function loadDashboardData() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.kpiStart(['stat-students', 'stat-faculty', 'stat-classes', 'stat-today-att']);
  var token = getToken();
  var url = '/api/controller/dashboard?_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (window.CtrlSkeleton) window.CtrlSkeleton.kpiEnd(['stat-students', 'stat-faculty', 'stat-classes', 'stat-today-att']);
      if (!data || data.error) return;

      var m = data.metrics || {};
      var stStudents = document.getElementById('stat-students');
      if (stStudents) stStudents.textContent = m.totalStudents != null ? m.totalStudents : '—';

      var stFaculty = document.getElementById('stat-faculty');
      if (stFaculty) stFaculty.textContent = m.totalFaculty != null ? m.totalFaculty : '—';

      var stClasses = document.getElementById('stat-classes');
      if (stClasses) stClasses.textContent = m.totalClasses != null ? m.totalClasses : '—';

      var todayAtt = m.todayAttendance || {};
      var stTodayAtt = document.getElementById('stat-today-att');
      if (stTodayAtt) stTodayAtt.textContent = (todayAtt.pct != null ? todayAtt.pct : 0) + '%';

      var tbPresent = document.getElementById('tb-present');
      if (tbPresent) tbPresent.textContent = todayAtt.present || 0;
      var tbAbsent = document.getElementById('tb-absent');
      if (tbAbsent) tbAbsent.textContent = todayAtt.absent || 0;
      var tbTotal = document.getElementById('tb-total');
      if (tbTotal) tbTotal.textContent = todayAtt.total || 0;

      var progBar = document.getElementById('today-progress-bar');
      if (progBar) progBar.style.width = (todayAtt.pct || 0) + '%';

      var tbClasses = document.getElementById('tb-classes-marked');
      if (tbClasses && data.activeClassesSummary) {
        tbClasses.textContent = data.activeClassesSummary.markedToday + ' / ' + data.activeClassesSummary.total;
      }

      // Render 7-Day Chart
      renderTrendChart(data.trendChart || []);

      // Render Principal Department Comparison
      if (data.deptComparison && data.deptComparison.length) {
        renderDeptComparison(data.deptComparison);
      }

      // Render HOD Matrix
      if (data.hodMatrix && data.hodMatrix.length) {
        renderHodMatrix(data.hodMatrix);
      }
    })
    .catch(function (err) {
      if (window.CtrlSkeleton) window.CtrlSkeleton.kpiEnd(['stat-students', 'stat-faculty', 'stat-classes', 'stat-today-att']);
      console.error('[Dashboard Load Error]:', err);
    });
}

function renderTrendChart(items) {
  var wrap = document.getElementById('chart-bars-wrap');
  if (!wrap) return;

  if (!items.length) {
    wrap.innerHTML = '<div class="chart-placeholder">No attendance records found for the past 7 days.</div>';
    return;
  }

  wrap.innerHTML = items.map(function (item) {
    var pillarClass = item.pct >= 75 ? 'high' : item.pct >= 50 ? 'mid' : 'low';
    var heightPct = Math.max(item.pct, 6);
    return '' +
      '<div class="chart-bar-col">' +
        '<span class="chart-bar-pct">' + item.pct + '%</span>' +
        '<div class="chart-bar-pillar ' + pillarClass + '" style="height:' + heightPct + '%;"></div>' +
        '<span class="chart-bar-day">' + item.day + '</span>' +
      '</div>';
  }).join('');
}

function renderDeptComparison(depts) {
  var grid = document.getElementById('dept-compare-grid');
  if (!grid) return;

  grid.innerHTML = depts.map(function (d) {
    return '' +
      '<div class="dept-compare-card">' +
        '<div class="dept-compare-hd">' +
          '<span class="dept-compare-name">' + escapeHtml(d.name || '') + '</span>' +
          '<span class="dept-compare-pct">' + escapeHtml(d.todayPct) + '%</span>' +
        '</div>' +
        '<div class="dept-compare-sub">HOD: <strong>' + escapeHtml(d.hodName || '—') + '</strong></div>' +
        '<div class="dept-compare-sub" style="margin-top:4px;">Students: ' + d.studentCount + ' · Faculty: ' + d.facultyCount + '</div>' +
      '</div>';
  }).join('');
}

function renderHodMatrix(hods) {
  var tbody = document.getElementById('hod-matrix-tbody');
  if (!tbody) return;

  tbody.innerHTML = hods.map(function (h) {
    return '' +
      '<tr>' +
        '<td><strong>' + escapeHtml(h.deptName) + '</strong></td>' +
        '<td><span class="chip chip-blue">' + h.deptCode + '</span></td>' +
        '<td>' + h.hodName + '</td>' +
        '<td>' + escapeHtml(h.courseType) + '</td>' +
        '<td>' + h.branch + '</td>' +
      '</tr>';
  }).join('');
}

// ── DAILY ATTENDANCE OVERVIEW
function changeAttendanceDate(delta) {
  var picker = document.getElementById('att-date-picker');
  if (!picker || !picker.value) return;
  var d = new Date(picker.value);
  d.setDate(d.getDate() + delta);
  picker.value = todayIST(d);
  loadDailyAttendance();
}

function setAttendanceToday() {
  var picker = document.getElementById('att-date-picker');
  if (!picker) return;
  picker.value = todayIST();
  loadDailyAttendance();
}

function loadDailyAttendance() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('att-classes-tbody', 6, 6);
  var token = getToken();
  var dateStr = document.getElementById('att-date-picker')?.value || todayIST();
  var url = '/api/controller/attendance/daily?date=' + encodeURIComponent(dateStr);
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('att-classes-tbody');
  if (tbody) tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(9, 5) : '';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (!data || data.error) return;

      var sum = data.summary || {};
      var chipP = document.getElementById('chip-att-present');
      if (chipP) chipP.textContent = 'Present: ' + (sum.totalPresent || 0);
      var chipA = document.getElementById('chip-att-absent');
      if (chipA) chipA.textContent = 'Absent: ' + (sum.totalAbsent || 0);
      var chipC = document.getElementById('chip-att-classes');
      if (chipC) chipC.textContent = 'Classes: ' + (sum.markedClasses || 0) + ' / ' + (sum.totalClasses || 0);

      var classes = data.classes || [];
      if (!classes.length) {
        tbody.innerHTML = '<tr><td colspan="9" class="text-center">No classes registered or scheduled for this date.</td></tr>';
        return;
      }

      tbody.innerHTML = classes.map(function (c) {
        var statusHtml = c.markedPeriodsCount === 0
          ? '<span class="status-tag rejected">Unmarked</span>'
          : c.isFullyMarked
            ? '<span class="status-tag approved">Complete</span>'
            : '<span class="status-tag pending">Partial (' + c.markedPeriodsCount + ' periods)</span>';

        return '' +
          '<tr>' +
            '<td><strong>' + escapeHtml(c.className) + '</strong></td>' +
            '<td>' + escapeHtml(c.deptName) + ' (' + escapeHtml(c.deptCode) + ')</td>' +
            '<td>Yr ' + c.year + ' / Sem ' + c.sem + '</td>' +
            '<td>' + c.advisorName + '</td>' +
            '<td>' + c.markedPeriodsCount + ' periods</td>' +
            '<td><span style="color:#10b981;font-weight:700;">' + c.totalPresent + '</span></td>' +
            '<td><span style="color:#ef4444;font-weight:700;">' + c.totalAbsent + '</span></td>' +
            '<td><strong>' + c.pct + '%</strong></td>' +
            '<td>' + statusHtml + '</td>' +
          '</tr>';
      }).join('');
    })
    .catch(function (err) {
      console.error('[Attendance Daily Error]:', err);
    });
}

// ── LEAVE APPROVALS WORKFLOW ─
function switchLeaveTab(tab) {
  activeLeaveTab = tab;
  var btnStu = document.getElementById('tab-btn-student-leaves');
  var btnTea = document.getElementById('tab-btn-teacher-leaves');
  if (btnStu && btnTea) {
    btnStu.className = 'ctrl-tab' + (tab === 'student' ? ' act' : '');
    btnTea.className = 'ctrl-tab' + (tab === 'teacher' ? ' act' : '');
  }
  loadLeavesData();
}

function filterLeaves(status, btn) {
  leaveFilterStatus = status;
  var pills = document.querySelectorAll('.filter-pills .pill-btn');
  pills.forEach(function (p) { p.classList.remove('act'); });
  if (btn) btn.classList.add('act');
  loadLeavesData();
}

function loadLeavesData() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('leaves-tbody', 7, 6);
  var token = getToken();
  var endpoint = activeLeaveTab === 'teacher' ? '/api/controller/leaves/teacher' : '/api/controller/leaves/student';
  var url = endpoint + '?status=' + encodeURIComponent(leaveFilterStatus);
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('leaves-tbody');
  if (tbody) tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(10, 5) : '';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (leaves) {
      cachedLeaves = Array.isArray(leaves) ? leaves : [];
      renderLeavesTable(cachedLeaves);
    })
    .catch(function (err) {
      console.error('[Leaves Load Error]:', err);
    });
}

function renderLeavesTable(leaves) {
  var tbody = document.getElementById('leaves-tbody');
  if (!tbody) return;

  var masterCheck = document.getElementById('leave-select-all');
  if (masterCheck) masterCheck.checked = false;

  if (!leaves.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="text-center">No leave requests found for this filter.</td></tr>';
    return;
  }

  tbody.innerHTML = leaves.map(function (leave) {
    var name = leave.studentName || leave.teacherName || '—';
    var classDept = leave.className || (leave.deptName + ' (' + leave.deptCode + ')') || '—';
    var isEmergency = !!leave.isEmergency;
    var emergencyBadge = isEmergency ? '<span class="status-tag emergency"><re-icon icon="siren"></re-icon> Emergency</span>' : '<span style="color:#64748b;">Regular</span>';

    var status = String(leave.status || '').toLowerCase();
    var isApproved = status === 'approved';
    var isRejected = status === 'rejected';

    var statusTag = isApproved
      ? '<span class="status-tag approved">Approved</span>'
      : isRejected
        ? '<span class="status-tag rejected">Rejected</span>'
        : '<span class="status-tag pending">Pending</span>';

    var dateRange = leave.fromDate === leave.toDate ? formatDDMMYYYY(leave.fromDate) : (formatDDMMYYYY(leave.fromDate) + ' <re-icon icon="arrow-right"></re-icon> ' + formatDDMMYYYY(leave.toDate));

    var approveBtn = isApproved
      ? '<button class="btn btn-sm btn-sec" disabled title="Already approved" style="opacity:0.6;cursor:not-allowed;pointer-events:none;background:#f1f5f9;color:#64748b;border:1px solid #cbd5e1;"><re-icon icon="check" size="13"></re-icon> Approved</button>'
      : '<button class="btn btn-sm btn-pri" onclick="openSingleLeaveAction(\'approve\', \'' + leave._id + '\')"><re-icon icon="check" size="13"></re-icon> Approve</button>';

    var rejectBtn = isRejected
      ? '<button class="btn btn-sm btn-sec" disabled title="Already rejected" style="opacity:0.6;cursor:not-allowed;pointer-events:none;background:#f1f5f9;color:#94a3b8;border:1px solid #cbd5e1;"><re-icon icon="x" size="13"></re-icon> Rejected</button>'
      : '<button class="btn btn-sm btn-danger" onclick="openSingleLeaveAction(\'reject\', \'' + leave._id + '\')"><re-icon icon="x" size="13"></re-icon> Reject</button>';

    var checkDisabled = (isApproved || isRejected)
      ? 'disabled style="cursor:not-allowed;opacity:0.35;" title="Leave is already ' + (isApproved ? 'approved' : 'rejected') + '"'
      : '';

    return '' +
      '<tr>' +
        '<td><input type="checkbox" class="leave-item-check" data-id="' + leave._id + '" data-status="' + escapeHtml(leave.status || '') + '" ' + checkDisabled + '></td>' +
        '<td><strong>' + escapeHtml(name) + '</strong></td>' +
        '<td>' + escapeHtml(classDept) + '</td>' +
        '<td>' + escapeHtml(leave.category || 'Leave') + ' · ' + escapeHtml(leave.leaveType || 'Casual') + '</td>' +
        '<td>' + dateRange + '</td>' +
        '<td><strong>' + leave.daysCount + ' d</strong></td>' +
        '<td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="' + escapeHtml(leave.reason || '') + '">' + escapeHtml(leave.reason || '') + '</td>' +
        '<td>' + emergencyBadge + '</td>' +
        '<td>' + statusTag + '</td>' +
        '<td>' +
          '<div style="display:flex;gap:4px;">' +
            approveBtn +
            rejectBtn +
          '</div>' +
        '</td>' +
      '</tr>';
  }).join('');
}

function toggleSelectAllLeaves(master) {
  var checks = document.querySelectorAll('.leave-item-check:not(:disabled)');
  checks.forEach(function (c) { c.checked = master.checked; });
}

function handleBulkLeaveAction(action) {
  var checked = document.querySelectorAll('.leave-item-check:checked');
  if (!checked.length) {
    dbToast('Please select at least one leave request to ' + action + '.');
    return;
  }

  var targetChecks = Array.from(checked).filter(function (c) {
    var s = String(c.getAttribute('data-status') || '').toLowerCase();
    if (action === 'approve') return s !== 'approved';
    if (action === 'reject') return s !== 'rejected';
    return true;
  });

  if (!targetChecks.length) {
    dbToast('All selected leave requests are already ' + (action === 'approve' ? 'approved' : 'rejected') + '.');
    return;
  }

  var ids = targetChecks.map(function (c) { return c.getAttribute('data-id'); });
  pendingLeaveAction = { type: action, ids: ids };

  var modal = document.getElementById('leave-action-modal');
  var title = document.getElementById('leave-modal-action-title');
  var submitBtn = document.getElementById('leave-modal-submit-btn');

  if (title) title.innerHTML = (action === 'approve' ? '<re-icon icon="check-circle"></re-icon> Bulk Approve ' : '<re-icon icon="x-circle"></re-icon> Bulk Reject ') + ids.length + ' Request(s)';
  if (submitBtn) {
    submitBtn.textContent = action === 'approve' ? 'Confirm Approval' : 'Confirm Rejection';
    submitBtn.className = action === 'approve' ? 'btn btn-pri' : 'btn btn-danger';
  }
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }
}

function openSingleLeaveAction(action, id) {
  var leave = cachedLeaves.find(function (l) { return String(l._id) === String(id); });
  if (leave) {
    var s = String(leave.status || '').toLowerCase();
    if (action === 'approve' && s === 'approved') {
      dbToast('This leave request is already approved.');
      return;
    }
    if (action === 'reject' && s === 'rejected') {
      dbToast('This leave request is already rejected.');
      return;
    }
  }

  pendingLeaveAction = { type: action, ids: [id] };
  var modal = document.getElementById('leave-action-modal');
  var title = document.getElementById('leave-modal-action-title');
  var submitBtn = document.getElementById('leave-modal-submit-btn');

  if (title) title.innerHTML = (action === 'approve' ? '<re-icon icon="check-circle"></re-icon> Approve Leave' : '<re-icon icon="x-circle"></re-icon> Reject Leave');
  if (submitBtn) {
    submitBtn.textContent = action === 'approve' ? 'Confirm Approval' : 'Confirm Rejection';
    submitBtn.className = action === 'approve' ? 'btn btn-pri' : 'btn btn-danger';
  }
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }
}

function closeLeaveActionModal() {
  var modal = document.getElementById('leave-action-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
  pendingLeaveAction = null;
  var remarks = document.getElementById('leave-action-remarks');
  if (remarks) remarks.value = '';
}

function confirmLeaveAction() {
  if (!pendingLeaveAction) return;

  var token = getToken();
  var endpoint = pendingLeaveAction.type === 'approve' ? '/api/controller/leaves/approve' : '/api/controller/leaves/reject';
  var remarks = document.getElementById('leave-action-remarks')?.value || '';
  var submitBtn = document.getElementById('leave-modal-submit-btn');
  var isApprove = pendingLeaveAction.type === 'approve';
  var runAction = function () {
    return fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify({
        ids: pendingLeaveAction.ids,
        type: activeLeaveTab,
        remarks: remarks
      })
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res.error) throw new Error(res.error);
        closeLeaveActionModal();
        loadLeavesData();
        return res;
      });
  };
  (typeof withBtn === 'function'
    ? withBtn(submitBtn, { busy: isApprove ? 'Approving…' : 'Rejecting…', done: isApprove ? 'Approved' : 'Rejected' }, runAction)
    : runAction()
  ).catch(function (err) {
    console.error('[Confirm Leave Action Error]:', err);
    if (typeof dbToast === 'function') dbToast('Unable to update the leave requests right now', 'error', err);
  });
}

// ── FACULTY OVERVIEW ─
function loadFacultyData() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('faculty-tbody', 6, 6);
  var token = getToken();
  var url = '/api/controller/faculty?_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('faculty-tbody');
  if (tbody) tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(7, 5) : '';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      cachedFaculty = Array.isArray(data) ? data : [];
      renderFacultyTable(cachedFaculty);
    })
    .catch(function (err) {
      console.error('[Faculty Load Error]:', err);
    });
}

function renderFacultyTable(teachers) {
  var tbody = document.getElementById('faculty-tbody');
  if (!tbody) return;

  if (!teachers.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="text-center">No faculty members found.</td></tr>';
    return;
  }

  tbody.innerHTML = teachers.map(function (t) {
    var specials = [];
    if (t.isPrincipal) specials.push('<span class="chip chip-purple">Principal</span>');
    if (t.isHod) specials.push('<span class="chip chip-yellow">HOD</span>');
    if (t.isTimeTableCoordinator) specials.push('<span class="chip chip-green">TT Coord</span>');
    if (t.isAdmin) specials.push('<span class="chip chip-purple">Admin</span>');
    var specHtml = specials.length ? specials.join(' ') : '—';

    var markingTag = t.todayMarkingStatus === 'Marked'
      ? '<span class="status-tag approved"><re-icon icon="check-circle"></re-icon> Marked (' + t.todayPeriodsMarked + ')</span>'
      : '<span class="status-tag pending"><re-icon icon="hourglass"></re-icon> Pending</span>';

    return '' +
      '<tr>' +
        '<td><strong>' + escapeHtml(t.employeeNo || '—') + '</strong></td>' +
        '<td><strong>' + escapeHtml(t.fullName || '—') + '</strong></td>' +
        '<td>' + escapeHtml(t.designation || '—') + '</td>' +
        '<td>' + escapeHtml(t.department || '—') + '</td>' +
        '<td>' + specHtml + '</td>' +
        '<td>' + markingTag + '</td>' +
        '<td>' + escapeHtml(t.email || '—') + '</td>' +
      '</tr>';
  }).join('');
}

function filterFacultyTable(q) {
  var query = (q || '').toLowerCase().trim();
  if (!query) {
    renderFacultyTable(cachedFaculty);
    return;
  }
  var filtered = cachedFaculty.filter(function (t) {
    return (t.fullName || '').toLowerCase().includes(query) ||
      (t.employeeNo || '').toLowerCase().includes(query) ||
      (t.designation || '').toLowerCase().includes(query) ||
      (t.department || '').toLowerCase().includes(query);
  });
  renderFacultyTable(filtered);
}

// ── STUDENT DIRECTORY
var _stuFilter = {
  search: '',
  entryType: '',
  residency: '',
  gender: '',
  page: 1,
  limit: 50,
  sortBy: 'registerNo',
  sortOrder: 'asc'
};
var _stuTotal = 0;
var _stuTotalPages = 1;
var _stuSearchDebounce = null;

function loadStudentsData() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('students-tbody', 10, 8);
  var token = getToken();
  var params = new URLSearchParams();
  params.append('_t', String(Date.now()));
  params.append('page', String(_stuFilter.page || 1));
  params.append('limit', String(_stuFilter.limit || 50));
  params.append('sortBy', _stuFilter.sortBy || 'registerNo');
  params.append('sortOrder', _stuFilter.sortOrder || 'asc');

  if (_stuFilter.search) params.append('search', _stuFilter.search);
  if (_stuFilter.entryType) params.append('entryType', _stuFilter.entryType);
  if (_stuFilter.residency) params.append('residency', _stuFilter.residency);
  if (_stuFilter.gender) params.append('gender', _stuFilter.gender);
  if (selectedDeptFilter) params.append('deptId', selectedDeptFilter);

  var url = '/api/controller/students?' + params.toString();

  var tbody = document.getElementById('students-tbody');
  if (tbody) tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(10, 5) : '';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      var items = res.items || (res.data && res.data.items) || (Array.isArray(res) ? res : []);
      _stuTotal = res.total != null ? res.total : items.length;
      _stuTotalPages = res.totalPages != null ? res.totalPages : 1;
      _stuFilter.page = res.page != null ? res.page : 1;

      cachedStudents = items;
      renderStudentsTable(cachedStudents);
      updateStudentPaginationUI();
    })
    .catch(function (err) {
      console.error('[Students Load Error]:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="10" class="text-center" style="color:var(--danger);padding:20px;">Failed to load student records: ' + escapeHtml(err.message) + '</td></tr>';
    });
}

function renderStudentsTable(students) {
  var tbody = document.getElementById('students-tbody');
  if (!tbody) return;

  if (!students || !students.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="text-center" style="padding:36px;color:var(--tmu);"><re-icon icon="users" size="24" style="opacity:0.4;display:block;margin:0 auto 8px;"></re-icon>No student records match the active search or filters.</td></tr>';
    return;
  }

  tbody.innerHTML = students.map(function (s) {
    var pct = s.attendancePct != null ? s.attendancePct : 100;
    var standing = pct >= 75
      ? '<span class="status-tag approved" style="font-weight:700;">' + pct + '%</span>'
      : pct >= 65
        ? '<span class="status-tag pending" style="font-weight:700;">' + pct + '%</span>'
        : '<span class="status-tag rejected" style="font-weight:700;">' + pct + '%</span>';

    var entryBadge = (s.entryType === 'lateral' || s.admissionType === 'Lateral Entry')
      ? '<span class="badge" style="background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;font-size:11px;padding:2px 7px;border-radius:4px;">Lateral</span>'
      : '<span class="badge" style="background:#f1f5f9;color:#475569;font-size:11px;padding:2px 7px;border-radius:4px;">Regular</span>';

    var residencyBadge = (s.residency === 'hostel')
      ? '<span class="badge" style="background:#fdf4ff;color:#86198f;border:1px solid #f5d0fe;font-size:11px;padding:2px 7px;border-radius:4px;"><re-icon icon="home" size="10"></re-icon> Hostel</span>'
      : '<span class="badge" style="background:#f0fdf4;color:#166534;border:1px solid #bbf7d0;font-size:11px;padding:2px 7px;border-radius:4px;"><re-icon icon="bus" size="10"></re-icon> Day</span>';

    var regNo = s.registerNo || s.rollNumber || '—';
    var classSec = (s.class || '—') + (s.section && s.section !== '—' ? (' - ' + s.section) : '');

    return '<tr>' +
      '<td class="sticky-col"><strong>' + escapeHtml(regNo) + '</strong></td>' +
      '<td><div style="font-weight:600;color:var(--td);">' + escapeHtml(s.fullName || '—') + '</div></td>' +
      '<td>' + escapeHtml(classSec) + '</td>' +
      '<td>' + escapeHtml(s.department || '—') + '</td>' +
      '<td>' + entryBadge + '</td>' +
      '<td>' + residencyBadge + '</td>' +
      '<td>' + escapeHtml(s.gender || '—') + '</td>' +
      '<td>' + (s.classesAttended || 0) + ' / ' + (s.classesHeld || 0) + '</td>' +
      '<td>' + standing + '</td>' +
      '<td style="text-align:right;">' +
        '<button type="button" class="btn btn-sm btn-sec" onclick="openStudentRecordModal(\'' + escapeHtml(s.trackId || s._id) + '\')" style="font-size:11.5px;padding:4px 9px;">' +
          '<re-icon icon="file-text" size="11"></re-icon> Record' +
        '</button>' +
      '</td>' +
    '</tr>';
  }).join('');
}

function updateStudentPaginationUI() {
  var info = document.getElementById('stu-pagination-info');
  var prevBtn = document.getElementById('stu-prev-btn');
  var nextBtn = document.getElementById('stu-next-btn');
  var indicator = document.getElementById('stu-page-indicator');

  var start = _stuTotal > 0 ? ((_stuFilter.page - 1) * _stuFilter.limit + 1) : 0;
  var end = Math.min(_stuFilter.page * _stuFilter.limit, _stuTotal);

  if (info) info.textContent = 'Showing ' + start + ' to ' + end + ' of ' + _stuTotal + ' students';
  if (indicator) indicator.textContent = 'Page ' + _stuFilter.page + ' of ' + (_stuTotalPages || 1);

  if (prevBtn) prevBtn.disabled = _stuFilter.page <= 1;
  if (nextBtn) nextBtn.disabled = _stuFilter.page >= _stuTotalPages;
}

function changeStudentPage(delta) {
  var newPage = _stuFilter.page + delta;
  if (newPage >= 1 && newPage <= _stuTotalPages) {
    _stuFilter.page = newPage;
    loadStudentsData();
  }
}

function onStudentSearchInput(val) {
  clearTimeout(_stuSearchDebounce);
  _stuSearchDebounce = setTimeout(function () {
    _stuFilter.search = (val || '').trim();
    _stuFilter.page = 1;
    loadStudentsData();
  }, 300);
}

function onStudentFilterChange(field, val) {
  _stuFilter[field] = val || '';
  _stuFilter.page = 1;
  loadStudentsData();
}

function onStudentSortChange(val) {
  if (!val) return;
  var parts = val.split(':');
  _stuFilter.sortBy = parts[0] || 'registerNo';
  _stuFilter.sortOrder = parts[1] || 'asc';
  _stuFilter.page = 1;
  loadStudentsData();
}

function resetStudentFilters() {
  _stuFilter = {
    search: '',
    entryType: '',
    residency: '',
    gender: '',
    page: 1,
    limit: 50,
    sortBy: 'registerNo',
    sortOrder: 'asc'
  };
  var sInput = document.getElementById('student-search-input');
  if (sInput) sInput.value = '';
  var fEntry = document.getElementById('stu-filter-entry');
  if (fEntry) fEntry.value = '';
  var fRes = document.getElementById('stu-filter-residency');
  if (fRes) fRes.value = '';
  var fGen = document.getElementById('stu-filter-gender');
  if (fGen) fGen.value = '';
  var fSort = document.getElementById('stu-filter-sort');
  if (fSort) fSort.value = 'registerNo:asc';

  loadStudentsData();
}

function filterStudentsTable(q) {
  onStudentSearchInput(q);
}

// ── PERIOD RECORDS & TEACHING NOTES ──
var cachedPeriodRecords = [];

function loadPeriodRecords() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('records-tbody', 7, 6);
  var token = getToken();
  var dateStr = document.getElementById('records-date-picker')?.value || todayIST();
  var url = '/api/controller/records?date=' + encodeURIComponent(dateStr);
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('records-tbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="text-center">Auditing period records…</td></tr>';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (records) {
      cachedPeriodRecords = Array.isArray(records) ? records : [];
      renderPeriodRecordsTable(cachedPeriodRecords, dateStr);
    })
    .catch(function (err) {
      console.error('[Period Records Error]:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="text-center" style="color:#ef4444;">Failed to load period records.</td></tr>';
    });
}

function renderPeriodRecordsTable(records, dateStr) {
  var tbody = document.getElementById('records-tbody');
  if (!tbody) return;

  if (!records || !records.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center">No teaching records logged for ' + (dateStr || 'selected filter') + '.</td></tr>';
    return;
  }

  tbody.innerHTML = records.map(function (rec) {
    var timeStr = rec.markedAt ? new Date(rec.markedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
    var topicDisplay = rec.topic && rec.topic !== '—' ? '<strong>' + rec.topic + '</strong>' : '<span style="color:#94a3b8;font-style:italic;">No topic entered</span>';
    var notesDisplay = rec.notes && rec.notes !== '—' ? rec.notes : '<span style="color:#94a3b8;font-style:italic;">—</span>';
    var periodsStr = Array.isArray(rec.periodNumbers) && rec.periodNumbers.length ? rec.periodNumbers.join(', ') : (rec.periodNumber || '1');
    return '' +
      '<tr>' +
        '<td><strong>' + escapeHtml(rec.className + (rec.section && rec.section !== '—' ? ' (' + rec.section + ')' : '')) + '</strong></td>' +
        '<td>Period ' + periodsStr + '</td>' +
        '<td><span class="chip chip-blue">' + rec.subjectTrackId + '</span></td>' +
        '<td>' + rec.markedBy + '</td>' +
        '<td>' + topicDisplay + '</td>' +
        '<td style="color:#475569;">' + notesDisplay + '</td>' +
        '<td><span class="status-tag approved">' + rec.presentCount + ' / ' + rec.totalCount + '</span></td>' +
        '<td style="color:#64748b;font-size:12px;">' + timeStr + '</td>' +
      '</tr>';
  }).join('');
}

function filterPeriodRecords(q) {
  var query = (q || '').toLowerCase().trim();
  if (!query) {
    renderPeriodRecordsTable(cachedPeriodRecords);
    return;
  }
  var filtered = cachedPeriodRecords.filter(function (rec) {
    return (rec.topic && rec.topic.toLowerCase().includes(query)) ||
      (rec.notes && rec.notes.toLowerCase().includes(query)) ||
      (rec.className && rec.className.toLowerCase().includes(query)) ||
      (rec.markedBy && rec.markedBy.toLowerCase().includes(query)) ||
      (rec.subjectTrackId && String(rec.subjectTrackId).toLowerCase().includes(query));
  });
  renderPeriodRecordsTable(filtered);
}

function changeRecordsDate(delta) {
  var picker = document.getElementById('records-date-picker');
  if (!picker) return;
  var current = picker.value ? new Date(picker.value) : new Date();
  current.setDate(current.getDate() + delta);
  picker.value = todayIST(current);
  loadPeriodRecords();
}

// ── DEFAULTERS REPORT & BULK MEET ME ACTION ───
var _activeDefaulterBand = 'all';

function loadDefaultersData(band) {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('defaulters-tbody', 7, 6);
  if (band) _activeDefaulterBand = band;
  var token = getToken();
  var url = '/api/controller/defaulters?band=' + encodeURIComponent(_activeDefaulterBand) + '&_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('defaulters-tbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="11" class="text-center"><div class="spin" style="margin:0 auto 10px;"></div>Calculating defaulter students…</td></tr>';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      cachedDefaulters = data.defaulters || [];
      var badge = document.getElementById('defaulter-count-badge');
      if (badge) badge.textContent = (data.totalDefaulters != null ? data.totalDefaulters : cachedDefaulters.length) + ' Defaulters Found';

      var bAll = document.getElementById('count-def-all');
      if (bAll) bAll.textContent = data.totalDefaulters != null ? data.totalDefaulters : cachedDefaulters.length;
      var bCond = document.getElementById('count-def-cond');
      if (bCond) bCond.textContent = data.condonationCount != null ? data.condonationCount : 0;
      var bCrit = document.getElementById('count-def-crit');
      if (bCrit) bCrit.textContent = data.criticalCount != null ? data.criticalCount : 0;

      var threshLbl = document.getElementById('defaulter-threshold-lbl');
      if (threshLbl) threshLbl.textContent = '< ' + (data.threshold || 75) + '%';

      if (!cachedDefaulters.length) {
        tbody.innerHTML = '<tr><td colspan="11" class="text-center">No students in this band below minimum attendance threshold! <re-icon icon="confetti"></re-icon></td></tr>';
        return;
      }

      tbody.innerHTML = cachedDefaulters.map(function (d) {
        var shortfall = Math.max(0, Math.round(((d.threshold || 75) - d.pct) * 10) / 10) + '%';
        var bandBadge = d.band === 'condonation'
          ? '<span class="status-tag pending" style="background:#fffbeb;color:#d97706;">Condonation (65-75%)</span>'
          : '<span class="status-tag rejected" style="background:#fef2f2;color:#dc2626;">Critical (&lt;65%)</span>';
        var classesNeededStr = d.classesNeeded != null ? (d.classesNeeded + ' classes') : '—';

        return '<tr>' +
          '<td><input type="checkbox" class="defaulter-item-check" data-trackid="' + escapeHtml(d.studentTrackId) + '" checked></td>' +
          '<td><strong>' + escapeHtml(d.regNo || '—') + '</strong></td>' +
          '<td><strong>' + escapeHtml(d.name || 'Student') + '</strong></td>' +
          '<td>' + escapeHtml(d.className || '') + ' - ' + escapeHtml(d.section || '') + '</td>' +
          '<td>' + escapeHtml(d.deptName || '') + '</td>' +
          '<td>' + (d.classesHeld || 0) + '</td>' +
          '<td>' + (d.classesAttended || 0) + '</td>' +
          '<td><strong style="color:#ef4444;">' + d.pct + '%</strong></td>' +
          '<td>' + bandBadge + '</td>' +
          '<td><span class="chip chip-red">' + classesNeededStr + '</span></td>' +
          '<td><button class="btn btn-sm btn-sec" onclick="openStudentRecordModal(\'' + escapeHtml(d.studentTrackId) + '\')"><re-icon icon="search" size="12"></re-icon> Profile</button></td>' +
        '</tr>';
      }).join('');
    })
    .catch(function (err) {
      console.error('[Defaulters Error]:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="11" class="text-center" style="color:#ef4444;">Failed to load defaulters: ' + escapeHtml(err.message) + '</td></tr>';
    });
}

function filterDefaulterBand(band) {
  _activeDefaulterBand = band || 'all';
  var tabs = ['all', 'condonation', 'critical'];
  tabs.forEach(function (t) {
    var el = document.getElementById(t === 'all' ? 'tab-def-all' : t === 'condonation' ? 'tab-def-condonation' : 'tab-def-critical');
    if (el) {
      if (t === _activeDefaulterBand) el.classList.add('act');
      else el.classList.remove('act');
    }
  });
  loadDefaultersData(_activeDefaulterBand);
}

async function _triggerControllerCsvExport(apiPath, reportType, fileName) {
  try {
    if (window.MusterExport && typeof window.MusterExport.trigger === 'function' && typeof window.MusterExport.blobToBase64 === 'function') {
      var token = (typeof getToken === 'function' ? getToken() : '') || '';
      var res = await fetch('/api' + apiPath, {
        credentials: 'include',
        headers: token ? { 'Authorization': 'Bearer ' + token } : {}
      });
      if (!res.ok) throw new Error('Export failed (HTTP ' + res.status + ')');
      var blob = await res.blob();
      var base64 = await window.MusterExport.blobToBase64(blob);
      await window.MusterExport.trigger({
        reportType: reportType,
        format: 'csv',
        sourcePortal: 'controller',
        sourcePage: window.location.pathname,
        payloadSnapshot: { base64: base64, fileName: fileName }
      });
      return;
    }
    await apiDownload(apiPath, fileName);
  } catch (err) {
    if (typeof dbToast === 'function') dbToast(err && err.message ? err.message : 'Export failed', 'error');
  }
}

function exportDefaultersCsv() {
  _triggerControllerCsvExport('/controller/export/defaulters.csv', 'controller-defaulters', 'defaulters.csv');
}

function toggleSelectAllDefaulters(master) {
  var checks = document.querySelectorAll('.defaulter-item-check');
  checks.forEach(function (c) { c.checked = master.checked; });
}

function openMeetDefaultersModal() {
  if (controllerContext?.role === 'principal') {
    dbToast('Student attendance warning notices must be issued by the respective Department HoD or Class Advisor.', 'warning');
    return;
  }
  var checked = document.querySelectorAll('.defaulter-item-check:checked');
  if (!checked.length) {
    dbToast('Please select at least one defaulter student.');
    return;
  }
  var countEl = document.getElementById('modal-selected-count');
  if (countEl) countEl.textContent = checked.length;

  var modal = document.getElementById('meet-modal');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }
}

function closeMeetDefaultersModal() {
  var modal = document.getElementById('meet-modal');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
  var note = document.getElementById('meet-custom-note');
  if (note) note.value = '';
}

function confirmSendMeetNotice() {
  var checked = document.querySelectorAll('.defaulter-item-check:checked');
  var trackIds = Array.from(checked).map(function (c) { return c.getAttribute('data-trackid'); });
  var note = document.getElementById('meet-custom-note')?.value || '';

  var token = getToken();
  var btn = document.querySelector('[onclick*="confirmSendMeetNotice"]');
  withBtn(btn, {
    busy: 'Dispatching…',
    done: 'Dispatched',
    doneMs: 700,
    onDone: function () { closeMeetDefaultersModal(); }
  }, function () {
    return fetch('/api/controller/defaulters/meet', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify({
        studentTrackIds: trackIds,
        customNote: note
      })
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res.error) throw new Error(res.error);
        return res;
      });
  }).catch(function (err) {
    console.error('[Meet Notice Error]:', err);
    if (typeof dbToast === 'function') dbToast('We couldn’t send the notices just now', 'error', err);
  });
}

// ── ATTENDANCE REPORTS & CSV EXPORT ───
function switchReportTab(tab) {
  window._activeReportTab = tab;
  var tabs = ['daily', 'punctuality', 'heatmap', 'monthly', 'semester'];
  tabs.forEach(function (t) {
    var btn = document.getElementById(t === 'daily' ? 'tab-btn-daily-rpt' : t === 'punctuality' ? 'tab-btn-punct-rpt' : t === 'heatmap' ? 'tab-btn-heat-rpt' : t === 'monthly' ? 'tab-btn-monthly-rpt' : 'tab-btn-sem-rpt');
    var sec = document.getElementById(t === 'daily' ? 'rpt-daily-sec' : t === 'punctuality' ? 'rpt-punct-sec' : t === 'heatmap' ? 'rpt-heat-sec' : t === 'monthly' ? 'rpt-monthly-sec' : 'rpt-semester-sec');
    if (btn) {
      if (t === tab) btn.classList.add('act');
      else btn.classList.remove('act');
    }
    if (sec) {
      sec.style.display = (t === tab ? 'block' : 'none');
    }
  });

  if (tab === 'daily') loadDailyReport();
  else if (tab === 'punctuality') loadPunctualityReport();
  else if (tab === 'heatmap') loadHeatmapReport();
  else if (tab === 'monthly') loadMonthlyReport();
  else if (tab === 'semester') loadSemesterReport();
}

function loadDailyReport() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('daily-rpt-tbody', 6, 6);
  var token = getToken();
  var dateStr = document.getElementById('rpt-daily-picker')?.value || todayIST();
  var url = '/api/controller/reports/daily?date=' + encodeURIComponent(dateStr);
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('daily-rpt-tbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="text-center"><div class="spin" style="margin:0 auto 10px;"></div>Generating operations roll-up…</td></tr>';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var s = data.summary || {};
      var setVal = function(id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
      setVal('dr-scheduled', s.totalScheduled || 0);
      setVal('dr-held', s.held || 0);
      setVal('dr-ontime', (s.onTimeRate || 0) + '%');
      setVal('dr-late', s.markedLate || 0);
      setVal('dr-overdue', s.overdue || 0);
      setVal('dr-presence', (s.averagePresence || 0) + '%');

      var insightsBox = document.getElementById('dr-insights-box');
      if (insightsBox) {
        if (Array.isArray(data.insights) && data.insights.length) {
          insightsBox.style.display = 'block';
          insightsBox.innerHTML = '<strong>Operational Insights:</strong><ul style="margin:4px 0 0 16px;padding:0;">' +
            data.insights.map(function(ins) { return '<li>' + escapeHtml(ins) + '</li>'; }).join('') + '</ul>';
        } else {
          insightsBox.style.display = 'none';
        }
      }

      var rows = data.sectionsBreakdown || [];
      if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center">No session data recorded for ' + dateStr + '.</td></tr>';
        return;
      }

      tbody.innerHTML = rows.map(function (row) {
        return '<tr>' +
          '<td><strong>' + escapeHtml(row.className) + '</strong></td>' +
          '<td>' + (row.scheduled || 0) + '</td>' +
          '<td><span style="color:#059669;font-weight:700;">' + (row.held || 0) + '</span></td>' +
          '<td><span style="color:#2563eb;font-weight:700;">' + (row.onTime || 0) + ' (' + (row.onTimePct || 0) + '%)</span></td>' +
          '<td><span style="color:#d97706;font-weight:700;">' + (row.late || 0) + '</span></td>' +
          '<td><strong>' + (row.presencePct || 0) + '%</strong></td>' +
        '</tr>';
      }).join('');
    })
    .catch(function (err) {
      console.error('[Daily Report Error]:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="text-center" style="color:#ef4444;">Failed to load daily report: ' + escapeHtml(err.message) + '</td></tr>';
    });
}

function exportDailyReportCsv() {
  _triggerControllerCsvExport('/controller/reports/export/daily', 'controller-daily-report', 'daily-report.csv');
}

function loadPunctualityReport() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('punct-rpt-tbody', 6, 6);
  var token = getToken();
  var url = '/api/controller/reports/punctuality?_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('punct-rpt-tbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="text-center"><div class="spin" style="margin:0 auto 10px;"></div>Auditing faculty punctuality…</td></tr>';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var teachers = data.teachers || [];
      if (!teachers.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="text-center">No faculty teaching data available.</td></tr>';
        return;
      }

      tbody.innerHTML = teachers.map(function (t) {
        var onTimeColor = t.onTimeRate >= 85 ? '#059669' : t.onTimeRate >= 70 ? '#d97706' : '#dc2626';
        return '<tr>' +
          '<td><strong>' + escapeHtml(t.name) + '</strong></td>' +
          '<td>' + escapeHtml(t.deptCode || '—') + '</td>' +
          '<td>' + (t.totalAssigned || 0) + '</td>' +
          '<td>' + (t.totalConducted || 0) + '</td>' +
          '<td>' + (t.tapRate || 0) + '%</td>' +
          '<td><strong style="color:' + onTimeColor + ';">' + (t.onTimeRate || 0) + '%</strong></td>' +
          '<td>' + (t.medianMinutes != null ? (t.medianMinutes + ' mins') : '—') + '</td>' +
          '<td>' + (t.substitutionsConducted || 0) + '</td>' +
        '</tr>';
      }).join('');
    })
    .catch(function (err) {
      console.error('[Punctuality Report Error]:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="text-center" style="color:#ef4444;">Failed to load punctuality: ' + escapeHtml(err.message) + '</td></tr>';
    });
}

function exportPunctualityCsv() {
  _triggerControllerCsvExport('/controller/reports/export/punctuality', 'controller-punctuality-report', 'punctuality-report.csv');
}

function loadHeatmapReport() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('heatmap-grid-tbody', 8, 6);
  var token = getToken();
  var url = '/api/controller/reports/heatmap?_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('heatmap-grid-tbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="9" class="text-center"><div class="spin" style="margin:0 auto 10px;"></div>Building presence heatmap…</td></tr>';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var heatmap = data.heatmap || {};
      var days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

      tbody.innerHTML = days.map(function (d) {
        var daySlots = heatmap[d] || {};
        var cellsHtml = [];
        for (var p = 1; p <= 8; p++) {
          var pct = daySlots['P' + p];
          var cellContent = '—';
          var bg = '#f8fafc';
          var col = '#94a3b8';

          if (pct != null) {
            cellContent = pct + '%';
            if (pct >= 85) { bg = '#ecfdf5'; col = '#059669'; }
            else if (pct >= 75) { bg = '#f0fdf4'; col = '#16a34a'; }
            else if (pct >= 65) { bg = '#fffbeb'; col = '#d97706'; }
            else { bg = '#fef2f2'; col = '#dc2626'; }
          }

          cellsHtml.push('<td style="background:' + bg + ';color:' + col + ';font-weight:700;text-align:center;padding:10px 8px;border:1px solid #e2e8f0;font-size:12px;">' + cellContent + '</td>');
        }

        return '<tr><td style="font-weight:700;color:var(--td);border:1px solid #e2e8f0;padding:10px 12px;">' + d + '</td>' + cellsHtml.join('') + '</tr>';
      }).join('');
    })
    .catch(function (err) {
      console.error('[Heatmap Error]:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="9" class="text-center" style="color:#ef4444;">Failed to build heatmap: ' + escapeHtml(err.message) + '</td></tr>';
    });
}

function loadMonthlyReport() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('monthly-rpt-tbody', 6, 6);
  var token = getToken();
  var monthStr = document.getElementById('rpt-month-picker')?.value || todayIST().slice(0, 7);
  var url = '/api/controller/reports/monthly?month=' + encodeURIComponent(monthStr);
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('monthly-rpt-tbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="text-center">Generating monthly report…</td></tr>';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      cachedMonthlyReport = data.report || [];
      if (!cachedMonthlyReport.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="text-center">No attendance data found for ' + monthStr + '.</td></tr>';
        return;
      }

      tbody.innerHTML = cachedMonthlyReport.map(function (row) {
        return '' +
          '<tr>' +
            '<td><strong>' + escapeHtml(row.className + ' - ' + row.section) + '</strong></td>' +
            '<td>' + escapeHtml(row.deptName) + '</td>' +
            '<td>Yr ' + row.year + ' / Sem ' + row.sem + '</td>' +
            '<td>' + row.daysConducted + ' days</td>' +
            '<td><span style="color:#10b981;font-weight:700;">' + row.totalPresent + '</span></td>' +
            '<td><span style="color:#ef4444;font-weight:700;">' + row.totalAbsent + '</span></td>' +
            '<td><strong>' + row.pct + '%</strong></td>' +
          '</tr>';
      }).join('');
    })
    .catch(function (err) {
      console.error('[Monthly Report Error]:', err);
    });
}

function loadSemesterReport() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('sem-rpt-tbody', 6, 6);
  var token = getToken();
  var sem = document.getElementById('rpt-sem-select')?.value || '1';
  var url = '/api/controller/reports/semester?sem=' + encodeURIComponent(sem);
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('sem-rpt-tbody');
  if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="text-center">Generating semester report…</td></tr>';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      cachedSemReport = Array.isArray(data) ? data : [];
      if (!cachedSemReport.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="text-center">No subject records found for Semester ' + sem + '.</td></tr>';
        return;
      }

      tbody.innerHTML = cachedSemReport.map(function (row) {
        return '' +
          '<tr>' +
            '<td><span class="chip chip-blue">' + row.code + '</span></td>' +
            '<td><strong>' + escapeHtml(row.name) + '</strong></td>' +
            '<td>' + row.deptCode + '</td>' +
            '<td>Sem ' + row.sem + '</td>' +
            '<td>' + row.classesHeld + '</td>' +
            '<td>' + row.classesAttended + '</td>' +
            '<td><strong>' + row.pct + '%</strong></td>' +
          '</tr>';
      }).join('');
    })
    .catch(function (err) {
      console.error('[Semester Report Error]:', err);
    });
}

function exportReportToCsv() {
  var isMonthly = document.getElementById('rpt-monthly-sec')?.style.display !== 'none';
  var isDaily = document.getElementById('rpt-daily-sec')?.style.display !== 'none';
  var isPunct = document.getElementById('rpt-punct-sec')?.style.display !== 'none';

  if (isDaily) {
    exportDailyReportCsv();
    return;
  }
  if (isPunct) {
    exportPunctualityCsv();
    return;
  }

  var csvRows = [];

  if (isMonthly) {
    if (!cachedMonthlyReport.length) {
      dbToast('No monthly report data to export.');
      return;
    }
    csvRows.push(['Class', 'Department', 'Year', 'Semester', 'Days Conducted', 'Present Count', 'Absent Count', 'Attendance %']);
    cachedMonthlyReport.forEach(function (r) {
      csvRows.push([r.className + ' - ' + r.section, r.deptName, r.year, r.sem, r.daysConducted, r.totalPresent, r.totalAbsent, r.pct + '%']);
    });
  } else {
    if (!cachedSemReport.length) {
      dbToast('No semester report data to export.');
      return;
    }
    csvRows.push(['Subject Code', 'Subject Name', 'Department', 'Semester', 'Classes Held', 'Classes Attended', 'Attendance %']);
    cachedSemReport.forEach(function (r) {
      csvRows.push([r.code, r.name, r.deptCode, r.sem, r.classesHeld, r.classesAttended, r.pct + '%']);
    });
  }

  var csvContent = 'data:text/csv;charset=utf-8,' + csvRows.map(function (e) { return e.join(','); }).join('\n');
  var encodedUri = encodeURI(csvContent);
  var link = document.createElement('a');
  link.setAttribute('href', encodedUri);
  link.setAttribute('download', (isMonthly ? 'monthly_attendance_report' : 'semester_attendance_report') + '.csv');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  dbToast('Exported report to CSV!');
}

// ── BROADCAST HUB
function syncControllerBroadcastTypeUI() {
  var cat = document.getElementById('bc-category')?.value || 'announcement';
  var endsWrap = document.getElementById('ctrl-bc-ends-wrap');
  var emgWrap = document.getElementById('ctrl-bc-emergency-wrap');
  var emgChk = document.getElementById('bc-emergency');
  var isPrincipal = Boolean(
    window.controllerCtx?.role === 'principal' ||
    window.Guard?.access?.flags?.isPrincipal ||
    window.Guard?.access?.flags?.isSudo
  );
  if (endsWrap) endsWrap.style.display = cat === 'reminder' ? 'block' : 'none';
  if (emgWrap) emgWrap.style.display = (cat === 'alert' && isPrincipal) ? 'block' : 'none';
  if (emgChk && !(cat === 'alert' && isPrincipal)) emgChk.checked = false;
}

function handleSendBroadcast(e) {
  e.preventDefault();
  var msg = document.getElementById('bc-msg')?.value || '';
  var category = document.getElementById('bc-category')?.value || 'announcement';
  var statusTier = document.getElementById('bc-status')?.value || '';
  var emergency = Boolean(category === 'alert' && document.getElementById('bc-emergency')?.checked);
  var endsAtRaw = document.getElementById('bc-ends-at')?.value || '';
  var endsAt = endsAtRaw ? new Date(endsAtRaw).toISOString() : null;
  var level = document.getElementById('bc-level')?.value || 'info';
  var target = document.getElementById('bc-target')?.value || 'all';

  var payload = {
    message: msg,
    category: category,
    level: level,
    emergency: emergency,
    targetRoles: target === 'all' ? ['all'] : [target]
  };
  if (statusTier) payload.statusTier = statusTier;
  if (endsAt && category === 'reminder') payload.endsAt = endsAt;

  var token = getToken();
  var btn = (e && e.target && e.target.querySelector)
    ? e.target.querySelector('button[type="submit"]')
    : null;
  var runSend = function () {
    return fetch('/api/controller/broadcast', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify(payload)
    })
      .then(function (r) {
        return r.json().then(function (res) {
          if (!r.ok || res.error) throw new Error(res.error || 'Broadcast failed');
          return res;
        });
      })
      .then(function (res) {
        var msgBox = document.getElementById('bc-msg');
        if (msgBox) msgBox.value = '';
        loadBroadcastHistory();
        return res;
      });
  };
  (typeof withBtn === 'function' ? withBtn(btn, { busy: 'Sending…', done: 'Sent' }, runSend) : runSend())
    .catch(function (err) {
      console.error('[Broadcast Error]:', err);
      if (typeof dbToast === 'function') dbToast('Unable to send the announcement right now', 'error', err);
    });
}

function loadBroadcastHistory() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.list('broadcast-history-list', 5);
  var token = getToken();
  fetch('/api/controller/broadcast/history?_t=' + Date.now(), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
    .then(function (r) { return r.json(); })
    .then(function (history) {
      var list = document.getElementById('broadcast-history-list');
      if (!list) return;

      if (!history || !history.length) {
        list.innerHTML = '<div class="text-center" style="padding:20px;color:var(--tmu);">No past broadcasts found.</div>';
        return;
      }

      list.innerHTML = history.map(function (b) {
        var dateStr = b.dispatchedAt ? new Date(b.dispatchedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
        var tagBadge = b.tag === 'principal'
          ? '<span class="chip chip-blue">Principal</span>'
          : (b.tag === 'coordinator' ? '<span class="chip chip-green">TT Coord</span>' : '<span class="chip chip-yellow">HOD</span>');
        var isEmg = Boolean(b.emergency && b.category === 'alert');
        var bMeta = (typeof MusterBroadcast !== 'undefined')
          ? MusterBroadcast.getMeta(b.category, b.level, isEmg)
          : { key: b.category || 'announcement', badge: isEmg ? 'EMERGENCY' : 'ANNOUNCEMENT', icon: isEmg ? 'siren' : 'bullhorn', defaultStatus: 'normal' };
        var stTier = b.statusTier || bMeta.defaultStatus || 'normal';
        var catBadge = '<span class="muster-bc-chip" data-bc-type="' + escapeHtml(bMeta.key) + '" data-bc-emergency="' + (isEmg ? 'true' : 'false') + '"><re-icon icon="' + bMeta.icon + '" size="11"></re-icon> ' + escapeHtml(bMeta.badge) + '</span>';
        var stBadge = '<span class="muster-bc-status" data-bc-status="' + escapeHtml(stTier) + '">' + escapeHtml(stTier.toUpperCase()) + '</span>';
        var sentStr = (typeof b.sentCount === 'number' && b.sentCount > 0) ? (' · ' + b.sentCount + ' notified') : '';

        return '' +
          '<div class="muster-bc-card" data-bc-type="' + escapeHtml(bMeta.key) + '" data-bc-emergency="' + (isEmg ? 'true' : 'false') + '">' +
            '<div class="muster-bc-card-head">' +
              '<div class="muster-bc-card-tags">' + tagBadge + catBadge + stBadge + '<strong style="font-size:12.5px;color:var(--td);margin-left:4px;">' + escapeHtml(b.dispatchedBy?.name || 'Controller') + '</strong></div>' +
              '<span class="muster-bc-meta">' + dateStr + escapeHtml(sentStr) + '</span>' +
            '</div>' +
            '<div class="muster-bc-card-msg">' + escapeHtml(b.message || '') + '</div>' +
          '</div>';
      }).join('');
    })
    .catch(function (err) {
      console.error('[Broadcast History Error]:', err);
    });
}

// ── ACADEMIC CALENDAR ───
function loadAcademicCalendar() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('calendar-tbody', 4, 6);
  var token = getToken();
  var tbody = document.getElementById('calendar-tbody');
  if (tbody) tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(6, 5) : '';

  fetch('/api/controller/calendar?_t=' + Date.now(), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
    .then(function (r) { return r.json(); })
    .then(function (events) {
      if (!events || !events.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center">No academic events registered in calendar.</td></tr>';
        return;
      }

      tbody.innerHTML = events.map(function (ev) {
        var dateStr = ev.date ? new Date(ev.date).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
        var dayName = ev.date ? new Date(ev.date).toLocaleDateString([], { weekday: 'long' }) : '—';
        var isWorking = ev.isWorkingDay !== false;
        var statusTag = isWorking
          ? '<span class="status-tag approved">Working Day</span>'
          : '<span class="status-tag rejected">Holiday / Off</span>';

        return '' +
          '<tr>' +
            '<td><strong>' + dateStr + '</strong></td>' +
            '<td>' + dayName + '</td>' +
            '<td>Day Order ' + (ev.dayOrder || '—') + '</td>' +
            '<td><span class="chip chip-blue">' + (ev.type || 'Academic') + '</span></td>' +
            '<td>' + (ev.description || ev.title || 'Regular Schedule') + '</td>' +
            '<td>' + statusTag + '</td>' +
          '</tr>';
      }).join('');
    })
    .catch(function (err) {
      console.error('[Calendar Error]:', err);
    });
}

// ── TIMETABLE VIEW ──
function loadTimetableClasses() {
  var token = getToken();
  var url = '/api/controller/timetable?_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (timetables) {
      cachedTimetables = Array.isArray(timetables) ? timetables : [];
      var select = document.getElementById('tt-class-select');
      if (!select) return;

      if (!cachedTimetables.length) {
        select.innerHTML = '<option value="">No timetables found</option>';
        return;
      }

      select.innerHTML = '<option value="">Select Class Section…</option>' +
        cachedTimetables.map(function (tt, i) {
          return '<option value="' + i + '">' + (tt.className || 'Class ' + (i + 1)) + '</option>';
        }).join('');

      // Auto-select first if available
      if (cachedTimetables.length) {
        select.value = '0';
        renderClassTimetable('0');
      }
    })
    .catch(function (err) {
      console.error('[Timetable Load Error]:', err);
    });
}

function renderClassTimetable(idxStr) {
  var tbody = document.getElementById('timetable-display-tbody');
  if (!tbody) return;

  var idx = parseInt(idxStr, 10);
  if (isNaN(idx) || !cachedTimetables[idx]) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center">Select a class section from dropdown to view schedule.</td></tr>';
    return;
  }

  var tt = cachedTimetables[idx];
  var title = document.getElementById('tt-view-title');
  if (title) title.textContent = 'Master Timetable: ' + (tt.className || 'Selected Class');

  var days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var schedule = tt.schedule || tt.days || {};

  tbody.innerHTML = days.map(function (day) {
    var daySlots = schedule[day.toLowerCase()] || schedule[day] || [];
    var slotsHtml = [];

    for (var p = 1; p <= 7; p++) {
      var slot = daySlots.find(function (s) { return s.periodNumber === p || s.period === p; }) || daySlots[p - 1];
      if (slot && (slot.subjectCode || slot.subjectTrackId || slot.subject)) {
        slotsHtml.push('' +
          '<td>' +
            '<div class="tt-slot-card">' +
              '<div class="tt-slot-sub">' + (slot.subjectCode || slot.subjectTrackId || slot.subject) + '</div>' +
              '<div class="tt-slot-fac">' + (slot.teacherName || slot.teacherTrackId || 'Faculty') + '</div>' +
            '</div>' +
          '</td>');
      } else {
        slotsHtml.push('<td style="color:#94a3b8;font-size:11px;">—</td>');
      }
    }

    return '<tr><td><strong>' + day + '</strong></td>' + slotsHtml.join('') + '</tr>';
  }).join('');
}

// ── FACULTY WORKLOAD & SCHEDULE
function loadWorkloadSection() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.cards('ctrl-workload-container', 4);
  if (typeof WorkloadShared === 'undefined') {
    console.warn('[WorkloadShared] Module not loaded');
    return;
  }
  var isPrincipal = isCtrlPrincipal();
  WorkloadShared.init({
    containerId: 'ctrl-workload-container',
    deptSelectId: 'ctrl-workload-dept-select',
    isPrincipal: isPrincipal,
    deptId: isPrincipal ? (selectedDeptFilter || null) : controllerContext.deptId,
    deptName: controllerContext.deptName || controllerContext.deptCode || ''
  });
}

// ── TIMETABLE VERIFICATION & APPROVALS (RETIRED: moved to timetable.html?tab=approvals) ───
function applyCtrlTtVerificationBadge(count) {
  var safeCount = typeof count === 'number' && count > 0 ? count : 0;
  var badge = document.getElementById('sb-tt-verify-badge');
  if (badge) {
    badge.textContent = safeCount;
    badge.style.display = safeCount > 0 ? 'inline-block' : 'none';
  }
  var tabBadge = document.getElementById('tt-verify-tab-badge');
  if (tabBadge) {
    tabBadge.textContent = safeCount;
    tabBadge.style.display = safeCount > 0 ? 'inline-block' : 'none';
  }
}

function updateCtrlTtVerificationBadge(optionalCount) {
  if (typeof optionalCount === 'number') {
    applyCtrlTtVerificationBadge(optionalCount);
    return Promise.resolve(optionalCount);
  }
  if (isCtrlPrincipal()) {
    applyCtrlTtVerificationBadge(0);
    return Promise.resolve(0);
  }
  var token = getToken();
  if (!token) {
    applyCtrlTtVerificationBadge(0);
    return Promise.resolve(0);
  }
  return fetch('/api/timetable/commits/tracker?_t=' + Date.now(), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (res) {
      var commits = (res && Array.isArray(res.data)) ? res.data : [];
      var count = commits.filter(function (c) {
        return c && c.viewer && c.viewer.canApproveOwnRow;
      }).length;
      applyCtrlTtVerificationBadge(count);
      return count;
    })
    .catch(function () {
      applyCtrlTtVerificationBadge(0);
      return 0;
    });
}


// ── APPROVALS INBOX (HOD & EXECUTIVE QUEUE) ─
var _inboxItems = [];
var _inboxFilter = 'all';
var _inboxSort = 'priority'; // 'priority' | 'newest' | 'oldest'
var _selectedInboxId = null;
var _pendingUndoAction = null;
var _undoActionTimer = null;

function loadInboxData() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.list('inbox-items-container', 6);
  var listContainer = document.getElementById('inbox-items-container');
  var detailEmpty = document.getElementById('ctrl-inbox-detail-empty');
  var detailContent = document.getElementById('ctrl-inbox-detail-content');

  if (listContainer) {
    listContainer.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.list(5) : '';
  }

  var token = getToken();
  var sortParam = encodeURIComponent(_inboxSort || 'priority');

  fetch('/api/controller/inbox?sort=' + sortParam + '&_t=' + Date.now(), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    var rawItems = data.items || (Array.isArray(data) ? data : []);

    _inboxItems = rawItems;

    // Count categories
    var counts = {
      all: _inboxItems.length,
      faculty_leave: 0,
      student_leave: 0,
      student_od: 0,
      attendance_unlock: 0,
      unresolved_substitution: 0,
      evidence_overdue: 0,
      role_access: 0,
      timetable_verification: 0,
      escalations: 0
    };

    _inboxItems.forEach(function (i) {
      if (counts[i.type] != null) counts[i.type]++;
      if (i.escalated) counts.escalations++;
    });

    Object.keys(counts).forEach(function (k) {
      var el = document.getElementById('inbox-count-' + k);
      if (el) el.textContent = counts[k];
    });

    var chipEsc = document.getElementById('chip-inbox-escalations');
    if (chipEsc) {
      chipEsc.style.display = (counts.escalations > 0 || isCtrlPrincipal()) ? 'inline-flex' : 'none';
    }

    var sbBadge = document.getElementById('sb-inbox-badge');
    if (sbBadge) {
      sbBadge.textContent = counts.all;
      sbBadge.style.display = counts.all > 0 ? 'inline-block' : 'none';
    }
    var modePendEl = document.getElementById('inbox-mode-pending-count');
    if (modePendEl) modePendEl.textContent = counts.all;

    if (typeof updateCtrlTtVerificationBadge === 'function') {
      updateCtrlTtVerificationBadge(counts.timetable_verification);
    }

    if (typeof updateNeedsAttentionStrip === 'function') {
      updateNeedsAttentionStrip(counts, typeof _lastOverdueCount !== 'undefined' ? _lastOverdueCount : 0);
    }

    renderInboxItems();

    // Auto-select on desktop if items exist
    var filtered = getFilteredInboxItems();
    if (filtered.length > 0) {
      var stillSelected = _selectedInboxId && filtered.find(function (it) { return String(it.id || it._id) === String(_selectedInboxId); });
      if (stillSelected) {
        selectInboxItem(_selectedInboxId);
      } else if (window.innerWidth >= 900) {
        selectInboxItem(filtered[0].id || filtered[0]._id);
      } else {
        clearInboxDetail();
      }
    } else {
      clearInboxDetail();
    }
  })
  .catch(function (err) {
    console.error('[loadInboxData err]:', err);
    if (listContainer) {
      listContainer.innerHTML = '<div style="text-align:center;padding:40px;color:var(--tmu);">Unable to load inbox items right now.</div>';
    }
    if (typeof dbToast === 'function') dbToast('Couldn’t load the approval queue. Give it another try.', 'error');
    clearInboxDetail();
  });
}

function toggleInboxSortOrder() {
  if (_inboxSort === 'priority') _inboxSort = 'newest';
  else if (_inboxSort === 'newest') _inboxSort = 'oldest';
  else _inboxSort = 'priority';

  var label = document.getElementById('inbox-sort-label');
  if (label) {
    label.textContent = _inboxSort === 'priority' ? 'Urgent First' : (_inboxSort === 'newest' ? 'Newest First' : 'Oldest First');
  }
  loadInboxData();
}

// ── CONTROLLER INBOX HISTORY OF APPROVALS ──
var _inboxMode = 'pending';
var _inboxHistoryItems = [];
var _inboxHistoryFilter = 'all';
var _selectedHistoryId = null;

function switchInboxMode(mode) {
  _inboxMode = mode === 'history' ? 'history' : 'pending';
  var btnPend = document.getElementById('btn-inbox-mode-pending');
  var btnHist = document.getElementById('btn-inbox-mode-history');
  var barPend = document.getElementById('inbox-pending-filter-bar');
  var barHist = document.getElementById('inbox-history-filter-bar');

  if (btnPend) { btnPend.classList.toggle('act', _inboxMode === 'pending'); btnPend.setAttribute('aria-selected', String(_inboxMode === 'pending')); }
  if (btnHist) { btnHist.classList.toggle('act', _inboxMode === 'history'); btnHist.setAttribute('aria-selected', String(_inboxMode === 'history')); }
  if (barPend) barPend.style.display = _inboxMode === 'pending' ? '' : 'none';
  if (barHist) barHist.style.display = _inboxMode === 'history' ? '' : 'none';

  clearInboxDetail();
  if (_inboxMode === 'history') {
    loadInboxHistory();
  } else {
    renderInboxItems();
    var filtered = getFilteredInboxItems();
    if (filtered.length > 0 && window.innerWidth >= 900) {
      selectInboxItem(filtered[0].id || filtered[0]._id);
    }
  }
}

function refreshActiveInboxView() {
  if (_inboxMode === 'history') {
    loadInboxHistory();
  } else {
    loadInboxData();
  }
}

function loadInboxHistory() {
  var listContainer = document.getElementById('inbox-items-container');
  if (listContainer) {
    listContainer.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.list(5) : '';
  }
  var token = getToken();
  fetch('/api/controller/inbox/history?limit=150&_t=' + Date.now(), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) {
    if (!r.ok) throw new Error('Failed to load approval history');
    return r.json();
  })
  .then(function (data) {
    _inboxHistoryItems = Array.isArray(data.items) ? data.items : [];
    var counts = data.counts || {};
    var modeHistBadge = document.getElementById('inbox-mode-history-count');
    if (modeHistBadge) modeHistBadge.textContent = _inboxHistoryItems.length;

    ['all', 'student_od', 'student_leave', 'faculty_leave', 'attendance_unlock', 'role_access'].forEach(function (k) {
      var el = document.getElementById('hist-count-' + k);
      if (el) el.textContent = counts[k] != null ? counts[k] : 0;
    });

    if (_inboxMode === 'history') {
      renderInboxHistoryItems();
    }
  })
  .catch(function (err) {
    console.error('[loadInboxHistory err]:', err);
    if (listContainer && _inboxMode === 'history') {
      listContainer.innerHTML = '<div style="text-align:center;padding:40px;color:var(--tmu);">Unable to load approval history right now.</div>';
    }
    if (typeof dbToast === 'function') dbToast('Couldn’t load the history of approvals.', 'error', err);
  });
}

function filterInboxHistory(type, btn) {
  _inboxHistoryFilter = type || 'all';
  document.querySelectorAll('#inbox-history-chips .filter-chip').forEach(function (c) { c.classList.remove('act'); });
  if (btn) btn.classList.add('act');
  renderInboxHistoryItems();
}

function getFilteredInboxHistoryItems() {
  var decEl = document.getElementById('inbox-history-decision-filter');
  var dec = decEl ? decEl.value : 'all';
  var qEl = document.getElementById('inbox-history-search');
  var q = qEl && qEl.value ? qEl.value.trim().toLowerCase() : '';

  return _inboxHistoryItems.filter(function (it) {
    if (_inboxHistoryFilter !== 'all' && it.type !== _inboxHistoryFilter) return false;
    if (dec && dec !== 'all' && it.decision !== dec) return false;
    if (q) {
      var hay = [it.title, it.subtitle, it.requester, it.department, it.decidedBy, it.context && it.context.requestId].filter(Boolean).join(' ').toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });
}

function renderInboxHistoryItems() {
  var container = document.getElementById('inbox-items-container');
  if (!container || _inboxMode !== 'history') return;
  var items = getFilteredInboxHistoryItems();

  if (!items.length) {
    container.innerHTML = '<div class="card" style="text-align:center;padding:44px 20px;color:var(--tmu);font-size:13px;border-radius:14px;">' +
      '<div style="font-size:28px;margin-bottom:8px;"><re-icon icon="history" size="32"></re-icon></div>' +
      '<div style="font-weight:700;font-size:14px;color:var(--td);margin-bottom:4px;">No Approval History Yet</div>' +
      '<div>Completed inbox decisions matching your filters will appear here.</div>' +
    '</div>';
    clearInboxDetail();
    return;
  }

  container.innerHTML = items.map(function (item) {
    var id = String(item.id || item._id);
    var key = item.type + ':' + id;
    var isSelected = String(_selectedHistoryId) === key;
    var decCol = item.decision === 'approved' ? '#166534' : (item.decision === 'returned' ? '#9a3412' : '#991b1b');
    var decBg = item.decision === 'approved' ? '#dcfce7' : (item.decision === 'returned' ? '#ffedd5' : '#fee2e2');
    var dateStr = item.decidedAt ? new Date(item.decidedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

    return '<div class="card ctrl-inbox-item-card ' + (isSelected ? 'act' : '') + '" ' +
      'id="hist-card-' + escapeHtml(key.replace(/[^a-zA-Z0-9_-]/g, '_')) + '" ' +
      'onclick="selectInboxHistoryItem(\'' + escapeHtml(key) + '\')" ' +
      'style="padding:14px 16px;margin-bottom:10px;cursor:pointer;border-radius:12px;border:1px solid ' + (isSelected ? 'var(--gD,#1b4d3e)' : 'var(--br)') + ';' +
      'background:' + (isSelected ? 'rgba(27,77,62,0.05)' : '#fff') + ';border-left:4px solid ' + decCol + ';transition:all .15s ease;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;">' +
        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
          '<span class="badge" style="background:var(--gLt,#e8f3ee);color:var(--gD,#1b4d3e);font-weight:700;padding:2px 8px;border-radius:6px;font-size:10.5px;">' + escapeHtml(item.badge || item.type) + '</span>' +
          '<span class="badge" style="background:' + decBg + ';color:' + decCol + ';font-weight:800;padding:2px 8px;border-radius:999px;font-size:10.5px;">' + escapeHtml(item.statusLabel || item.decision) + '</span>' +
        '</div>' +
        (dateStr ? '<span style="font-size:11px;color:var(--tmu);font-family:monospace;white-space:nowrap;">' + escapeHtml(dateStr) + '</span>' : '') +
      '</div>' +
      '<div style="font-size:13.5px;font-weight:700;color:var(--td);line-height:1.35;margin-bottom:3px;">' + escapeHtml(item.title) + '</div>' +
      '<div style="font-size:12px;color:var(--tmu);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(item.subtitle || '') + '</div>' +
      (item.type === 'student_od' && window.MusterODView && item.context ? ('<div style="margin-top:6px;">' + MusterODView.renderMiniWorkflowPills(item.context) + '</div>') : '') +
    '</div>';
  }).join('');

  var stillSel = _selectedHistoryId && items.find(function (it) { return (it.type + ':' + String(it.id || it._id)) === _selectedHistoryId; });
  if (stillSel) {
    selectInboxHistoryItem(_selectedHistoryId);
  } else if (window.innerWidth >= 900) {
    selectInboxHistoryItem(items[0].type + ':' + String(items[0].id || items[0]._id));
  }
}

function selectInboxHistoryItem(key) {
  _selectedHistoryId = String(key);
  var item = _inboxHistoryItems.find(function (it) { return (it.type + ':' + String(it.id || it._id)) === _selectedHistoryId; });
  if (!item) return;

  document.querySelectorAll('.ctrl-inbox-item-card').forEach(function (card) {
    card.classList.remove('act');
    card.style.background = '#fff';
    card.style.borderColor = 'var(--br)';
  });
  var activeCard = document.getElementById('hist-card-' + key.replace(/[^a-zA-Z0-9_-]/g, '_'));
  if (activeCard) {
    activeCard.classList.add('act');
    activeCard.style.background = 'rgba(27,77,62,0.06)';
    activeCard.style.borderColor = 'var(--gD,#1b4d3e)';
  }

  var detailEmpty = document.getElementById('ctrl-inbox-detail-empty');
  var detailContent = document.getElementById('ctrl-inbox-detail-content');
  if (detailEmpty) detailEmpty.style.display = 'none';
  if (!detailContent) return;
  detailContent.style.display = 'block';

  var decCol = item.decision === 'approved' ? '#166534' : (item.decision === 'returned' ? '#9a3412' : '#991b1b');
  var decBg = item.decision === 'approved' ? '#dcfce7' : (item.decision === 'returned' ? '#ffedd5' : '#fee2e2');
  var decidedStr = item.decidedAt ? new Date(item.decidedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  var ctx = item.context || {};

  var bodyHtml = '';
  if (item.type === 'student_od' && window.MusterODView) {
    bodyHtml = '<div id="hist-od-bundle">' + MusterODView.renderCompleteBundle(ctx, ctx.studentSummary || null, { showStudentHeader: true }) + '</div>';
    // Lazy-fetch live studentSummary if not already present on history item
    if (!ctx.studentSummary && item.id) {
      fetch('/api/od/' + encodeURIComponent(item.id), { headers: { 'Authorization': 'Bearer ' + getToken() } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (res) {
          if (res && res.ok && res.request && _selectedHistoryId === key) {
            ctx.studentSummary = res.studentSummary || null;
            var el = document.getElementById('hist-od-bundle');
            if (el) el.innerHTML = MusterODView.renderCompleteBundle(res.request, res.studentSummary || null, { showStudentHeader: true });
          }
        }).catch(function () {});
    }
  } else if (item.type === 'student_leave') {
    bodyHtml = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Student</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(item.requester) + '</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml([ctx.rollNumber, ctx.className].filter(Boolean).join(' · ')) + '</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Leave Type &amp; Dates</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(ctx.leaveType || 'Leave') + ' (' + escapeHtml(ctx.daysCount || 1) + 'd)</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(ctx.fromDate || '') + ' → ' + escapeHtml(ctx.toDate || '') + '</div></div>' +
    '</div>' +
    '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);margin-bottom:4px;">Reason</div><div style="font-size:13px;color:var(--td);">' + escapeHtml(ctx.reason || '—') + '</div></div>';
  } else if (item.type === 'faculty_leave') {
    bodyHtml = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Faculty</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(item.requester) + '</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(item.department || '') + '</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Duration</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(ctx.leaveType || 'Leave') + ' (' + escapeHtml(ctx.daysCount || 1) + 'd)</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(ctx.fromDate || '') + ' → ' + escapeHtml(ctx.toDate || '') + '</div></div>' +
    '</div>' +
    '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);margin-bottom:4px;">Reason</div><div style="font-size:13px;color:var(--td);">' + escapeHtml(ctx.reason || '—') + '</div></div>';
  } else {
    bodyHtml = '<div class="card" style="padding:14px;"><div style="font-size:12px;color:var(--tmu);margin-bottom:4px;">Details</div><div style="font-size:13px;color:var(--td);">' + escapeHtml(ctx.modules || ctx.reason || item.subtitle || '—') + '</div></div>';
  }

  detailContent.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-radius:12px;background:' + decBg + ';color:' + decCol + ';margin-bottom:14px;flex-wrap:wrap;">' +
      '<div style="font-weight:800;font-size:13px;display:flex;align-items:center;gap:6px;">' +
        '<re-icon icon="' + (item.decision === 'approved' ? 'check-circle' : 'x-circle') + '" size="15"></re-icon> ' +
        escapeHtml(item.statusLabel || item.decision) + ' by ' + escapeHtml(item.decidedBy || 'HoD') +
      '</div>' +
      '<div style="font-size:11.5px;font-weight:600;">' + escapeHtml(decidedStr) + '</div>' +
      (item.remarks ? '<div style="width:100%;font-size:12px;font-style:italic;margin-top:2px;">Remarks: “' + escapeHtml(item.remarks) + '”</div>' : '') +
    '</div>' +
    '<div style="margin-bottom:12px;">' +
      '<h3 style="margin:0 0 4px;font-size:17px;color:var(--td);">' + escapeHtml(item.title) + '</h3>' +
      '<div style="font-size:12px;color:var(--tmu);">' + escapeHtml(item.subtitle || '') + '</div>' +
    '</div>' +
    bodyHtml;
}

function filterInbox(type, btn) {
  _inboxFilter = type || 'all';
  document.querySelectorAll('#inbox-filter-chips .filter-chip').forEach(function (c) {
    c.classList.remove('act');
  });
  if (btn) btn.classList.add('act');
  renderInboxItems();

  var filtered = getFilteredInboxItems();
  if (filtered.length > 0) {
    var stillSelected = _selectedInboxId && filtered.find(function (it) { return String(it.id || it._id) === String(_selectedInboxId); });
    if (stillSelected) {
      selectInboxItem(_selectedInboxId);
    } else if (window.innerWidth >= 900) {
      selectInboxItem(filtered[0].id || filtered[0]._id);
    } else {
      clearInboxDetail();
    }
  } else {
    clearInboxDetail();
  }
}

function getFilteredInboxItems() {
  if (_inboxFilter === 'escalations') {
    return _inboxItems.filter(function (i) { return i.escalated === true; });
  }
  if (_inboxFilter !== 'all') {
    return _inboxItems.filter(function (i) { return i.type === _inboxFilter; });
  }
  return _inboxItems;
}

function renderInboxItems() {
  var container = document.getElementById('inbox-items-container');
  if (!container) return;

  var items = getFilteredInboxItems();

  if (items.length === 0) {
    container.innerHTML = '<div class="card" style="text-align:center;padding:44px 20px;color:var(--tmu);font-size:13px;border-radius:14px;">' +
      '<div style="font-size:28px;margin-bottom:8px;"><re-icon icon="inbox" size="32"></re-icon></div>' +
      '<div style="font-weight:700;font-size:14px;color:var(--td);margin-bottom:4px;">No Pending Items</div>' +
      '<div>There are currently no pending approval items in this queue.</div>' +
      '</div>';
    return;
  }

  container.innerHTML = items.map(function (item) {
    var id = String(item.id || item._id);
    var isSelected = String(_selectedInboxId) === id;
    var isUrgent = item.urgent || item.escalated;

    var badgeCol = item.type === 'faculty_leave' ? '#dc2626'
      : item.type === 'student_leave' ? '#2563eb'
      : item.type === 'student_od' ? '#0891b2'
      : item.type === 'attendance_unlock' ? '#d97706'
      : item.type === 'evidence_overdue' ? '#dc2626'
      : item.type === 'role_access' ? '#7c3aed'
      : item.type === 'timetable_verification' ? '#b45309'
      : '#475569';

    var badgeBg = item.type === 'faculty_leave' ? '#fef2f2'
      : item.type === 'student_leave' ? '#eff6ff'
      : item.type === 'student_od' ? '#ecfeff'
      : item.type === 'attendance_unlock' ? '#fffbeb'
      : item.type === 'evidence_overdue' ? '#fef2f2'
      : item.type === 'role_access' ? '#f5f3ff'
      : item.type === 'timetable_verification' ? '#fef3c7'
      : '#f1f5f9';

    var typeIcon = item.type === 'faculty_leave' ? 'user-x'
      : item.type === 'student_leave' ? 'calendar-minus'
      : item.type === 'student_od' ? 'award'
      : item.type === 'attendance_unlock' ? 'lock-open'
      : item.type === 'evidence_overdue' ? 'alert-triangle'
      : item.type === 'role_access' ? 'shield'
      : item.type === 'timetable_verification' ? 'calendar-days'
      : 'inbox';

    var dateStr = item.createdAt ? new Date(item.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

    return '<div class="card ctrl-inbox-item-card ' + (isSelected ? 'act' : '') + ' ' + (isUrgent ? 'is-urgent' : '') + '" ' +
      'id="inbox-card-' + escapeHtml(id) + '" ' +
      'onclick="selectInboxItem(\'' + escapeHtml(id) + '\')" ' +
      'style="padding:14px 16px;margin-bottom:10px;cursor:pointer;border-radius:12px;border:1px solid ' + (isSelected ? 'var(--gD, #1b4d3e)' : 'var(--br)') + ';' +
      'background:' + (isSelected ? 'rgba(27,77,62,0.05)' : '#fff') + ';border-left:4px solid ' + badgeCol + ';transition:all .15s ease;">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;">' +
        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
          '<span class="badge" style="background:' + badgeBg + ';color:' + badgeCol + ';font-weight:700;padding:2px 8px;border-radius:6px;font-size:10.5px;display:inline-flex;align-items:center;gap:4px;">' +
            '<re-icon icon="' + typeIcon + '" size="11"></re-icon> ' + escapeHtml(item.badge || item.type) +
          '</span>' +
          (item.escalated ? '<span class="badge" style="background:#fef2f2;color:#dc2626;border:1px solid #fca5a5;font-weight:700;font-size:10px;padding:2px 6px;border-radius:4px;"><re-icon icon="alert-circle" size="10"></re-icon> Escalated &gt;48h</span>' : '') +
          (item.urgent && !item.escalated ? '<span class="badge" style="background:#fffbeb;color:#b45309;border:1px solid #fde68a;font-weight:700;font-size:10px;padding:2px 6px;border-radius:4px;"><re-icon icon="clock" size="10"></re-icon> Urgent</span>' : '') +
        '</div>' +
        (dateStr ? ('<span style="font-size:11px;color:var(--tmu);font-family:monospace;white-space:nowrap;">' + dateStr + '</span>') : '') +
      '</div>' +
      '<div style="font-size:13.5px;font-weight:700;color:var(--td);line-height:1.35;margin-bottom:3px;">' + escapeHtml(item.title) + '</div>' +
      '<div style="font-size:12px;color:var(--tmu);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(item.subtitle || '') + '</div>' +
      (item.type === 'student_od' && window.MusterODView && item.context ? ('<div style="margin-top:6px;">' + MusterODView.renderMiniWorkflowPills(item.context) + '</div>') : '') +
    '</div>';
  }).join('');
}

function clearInboxDetail() {
  _selectedInboxId = null;
  var detailEmpty = document.getElementById('ctrl-inbox-detail-empty');
  var detailContent = document.getElementById('ctrl-inbox-detail-content');
  if (detailEmpty) detailEmpty.style.display = 'block';
  if (detailContent) {
    detailContent.style.display = 'none';
    detailContent.innerHTML = '';
  }
}

function selectInboxItem(id) {
  _selectedInboxId = String(id);

  // Update visual selection in master list
  document.querySelectorAll('.ctrl-inbox-item-card').forEach(function (card) {
    card.classList.remove('act');
    card.style.background = '#fff';
    card.style.borderColor = 'var(--br)';
  });
  var activeCard = document.getElementById('inbox-card-' + id);
  if (activeCard) {
    activeCard.classList.add('act');
    activeCard.style.background = 'rgba(27,77,62,0.06)';
    activeCard.style.borderColor = 'var(--gD, #1b4d3e)';
  }

  var item = _inboxItems.find(function (it) { return String(it.id || it._id) === String(id); });
  if (!item) return;

  var detailEmpty = document.getElementById('ctrl-inbox-detail-empty');
  var detailContent = document.getElementById('ctrl-inbox-detail-content');
  if (detailEmpty) detailEmpty.style.display = 'none';
  if (!detailContent) return;
  detailContent.style.display = 'block';

  var badgeCol = item.type === 'faculty_leave' ? '#dc2626'
    : item.type === 'student_leave' ? '#2563eb'
    : item.type === 'student_od' ? '#0891b2'
    : item.type === 'attendance_unlock' ? '#d97706'
    : item.type === 'evidence_overdue' ? '#dc2626'
    : item.type === 'role_access' ? '#7c3aed'
    : item.type === 'timetable_verification' ? '#b45309'
    : '#475569';

  var dateFull = item.createdAt ? new Date(item.createdAt).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }) : '—';
  var ctx = item.context || {};

  // Build Context Cards
  var metaCardsHtml = '';

  if (item.type === 'faculty_leave') {
    var subs = ctx.substitutions || [];
    var subsHtml = subs.length ? subs.map(function (s) {
      var isCovered = s.status === 'accepted';
      return '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;background:var(--bg2,#f8fafc);border-radius:6px;border:1px solid var(--br);font-size:12px;margin-bottom:6px;">' +
        '<div><strong>Period ' + escapeHtml(String(s.periodNumber || s.period || '—')) + '</strong> · ' + escapeHtml(s.className || 'Class') + ' (' + escapeHtml(s.subjectName || s.subjectCode || 'Subject') + ')</div>' +
        '<div style="display:flex;align-items:center;gap:6px;">' +
          '<span>Sub: <b>' + escapeHtml(s.substituteTeacherName || 'Unassigned') + '</b></span>' +
          '<span class="badge" style="background:' + (isCovered ? '#f0fdf4;color:#166534' : '#fef2f2;color:#dc2626') + ';font-weight:700;">' + (isCovered ? 'Covered' : 'Unresolved') + '</span>' +
        '</div>' +
      '</div>';
    }).join('') : '<div style="font-size:12.5px;color:var(--tmu);">No classroom periods affected by this leave.</div>';

    metaCardsHtml = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Faculty Applicant</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(item.requester || 'Faculty') + '</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(item.department || '') + '</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Duration &amp; Days</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + (ctx.daysCount || 1) + ' Day(s) (' + escapeHtml(ctx.leaveType || 'Leave') + ')</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(ctx.fromDate || '') + ' → ' + escapeHtml(ctx.toDate || '') + '</div></div>' +
    '</div>' +
    '<div class="card" style="padding:14px;margin-bottom:14px;">' +
      '<div style="font-size:11.5px;color:var(--tmu);margin-bottom:4px;">Stated Reason</div>' +
      '<div style="font-size:13.5px;color:var(--td);line-height:1.45;">' + escapeHtml(ctx.reason || 'No detailed reason provided.') + '</div>' +
    '</div>' +
    '<div class="card" style="padding:14px;margin-bottom:14px;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
        '<label style="font-size:12px;font-weight:700;color:var(--td);">Teaching Coverage &amp; Substitutions:</label>' +
        (ctx.unresolvedCount > 0 ? ('<button class="btn btn-sm btn-sec" onclick="openDirectAssignSubModal(\'' + id + '\')" style="font-size:11px;padding:3px 8px;"><re-icon icon="refresh" size="11"></re-icon> Direct Assign</button>') : '') +
      '</div>' +
      subsHtml +
    '</div>';
  } else if (item.type === 'student_leave') {
    var slSummaryHtml = (window.MusterODView && ctx.studentSummary)
      ? ('<div style="margin-bottom:14px;">' + MusterODView.renderSummaryStrip(ctx.studentSummary) + '</div>')
      : '';
    var slHistHtml = (window.MusterODView && ctx.studentSummary)
      ? ('<div style="margin-bottom:14px;">' + MusterODView.renderStudentHistory(ctx.studentSummary) + '</div>')
      : '';
    metaCardsHtml = slSummaryHtml +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Student</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(item.requester || ctx.studentName || 'Student') + '</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(ctx.rollNumber || ctx.registerNumber || '') + ' · ' + escapeHtml(ctx.className || '') + '</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Leave Type &amp; Duration</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(ctx.leaveType || 'Leave') + ' (' + (ctx.daysCount || 1) + ' d)</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(ctx.fromDate || '') + ' → ' + escapeHtml(ctx.toDate || '') + '</div></div>' +
    '</div>' +
    '<div class="card" style="padding:14px;margin-bottom:14px;">' +
      '<div style="font-size:11.5px;color:var(--tmu);margin-bottom:4px;">Reason for Absence</div>' +
      '<div style="font-size:13.5px;color:var(--td);line-height:1.45;">' + escapeHtml(ctx.reason || 'None provided.') + '</div>' +
      (ctx.parentConsent ? '<div style="margin-top:8px;font-size:12px;color:#166534;"><re-icon icon="check" size="12"></re-icon> Parent / Guardian Consent Verified</div>' : '') +
    '</div>' + slHistHtml;
  } else if (item.type === 'student_od') {
    if (window.MusterODView) {
      metaCardsHtml = '<div style="margin-bottom:14px;">' + MusterODView.renderCompleteBundle(ctx, ctx.studentSummary, { showStudentHeader: true }) + '</div>';
    } else {
      metaCardsHtml = '<div class="card" style="padding:14px;margin-bottom:14px;">' +
        '<div style="font-size:14px;font-weight:700;color:var(--td);">' + escapeHtml(ctx.eventTitle || ctx.eventName || item.title) + '</div>' +
        '<div style="font-size:12px;color:var(--tmu);margin-top:4px;">' + escapeHtml([ctx.category, ctx.subType, ctx.level, ctx.coverageLabel].filter(Boolean).join(' · ')) + '</div>' +
      '</div>';
    }
  } else if (item.type === 'attendance_unlock') {
    metaCardsHtml = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Target Session</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(ctx.className || item.department || 'Class') + ' · Period ' + escapeHtml(String(ctx.periodNumber || ctx.period || '—')) + '</div><div style="font-size:12px;color:var(--tmu);">Date: ' + escapeHtml(ctx.date || '') + '</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Requesting Faculty</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(item.requester || 'Faculty') + '</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(item.department || '') + '</div></div>' +
    '</div>' +
    '<div class="card" style="padding:14px;margin-bottom:14px;">' +
      '<div style="font-size:11.5px;color:var(--tmu);margin-bottom:4px;">Reason for Unlock Request</div>' +
      '<div style="font-size:13.5px;color:var(--td);line-height:1.45;">' + escapeHtml(ctx.reason || item.subtitle || 'Late attendance entry requested.') + '</div>' +
    '</div>';
  } else if (item.type === 'timetable_verification') {
    var classLabel = (Array.isArray(ctx.classNames) && ctx.classNames.length)
      ? ctx.classNames.join(', ')
      : (ctx.className || 'Class');
    var trackLabel = ctx.trackId || id || 'Pending';
    var coordLabel = ctx.submitter || item.requester || 'Coordinator';
    var effLabel = ctx.effectiveDateKey || (ctx.effectiveDate ? new Date(ctx.effectiveDate).toLocaleDateString() : '');
    var coordMsg = ctx.message || ctx.notes || 'Awaiting HoD approval.';
    var extraNotes = (ctx.message && ctx.notes && ctx.notes !== ctx.message)
      ? '<div style="font-size:12px;color:var(--tmu);margin-top:6px;">Notes: ' + escapeHtml(ctx.notes) + '</div>'
      : '';
    metaCardsHtml = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Classes &amp; Track ID</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(classLabel) + '</div><div style="font-size:12px;color:var(--tmu);font-family:monospace;">Track ID: ' + escapeHtml(trackLabel) + '</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Coordinator &amp; Effective Date</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(coordLabel) + '</div><div style="font-size:12px;color:var(--tmu);">' + (effLabel ? ('Effective: ' + escapeHtml(effLabel) + ' · ') : '') + 'Submitted: ' + dateFull + '</div><a href="/timetable/approvals" class="btn btn-sm btn-sec" style="margin-top:6px;font-size:11.5px;padding:4px 9px;"><re-icon icon="grid" size="12"></re-icon> Open Timetable Approvals</a></div>' +
    '</div>' +
    '<div class="card" style="padding:14px;margin-bottom:14px;">' +
      '<div style="font-size:11.5px;color:var(--tmu);margin-bottom:4px;">Coordinator Message</div>' +
      '<div style="font-size:13.5px;color:var(--td);line-height:1.45;">' + escapeHtml(coordMsg) + '</div>' +
      extraNotes +
    '</div>';
  } else if (item.type === 'role_access') {
    metaCardsHtml = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Designated Teacher</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(item.requester || 'Faculty') + '</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(item.department || '') + '</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Requested Privilege</div><div style="font-size:14.5px;font-weight:700;color:#7c3aed;margin-top:2px;">Sub-Admin Delegation</div><div style="font-size:12px;color:var(--tmu);">Requires Sudo Admin confirmation</div></div>' +
    '</div>' +
    '<div class="card" style="padding:14px;margin-bottom:14px;">' +
      '<div style="font-size:11.5px;color:var(--tmu);margin-bottom:4px;">Permissions / Context</div>' +
      '<div style="font-size:13.5px;color:var(--td);line-height:1.45;">' + escapeHtml(item.desc || item.subtitle || 'Sub-admin departmental module access requested.') + '</div>' +
    '</div>';
  } else if (item.type === 'evidence_overdue') {
    metaCardsHtml = '<div class="card" style="padding:14px;margin-bottom:14px;border-left:4px solid #dc2626;">' +
      '<div style="font-size:13px;font-weight:700;color:#dc2626;margin-bottom:4px;"><re-icon icon="alert-triangle" size="14"></re-icon> Event Proof Grace Period Expired</div>' +
      '<div style="font-size:13px;color:var(--td);line-height:1.45;">The student has not uploaded event participation evidence within the mandated grace window. You may revoke the provisional attendance credit or grant an extension.</div>' +
    '</div>';
  } else if (item.type === 'unresolved_substitution') {
    metaCardsHtml = '<div class="card" style="padding:14px;margin-bottom:14px;border-left:4px solid #d97706;">' +
      '<div style="font-size:13px;font-weight:700;color:#b45309;margin-bottom:4px;"><re-icon icon="alert-circle" size="14"></re-icon> Unassigned Classroom Substitution</div>' +
      '<div style="font-size:13px;color:var(--td);line-height:1.45;">This teaching slot currently has no active substitute assigned. Timetable engine requires immediate manual coverage assignment.</div>' +
    '</div>';
  }

  // Build Action Buttons
  var isPrincipal = isCtrlPrincipal();
  var actionsHtml = '';

  if (item.type === 'faculty_leave') {
    actionsHtml = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
      '<div style="display:flex;gap:8px;">' +
        '<button type="button" class="btn btn-sec" onclick="openFacultyLeaveReviewModal(\'' + id + '\')"><re-icon icon="search" size="13"></re-icon> Full Modal</button>' +
        '<button type="button" class="btn btn-sec" style="color:#d97706;" onclick="executeInboxAction(\'return\', \'' + id + '\')"><re-icon icon="undo" size="13"></re-icon> Return</button>' +
        '<button type="button" class="btn btn-danger" onclick="executeInboxAction(\'reject\', \'' + id + '\')"><re-icon icon="x" size="13"></re-icon> Reject</button>' +
      '</div>' +
      '<button type="button" class="btn btn-pri" style="background:#16a34a;font-weight:700;padding:8px 20px;" onclick="executeInboxAction(\'approve\', \'' + id + '\')">' +
        '<re-icon icon="check" size="14"></re-icon> ' + (isPrincipal ? 'Final Approve' : 'Permit &amp; Forward') +
      '</button>' +
    '</div>';
  } else if (item.type === 'student_leave') {
    actionsHtml = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
      '<button type="button" class="btn btn-danger" onclick="executeInboxAction(\'reject\', \'' + id + '\')"><re-icon icon="x" size="13"></re-icon> Reject Leave</button>' +
      '<button type="button" class="btn btn-pri" style="background:#16a34a;font-weight:700;padding:8px 20px;" onclick="executeInboxAction(\'approve\', \'' + id + '\')"><re-icon icon="check" size="14"></re-icon> Approve Student Leave</button>' +
    '</div>';
  } else if (item.type === 'student_od') {
    actionsHtml = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
      '<div style="display:flex;gap:8px;">' +
        '<button type="button" class="btn btn-sec" onclick="openODDetailModal(\'' + id + '\')"><re-icon icon="search" size="13"></re-icon> View Full OD</button>' +
        '<button type="button" class="btn btn-danger" onclick="executeInboxAction(\'reject\', \'' + id + '\')"><re-icon icon="x" size="13"></re-icon> Reject</button>' +
      '</div>' +
      '<button type="button" class="btn btn-pri" style="background:#16a34a;font-weight:700;padding:8px 20px;" onclick="executeInboxAction(\'approve\', \'' + id + '\')"><re-icon icon="check" size="14"></re-icon> Approve OD</button>' +
    '</div>';
  } else if (item.type === 'attendance_unlock') {
    if (item.readOnly || !canCtrl('approveUnlockRequest')) {
      actionsHtml = '<div class="ctrl-readonly-notice">Awaiting HOD decision' +
        (item.department ? ' (' + escapeHtml(item.department) + ')' : '') + '</div>';
    } else {
      actionsHtml = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
        '<button type="button" class="btn btn-danger" onclick="executeInboxAction(\'reject\', \'' + id + '\')"><re-icon icon="x" size="13"></re-icon> Reject Unlock</button>' +
        '<button type="button" class="btn btn-pri" style="background:#16a34a;font-weight:700;padding:8px 20px;" onclick="executeInboxAction(\'approve\', \'' + id + '\')"><re-icon icon="check" size="14"></re-icon> Unlock Attendance Session</button>' +
      '</div>';
    }
  } else if (item.type === 'timetable_verification') {
    actionsHtml = '<div style="display:flex;align-items:center;justify-content:flex-end;gap:12px;flex-wrap:wrap;">' +
      '<a href="/timetable/approvals" class="btn btn-pri" style="background:#16a34a;font-weight:700;padding:8px 20px;"><re-icon icon="grid" size="14"></re-icon> Open Timetable Approvals</a>' +
    '</div>';
  } else if (item.type === 'role_access') {
    actionsHtml = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
      '<button type="button" class="btn btn-danger" onclick="executeInboxAction(\'reject\', \'' + id + '\')"><re-icon icon="x" size="13"></re-icon> Deny Access</button>' +
      '<button type="button" class="btn btn-pri" style="font-weight:700;padding:8px 20px;" onclick="executeInboxAction(\'approve\', \'' + id + '\')"><re-icon icon="check" size="14"></re-icon> Endorse &amp; Forward</button>' +
    '</div>';
  } else if (item.type === 'unresolved_substitution') {
    actionsHtml = '<div style="display:flex;justify-content:flex-end;">' +
      '<button type="button" class="btn btn-pri" onclick="openDirectAssignSubModal(\'' + id + '\')"><re-icon icon="refresh" size="13"></re-icon> Assign Substitute Faculty</button>' +
    '</div>';
  } else if (item.type === 'evidence_overdue') {
    actionsHtml = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
      '<button type="button" class="btn btn-sec" onclick="openODDetailModal(\'' + id + '\')">View Details</button>' +
      '<button type="button" class="btn btn-danger" onclick="openRejectODModal(\'' + id + '\')"><re-icon icon="alert-triangle" size="13"></re-icon> Revoke Attendance Credit</button>' +
    '</div>';
  }

  detailContent.innerHTML = '<div class="card" style="padding:22px 24px;border-radius:14px;box-shadow:0 3px 12px rgba(0,0,0,0.04);border:1px solid var(--br);">' +
    '<!-- Header -->' +
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;flex-wrap:wrap;">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
        '<span class="badge" style="background:' + badgeCol + '15;color:' + badgeCol + ';font-weight:700;padding:4px 10px;border-radius:6px;font-size:11.5px;letter-spacing:0.3px;">' +
          escapeHtml(item.badge || item.type) +
        '</span>' +
        (item.escalated ? '<span class="badge" style="background:#fef2f2;color:#dc2626;border:1px solid #fca5a5;font-weight:700;font-size:11px;padding:3px 8px;border-radius:6px;"><re-icon icon="alert-circle" size="11"></re-icon> Escalated to Principal (>48h)</span>' : '') +
      '</div>' +
      '<div style="font-size:12px;color:var(--tmu);font-family:monospace;">Submitted: ' + dateFull + '</div>' +
    '</div>' +

    '<h2 style="font-size:18px;font-weight:700;color:var(--td);margin:0 0 4px 0;line-height:1.35;">' + escapeHtml(item.title) + '</h2>' +
    '<p style="font-size:13px;color:var(--tmu);margin:0 0 16px 0;">' + escapeHtml(item.subtitle || '') + '</p>' +

    metaCardsHtml +

    '<!-- Action Bar -->' +
    '<div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--br);">' +
      actionsHtml +
    '</div>' +

    '<!-- Keyboard hint footer -->' +
    '<div style="margin-top:16px;padding-top:10px;border-top:1px dashed var(--br);display:flex;align-items:center;justify-content:space-between;font-size:11px;color:var(--tmu);">' +
      '<span>Shortcuts: <kbd style="padding:1px 5px;border:1px solid var(--br);border-radius:3px;background:var(--bg2,#f8fafc);">j</kbd> next &bull; <kbd style="padding:1px 5px;border:1px solid var(--br);border-radius:3px;background:var(--bg2,#f8fafc);">k</kbd> prev &bull; <kbd style="padding:1px 5px;border:1px solid var(--br);border-radius:3px;background:var(--bg2,#f8fafc);">Enter</kbd> approve &bull; <kbd style="padding:1px 5px;border:1px solid var(--br);border-radius:3px;background:var(--bg2,#f8fafc);">Esc</kbd> deselect</span>' +
      '<span>Queue Item #' + escapeHtml(id) + '</span>' +
    '</div>' +
  '</div>';
}

async function executeInboxAction(actionType, id) {
  var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
    ? event.target.closest('button')
    : null;
  var item = _inboxItems.find(function (it) { return String(it.id || it._id) === String(id); });
  if (!item) return;

  var isPrincipal = isCtrlPrincipal();
  var token = getToken();

  try {
    if (item.type === 'faculty_leave') {
      if (actionType === 'approve') {
        decideFacultyLeave(id, isPrincipal ? 'principal-approve' : 'permit', btn);
      } else if (actionType === 'reject') {
        decideFacultyLeave(id, 'reject', btn);
      } else if (actionType === 'return') {
        decideFacultyLeave(id, 'return', btn);
      }
    } else if (item.type === 'student_leave') {
      if (actionType === 'approve') {
        var runApprove = function () {
          return fetch('/api/controller/leaves/approve', {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [id], type: 'student' })
          }).then(function (r) {
            return r.json().then(function (res) {
              if (!r.ok || res.error) throw new Error(res.error || 'Approve failed');
              loadInboxData();
              return res;
            });
          });
        };
        await (typeof withBtn === 'function' ? withBtn(btn, { busy: 'Approving…', done: 'Approved' }, runApprove) : runApprove())
          .catch(function (_dbErr) {
            if (typeof dbToast === 'function') dbToast('Couldn’t approve the leave request', 'error', _dbErr);
          });
      } else if (actionType === 'reject') {
        var reason = await showPrompt('Enter reason for rejecting student leave:', '', 'Reject Leave');
        if (!reason || !reason.trim()) return;
        var runReject = function () {
          return fetch('/api/controller/leaves/reject', {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [id], type: 'student', reason: reason.trim() })
          }).then(function (r) {
            return r.json().then(function (res) {
              if (!r.ok || res.error) throw new Error(res.error || 'Reject failed');
              loadInboxData();
              return res;
            });
          });
        };
        await (typeof withBtn === 'function' ? withBtn(btn, { busy: 'Rejecting…', done: 'Rejected' }, runReject) : runReject())
          .catch(function (_dbErr) {
            if (typeof dbToast === 'function') dbToast('We couldn’t reject the leave request just now', 'error', _dbErr);
          });
      }
    } else if (item.type === 'student_od') {
      if (actionType === 'approve') {
        approveOD(id);
      } else if (actionType === 'reject') {
        rejectOD(id);
      }
    } else if (item.type === 'attendance_unlock') {
      if (actionType === 'approve') {
        approveUnlockRequest(id, btn);
      } else if (actionType === 'reject') {
        rejectUnlockRequest(id, btn);
      }
    } else if (item.type === 'role_access') {
      if (actionType === 'approve') {
        hodApproveInboxSubAdmin(id, btn);
      } else if (actionType === 'reject') {
        hodDenyInboxSubAdmin(id, btn);
      }
    } else if (item.type === 'timetable_verification') {
      if (!canCtrl('verifyTimetable')) {
        dbToast('Timetable verification is reserved for departmental HoD jurisdiction.', 'warning');
        return;
      }
      if (window.Guard && typeof window.Guard.isPageHidden === 'function' && window.Guard.isPageHidden('pageTimeTable')) {
        dbToast('Timetable Hub is currently hidden.', 'warning');
        return;
      }
      window.location.href = '/timetable/approvals';
    }
  } catch (err) {
    console.error('[executeInboxAction err]:', err);
    if (typeof dbToast === 'function') dbToast('Unable to update the request right now', 'error', err);
  }
}

function showActionUndoToast() {
  // Success is reflected in the UI
}

// Keyboard shortcuts for Inbox navigation (j/k/Enter/Esc)
document.addEventListener('keydown', function (e) {
  var inboxPage = document.getElementById('pg-inbox');
  if (!inboxPage || !inboxPage.classList.contains('act')) return;

  var tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

  var items = getFilteredInboxItems();
  if (!items || items.length === 0) return;

  if (e.key === 'j' || e.key === 'ArrowDown') {
    e.preventDefault();
    var currIdx = items.findIndex(function (it) { return String(it.id || it._id) === String(_selectedInboxId); });
    var nextIdx = currIdx < items.length - 1 ? currIdx + 1 : 0;
    selectInboxItem(items[nextIdx].id || items[nextIdx]._id);
  } else if (e.key === 'k' || e.key === 'ArrowUp') {
    e.preventDefault();
    var currIdx = items.findIndex(function (it) { return String(it.id || it._id) === String(_selectedInboxId); });
    var prevIdx = currIdx > 0 ? currIdx - 1 : items.length - 1;
    selectInboxItem(items[prevIdx].id || items[prevIdx]._id);
  } else if (e.key === 'Enter') {
    if (_selectedInboxId) {
      e.preventDefault();
      executeInboxAction('approve', _selectedInboxId);
    }
  } else if (e.key === 'Escape') {
    if (_selectedInboxId) {
      e.preventDefault();
      clearInboxDetail();
    }
  }
});
// ── FACULTY LEAVE & SUBSTITUTIONS ───
var _pendingDirectAssign = null;

// ── INBOX ACTIONS: attendance unlock requests and sub-admin access requests ──
function controllerAction(url, body, btnOpts, failedMsg, btn) {
  var options = { method: 'POST', headers: { 'Authorization': 'Bearer ' + getToken(), 'Content-Type': 'application/json' } };
  if (body) options.body = JSON.stringify(body);
  var runReq = function () {
    return fetch(url, options)
      .then(function (r) {
        return r.json().then(function (res) {
          if (!r.ok || res.error) throw new Error(res.error || 'Action failed');
          loadInboxData();
          return res;
        });
      });
  };
  return (typeof withBtn === 'function' ? withBtn(btn || null, btnOpts || { busy: 'Updating…', done: 'Done' }, runReq) : runReq())
    .catch(function () {
      if (typeof dbToast === 'function') dbToast(failedMsg || 'Unable to update the request right now. Give it another try.', 'error');
    });
}

function approveUnlockRequest(id, btnArg) {
  var btn = btnArg || ((typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest) ? event.target.closest('button') : null);
  controllerAction('/api/controller/unlock-requests/' + encodeURIComponent(id) + '/approve', null,
    { busy: 'Unlocking…', done: 'Unlocked' },
    'Something went wrong while unlocking the attendance session. Wait a few seconds and try again.', btn);
}

async function rejectUnlockRequest(id, btnArg) {
  var btn = btnArg || ((typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest) ? event.target.closest('button') : null);
  var reason = await showPrompt('Enter reason for rejecting unlock request:', '', 'Reject Unlock');
  if (!reason || !reason.trim()) return;
  controllerAction('/api/controller/unlock-requests/' + encodeURIComponent(id) + '/reject', { reason: reason.trim() },
    { busy: 'Rejecting…', done: 'Rejected' },
    'The unlock request wasn’t rejected. Give it another try.', btn);
}

async function hodApproveInboxSubAdmin(requestId, btnArg) {
  var btn = btnArg || ((typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest) ? event.target.closest('button') : null);
  var ok = await showConfirm('Endorse sub-admin access request ' + requestId + ' and forward for Sudo Administrator confirmation?', 'HOD Endorsement');
  if (!ok) return;
  controllerAction('/api/access-requests/' + encodeURIComponent(requestId) + '/hod-approve', null,
    { busy: 'Forwarding…', done: 'Forwarded' },
    'Couldn’t forward the request. Please try again.', btn);
}

async function hodDenyInboxSubAdmin(requestId, btnArg) {
  var btn = btnArg || ((typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest) ? event.target.closest('button') : null);
  var reason = await showPrompt('Enter reason for denying access request ' + requestId + ':', '', 'HOD Denial');
  if (!reason || !reason.trim()) return;
  controllerAction('/api/access-requests/' + encodeURIComponent(requestId) + '/hod-deny', { reason: reason.trim() },
    { busy: 'Denying…', done: 'Denied' },
    'Unable to deny the access request right now. Try again, or reload the page if it keeps happening.', btn);
}

function loadFacultyLeaveData() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('fl-pending-tbody', 6, 5);
  var token = getToken();
  var url = '/api/leave/faculty/pending?_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('fl-pending-tbody');
  if (tbody) tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(9, 5) : '';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var requests = data.requests || (Array.isArray(data) ? data : []);
      var pendingCount = requests.length;

      var kpiPending = document.getElementById('fl-kpi-pending');
      if (kpiPending) kpiPending.textContent = pendingCount;
      var tabCount = document.getElementById('fl-tab-pending-count');
      if (tabCount) tabCount.textContent = pendingCount;
      var sbBadge = document.getElementById('sb-fl-badge');
      if (sbBadge) {
        sbBadge.textContent = pendingCount;
        sbBadge.style.display = pendingCount > 0 ? 'inline-block' : 'none';
      }

      var todaySubs = 0;
      var unresolved = 0;
      requests.forEach(function (r) {
        (r.substitutions || []).forEach(function (s) {
          if (s.date === todayIST()) todaySubs++;
          if (s.isUnresolved || s.status === 'rejected') unresolved++;
        });
      });

      var kpiSubs = document.getElementById('fl-kpi-today-subs');
      if (kpiSubs) kpiSubs.textContent = todaySubs;
      var tabTodayCount = document.getElementById('fl-tab-today-count');
      if (tabTodayCount) tabTodayCount.textContent = todaySubs;

      var kpiUnres = document.getElementById('fl-kpi-unresolved');
      if (kpiUnres) kpiUnres.textContent = unresolved;
      var tabUnresCount = document.getElementById('fl-tab-unresolved-count');
      if (tabUnresCount) tabUnresCount.textContent = unresolved;

      renderFacultyLeavePendingTable(requests);
      renderFacultyLeaveTodayTable(requests);
      renderFacultyLeaveUnresolvedTable(requests);
    })
    .catch(function (err) {
      console.error('[Faculty Leave Load Error]:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="9" class="text-center">Failed to load faculty leaves: ' + escapeHtml(err.message) + '</td></tr>';
    });
}

function renderFacultyLeavePendingTable(requests) {
  var tbody = document.getElementById('fl-pending-tbody');
  if (!tbody) return;

  if (!requests.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center">No pending faculty leave requests in queue.</td></tr>';
    return;
  }

  tbody.innerHTML = requests.map(function (r) {
    var id = r._id || r.requestId;
    var dateRange = r.fromDate === r.toDate ? formatDDMMYYYY(r.fromDate) : (formatDDMMYYYY(r.fromDate) + ' → ' + formatDDMMYYYY(r.toDate));
    var subs = r.substitutions || [];
    var subsHtml = subs.length
      ? ('<span class="badge" style="background:#e0f2fe;color:#0369a1;">' + subs.length + ' slot(s)</span>')
      : '<span style="color:#94a3b8;">None required</span>';

    var urgency = r.isEmergency
      ? '<span class="status-tag emergency"><re-icon icon="siren"></re-icon> Emergency</span>'
      : '<span style="color:#64748b;">Regular</span>';

    var lopSplit = r.lopSplit ? (r.lopSplit.paidDays + ' Paid / ' + r.lopSplit.lopDays + ' LOP') : (r.daysCount + ' d');

    return '<tr>' +
      '<td><span class="badge" style="background:#f1f5f9;color:#334155;font-weight:700;">' + escapeHtml(r.requestId || id) + '</span></td>' +
      '<td><strong>' + escapeHtml(r.teacherName || 'Faculty') + '</strong></td>' +
      '<td>' + escapeHtml(r.deptCode || r.deptName || '—') + '</td>' +
      '<td>' + escapeHtml(r.leaveType || 'Leave') + '</td>' +
      '<td>' + escapeHtml(dateRange) + '</td>' +
      '<td><strong>' + escapeHtml(lopSplit) + '</strong></td>' +
      '<td>' + subsHtml + '</td>' +
      '<td>' + urgency + '</td>' +
      '<td>' +
        '<div style="display:flex;gap:4px;flex-wrap:wrap;">' +
          '<button class="btn btn-sm btn-sec" onclick="openFacultyLeaveReviewModal(\'' + id + '\')"><re-icon icon="search" size="12"></re-icon> Review</button> ' +
          (canUseAutoSubDrawer() ? '<button class="btn btn-sm btn-sec" style="border-color:var(--gK,#15803d);color:var(--gD,#14532d);" onclick="openAutoSubDrawer(\'' + id + '\')" title="Find free substitutes for affected periods"><re-icon icon="refresh" size="12"></re-icon> Auto-Sub</button> ' : '') +
          '<button class="btn btn-sm btn-pri" onclick="quickPermitFacultyLeave(\'' + id + '\')"><re-icon icon="check" size="12"></re-icon> Permit</button> ' +
          '<button class="btn btn-sm btn-danger" onclick="quickRejectFacultyLeave(\'' + id + '\')"><re-icon icon="x" size="12"></re-icon> Reject</button>' +
        '</div>' +
      '</td>' +
    '</tr>';
  }).join('');
}

function renderFacultyLeaveTodayTable(requests) {
  var tbody = document.getElementById('fl-today-tbody');
  if (!tbody) return;

  var todayISO = todayIST();
  var todaySubs = [];
  requests.forEach(function (r) {
    (r.substitutions || []).forEach(function (s) {
      if (s.date === todayISO) {
        todaySubs.push({
          leaveId: r._id || r.requestId,
          facultyName: r.teacherName,
          slot: s
        });
      }
    });
  });

  if (!todaySubs.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center">No faculty substitutions active for today.</td></tr>';
    return;
  }

  tbody.innerHTML = todaySubs.map(function (item) {
    var s = item.slot;
    return '<tr>' +
      '<td><strong>Period ' + (s.periodNumber || s.period || '—') + '</strong></td>' +
      '<td>' + escapeHtml(s.className || 'Class') + '</td>' +
      '<td>' + escapeHtml(s.subjectName || s.subjectCode || '—') + '</td>' +
      '<td>' + escapeHtml(s.room || 'TBD') + '</td>' +
      '<td>' + escapeHtml(item.facultyName || 'Faculty') + '</td>' +
      '<td><strong>' + escapeHtml(s.substituteTeacherName || 'Substitute') + '</strong></td>' +
      '<td><span class="status-tag approved">' + escapeHtml(s.status || 'Assigned') + '</span></td>' +
      '<td>' + escapeHtml(s.assignedBy || 'HOD') + '</td>' +
    '</tr>';
  }).join('');
}

function renderFacultyLeaveUnresolvedTable(requests) {
  var tbody = document.getElementById('fl-unresolved-tbody');
  if (!tbody) return;

  var unresolvedSlots = [];
  requests.forEach(function (r) {
    (r.substitutions || []).forEach(function (s) {
      if (s.isUnresolved || s.status === 'rejected') {
        unresolvedSlots.push({
          leaveId: r._id || r.requestId,
          facultyName: r.teacherName,
          slot: s
        });
      }
    });
  });

  if (!unresolvedSlots.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="text-center">No unresolved slots. All teaching coverage secured! <re-icon icon="check-circle"></re-icon></td></tr>';
    return;
  }

  tbody.innerHTML = unresolvedSlots.map(function (item) {
    var s = item.slot;
    return '<tr>' +
      '<td>' + escapeHtml(formatDDMMYYYY(s.date)) + '</td>' +
      '<td><strong>Period ' + (s.periodNumber || s.period || '—') + '</strong></td>' +
      '<td>' + escapeHtml(s.className || 'Class') + (s.room ? (' (' + s.room + ')') : '') + '</td>' +
      '<td>' + escapeHtml(s.subjectName || s.subjectCode || '—') + '</td>' +
      '<td>' + escapeHtml(item.facultyName || 'Faculty') + '</td>' +
      '<td><span class="status-tag rejected"><re-icon icon="alert-triangle"></re-icon> ' + escapeHtml(s.declineReason || 'Substitute Declined') + '</span></td>' +
      '<td>' +
        '<button class="btn btn-sm btn-pri" onclick="openDirectAssignSubModal(\'' + item.leaveId + '\', \'' + (s._id || s.slotId || '') + '\', \'Period ' + (s.periodNumber || '') + ' · ' + escapeHtml(s.className || '') + '\')">' +
          '<re-icon icon="refresh" size="12"></re-icon> Assign Sub' +
        '</button>' +
      '</td>' +
    '</tr>';
  }).join('');
}

function switchFacultyLeaveTab(tab) {
  var tabs = ['pending', 'today', 'unresolved', 'calendar', 'policy'];
  tabs.forEach(function (t) {
    var btn = document.getElementById('tab-fl-' + t);
    var view = document.getElementById('fl-view-' + t);
    if (btn) {
      if (t === tab) btn.classList.add('act');
      else btn.classList.remove('act');
    }
    if (view) {
      view.style.display = (t === tab ? 'block' : 'none');
    }
  });

  if (tab === 'calendar') {
    loadFacultyLeaveCalendar();
  } else if (tab === 'policy') {
    loadFacultyLeavePolicyView();
  }
}

function loadFacultyLeaveCalendar() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.form('fl-calendar-container', 4);
  var container = document.getElementById('fl-calendar-container');
  if (!container) return;
  container.innerHTML = '<div class="card" style="padding:24px;text-align:center;color:var(--tmu);"><re-icon icon="calendar" size="24"></re-icon><div style="font-size:14px;font-weight:600;margin-top:8px;color:var(--td);">Faculty Leave Schedule</div><div style="font-size:12px;margin-top:4px;">No faculty scheduled on leave for this month outside today.</div></div>';
}

function loadFacultyLeavePolicyView() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.form('fl-policy-container', 4);
  var container = document.getElementById('fl-policy-container');
  if (!container) return;
  var token = getToken();
  var dept = (typeof selectedDeptFilter !== 'undefined' && selectedDeptFilter) || controllerContext?.deptCode || '';
  fetch('/api/leave/policy?deptCode=' + encodeURIComponent(dept), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    var pol = data.policy || data || {};
    var al = pol.allowances || {};
    var cl = al.casualLeave != null ? al.casualLeave : (pol.clQuota != null ? pol.clQuota : 12);
    var ml = al.medicalLeave != null ? al.medicalLeave : (pol.mlQuota != null ? pol.mlQuota : 10);
    var el = al.earnedLeave != null ? al.earnedLeave : (pol.elQuota != null ? pol.elQuota : 15);
    var aq = pol.annualLeaveQuota != null ? pol.annualLeaveQuota : 15;
    var thresh = pol.medicalDocThresholdDays != null ? pol.medicalDocThresholdDays : 3;
    var maxConsec = pol.maxConsecutiveLeaveDays != null ? pol.maxConsecutiveLeaveDays : 3;

    container.innerHTML = '<div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(200px, 1fr));gap:14px;">' +
      '<div class="card" style="padding:14px;"><div style="font-size:12px;color:var(--tmu);">Total Annual Quota</div><div style="font-size:22px;font-weight:700;color:var(--td);margin-top:4px;">' + aq + ' days</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:12px;color:var(--tmu);">Casual Leave (CL)</div><div style="font-size:22px;font-weight:700;color:var(--td);margin-top:4px;">' + cl + ' days</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:12px;color:var(--tmu);">Medical Leave (ML)</div><div style="font-size:22px;font-weight:700;color:var(--td);margin-top:4px;">' + ml + ' days</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:12px;color:var(--tmu);">Earned Leave (EL)</div><div style="font-size:22px;font-weight:700;color:var(--td);margin-top:4px;">' + el + ' days</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:12px;color:var(--tmu);">Max Consecutive Days</div><div style="font-size:22px;font-weight:700;color:var(--td);margin-top:4px;">' + maxConsec + ' days</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:12px;color:var(--tmu);">Medical Proof Threshold</div><div style="font-size:22px;font-weight:700;color:var(--td);margin-top:4px;">&gt; ' + thresh + ' days</div></div>' +
    '</div>' +
    '<div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap;">' +
      '<button class="btn btn-pri" onclick="nav(\'settings\')"><re-icon icon="settings" size="14"></re-icon> Configure Department Leave Policy</button>' +
      '<button class="btn btn-sec" onclick="openFacultyLeavePolicyModal()"><re-icon icon="edit" size="14"></re-icon> Quick Modal</button>' +
    '</div>';
  })
  .catch(function (err) {
    container.innerHTML = '<div style="padding:20px;color:var(--tmu);">Failed to load policy: ' + escapeHtml(err.message) + '</div>';
  });
}

function openFacultyLeaveReviewModal(id) {
  var title = document.getElementById('fl-rev-title');
  var sub = document.getElementById('fl-rev-sub');
  var body = document.getElementById('fl-rev-body');
  var actions = document.getElementById('fl-rev-actions');

  if (title) title.textContent = 'Faculty Leave Review';
  if (sub) sub.textContent = 'Request ID: ' + id;
  if (body) body.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.modal(4) : '';

  var modal = document.getElementById('m-fl-review');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }

  var token = getToken();
  fetch('/api/leave/faculty/' + id, {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    var req = data.leaveRequest || data;
    var isPrincipal = isCtrlPrincipal();

    if (body) {
      var subsHtml = (req.substitutions || []).map(function (s) {
        return '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;background:#f8fafc;border-radius:6px;border:1px solid #e2e8f0;font-size:12px;">' +
          '<div><strong>Period ' + (s.periodNumber || s.period || '—') + '</strong> · ' + escapeHtml(s.className || 'Class') + ' (' + escapeHtml(s.subjectName || s.subjectCode || '') + ')</div>' +
          '<div>Sub: <strong>' + escapeHtml(s.substituteTeacherName || 'None') + '</strong> <span class="status-tag ' + (s.status === 'accepted' ? 'approved' : 'pending') + '">' + escapeHtml(s.status || 'Pending') + '</span></div>' +
        '</div>';
      }).join('');

      body.innerHTML = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">' +
        '<div class="card" style="padding:12px;"><div style="font-size:11px;color:var(--tmu);">Faculty Applicant</div><div style="font-size:14px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(req.teacherName || 'Faculty') + '</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(req.deptCode || req.department || '') + '</div></div>' +
        '<div class="card" style="padding:12px;"><div style="font-size:11px;color:var(--tmu);">Leave Type &amp; Duration</div><div style="font-size:14px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(req.leaveType || 'Casual') + ' · ' + (req.daysCount || 1) + ' Day(s)</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(req.fromDate) + ' → ' + escapeHtml(req.toDate) + '</div></div>' +
      '</div>' +
      '<div class="card" style="padding:12px;"><div style="font-size:11px;color:var(--tmu);">Reason for Leave</div><div style="font-size:13px;color:var(--td);margin-top:4px;">' + escapeHtml(req.reason || 'None provided') + '</div></div>' +
      '<div><label style="font-size:12px;font-weight:700;color:#334155;display:block;margin-bottom:6px;">Teaching Coverage &amp; Substitutions:</label>' + (subsHtml || '<div style="color:var(--tmu);font-size:12px;">No substitution slots required for this period.</div>') + '</div>';
    }

    if (actions) {
      actions.innerHTML = '<button class="btn btn-sec" onclick="closeModal(\'m-fl-review\')">Close</button> ' +
        (canUseAutoSubDrawer() ? '<button class="btn btn-sec" style="border-color:var(--gK,#15803d);color:var(--gD,#14532d);" onclick="closeModal(\'m-fl-review\');openAutoSubDrawer(\'' + id + '\')"><re-icon icon="refresh" size="12"></re-icon> Auto-Sub Planner</button> ' : '') +
        '<button class="btn btn-sec" style="color:#d97706;" onclick="decideFacultyLeave(\'' + id + '\', \'return\')"><re-icon icon="undo" size="12"></re-icon> Return</button> ' +
        '<button class="btn btn-danger" onclick="decideFacultyLeave(\'' + id + '\', \'reject\')"><re-icon icon="x" size="12"></re-icon> Reject</button> ' +
        (isPrincipal
          ? '<button class="btn btn-pri" onclick="decideFacultyLeave(\'' + id + '\', \'principal-approve\')"><re-icon icon="check" size="12"></re-icon> Final Approval</button>'
          : '<button class="btn btn-pri" onclick="decideFacultyLeave(\'' + id + '\', \'permit\')"><re-icon icon="check" size="12"></re-icon> Permit &amp; Forward to Principal</button>');
    }
  })
  .catch(function (err) {
    if (body) body.innerHTML = '<div style="color:#ef4444;text-align:center;">Failed to load details: ' + escapeHtml(err.message) + '</div>';
  });
}

async function decideFacultyLeave(id, action, btnArg) {
  var btn = btnArg || ((typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest) ? event.target.closest('button') : null);
  var token = getToken();
  var endpoint = '';
  var bodyData = {};

  if (action === 'permit') {
    endpoint = '/api/leave/faculty/' + id + '/hod-permit';
    bodyData = { comment: 'Permitted and recommended by HOD' };
  } else if (action === 'reject') {
    var reason = await showPrompt('Enter reason for rejecting leave request:', '', 'Reject Leave');
    if (!reason || !reason.trim()) return;
    endpoint = '/api/leave/faculty/' + id + '/hod-reject';
    bodyData = { reason: reason.trim() };
  } else if (action === 'return') {
    var note = await showPrompt('Enter correction remarks to return to faculty:', '', 'Return Leave');
    if (!note || !note.trim()) return;
    endpoint = '/api/leave/faculty/' + id + '/hod-return';
    bodyData = { note: note.trim() };
  } else if (action === 'principal-approve') {
    endpoint = '/api/leave/faculty/' + id + '/principal-approve';
  }

  var busy = (action === 'reject') ? 'Rejecting…' : (action === 'return' ? 'Returning…' : 'Updating…');
  var done = (action === 'reject') ? 'Rejected' : (action === 'return' ? 'Returned' : 'Updated');
  var runReq = function () {
    return fetch(endpoint, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyData)
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      closeModal('m-fl-review');
      loadFacultyLeaveData();
      loadInboxData();
      if ((action === 'permit' || action === 'principal-approve') && canUseAutoSubDrawer()) {
        setTimeout(function () { openAutoSubDrawer(id); }, 180);
      }
      return res;
    });
  };
  (typeof withBtn === 'function' ? withBtn(btn, { busy: busy, done: done }, runReq) : runReq())
    .catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Unable to update the leave request right now', 'error', _dbErr);
    });
}

function quickPermitFacultyLeave(id) {
  decideFacultyLeave(id, 'permit');
}

function quickRejectFacultyLeave(id) {
  decideFacultyLeave(id, 'reject');
}

// ─── ONE-CLICK LEAVE → AUTO-SUBSTITUTION DRAWER (TTC & HOD ONLY) ────────────
var _autoSubState = { leaveId: null, leave: null, slots: [] };

function canUseAutoSubDrawer() {
  var u = null;
  try {
    u = (typeof currentUser !== 'undefined' && currentUser) || window._ctrlUser || JSON.parse(sessionStorage.getItem('eams_user') || sessionStorage.getItem('user') || 'null');
  } catch (_) {}
  if (!u) return false;
  var role = String(u.role || '').toLowerCase();
  var specials = Array.isArray(u.specials) ? u.specials : [];
  var hasSpec = function (k) { return specials.some(function (s) { return (typeof s === 'string' ? s : s && s.option) === k; }); };
  return Boolean(
    u.isHod || u.isActingHod || u.isTimeTableCoordinator || u.isPrincipal || u.isController || u.isSudo || u.isAdmin ||
    ['hod', 'principal', 'controller', 'sudo', 'admin'].indexOf(role) !== -1 ||
    hasSpec('isHod') || hasSpec('isTimeTableCoordinator') || hasSpec('isPrincipal') || hasSpec('isController')
  );
}

function openAutoSubDrawer(leaveId) {
  if (!canUseAutoSubDrawer()) {
    if (typeof dbToast === 'function') dbToast('Auto-Substitution Planner is restricted to HOD and Timetable Coordinator.', 'warn');
    return;
  }
  var modal = document.getElementById('m-auto-sub-drawer');
  var body = document.getElementById('auto-sub-body');
  var summary = document.getElementById('auto-sub-summary');
  var sub = document.getElementById('auto-sub-subtitle');
  if (!modal || !body) return;

  _autoSubState = { leaveId: leaveId, leave: null, slots: [] };
  modal.style.display = 'flex';
  if (summary) summary.innerHTML = '';
  if (sub) sub.textContent = 'Scanning production timetable periods and ranking free faculty…';
  body.innerHTML = '<div style="padding:32px;text-align:center;color:var(--tmu);">Loading affected periods &amp; free substitute candidates…</div>';

  var token = getToken();
  fetch('/api/substitution/leave-plan/' + encodeURIComponent(leaveId), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); })
  .then(function (data) {
    _autoSubState.leave = data.leave || null;
    _autoSubState.slots = Array.isArray(data.slots) ? data.slots : [];
    renderAutoSubDrawer();
  })
  .catch(function (err) {
    body.innerHTML = '<div style="padding:24px;text-align:center;color:#dc2626;font-size:13px;">' + escapeHtml(err && err.message ? err.message : 'Unable to load auto-substitution plan.') + '</div>';
  });
}

function closeAutoSubDrawer() {
  var modal = document.getElementById('m-auto-sub-drawer');
  if (modal) modal.style.display = 'none';
}

function renderAutoSubDrawer() {
  var body = document.getElementById('auto-sub-body');
  var summary = document.getElementById('auto-sub-summary');
  var sub = document.getElementById('auto-sub-subtitle');
  var sendBtn = document.getElementById('btn-auto-sub-send');
  if (!body) return;

  var lv = _autoSubState.leave || {};
  var slots = _autoSubState.slots || [];

  if (sub) {
    sub.textContent = (lv.teacherName || 'Faculty') + (lv.deptCode ? ' (' + lv.deptCode + ')' : '') +
      ' · ' + (lv.fromDate || '—') + (lv.toDate && lv.toDate !== lv.fromDate ? ' to ' + lv.toDate : '') +
      ' · ' + (lv.leaveType || 'Leave');
  }

  var cTotal = slots.length;
  var cAccepted = slots.filter(function (s) { return s.status === 'accepted' || s.status === 'confirmed'; }).length;
  var cPending = slots.filter(function (s) { return s.status === 'pending' || s.status === 'requested'; }).length;
  var cNeed = cTotal - cAccepted - cPending;

  if (summary) {
    summary.innerHTML =
      '<span style="padding:4px 10px;border-radius:12px;font-size:11.5px;font-weight:600;background:var(--gLt,#dcfce7);color:var(--gD,#14532d);">Affected Periods: ' + cTotal + '</span>' +
      '<span style="padding:4px 10px;border-radius:12px;font-size:11.5px;font-weight:600;background:#fef3c7;color:#92400e;">Needs Request: ' + cNeed + '</span>' +
      '<span style="padding:4px 10px;border-radius:12px;font-size:11.5px;font-weight:600;background:#e0f2fe;color:#075985;">Pending Approval: ' + cPending + '</span>' +
      '<span style="padding:4px 10px;border-radius:12px;font-size:11.5px;font-weight:600;background:#dcfce7;color:#166534;">Approved &amp; Matrix Synced: ' + cAccepted + '</span>';
  }

  if (!slots.length) {
    body.innerHTML = '<div style="padding:32px;text-align:center;color:var(--tmu);font-size:13px;">No scheduled timetable periods found for ' + escapeHtml(lv.teacherName || 'this teacher') + ' during the leave dates.</div>';
    if (sendBtn) sendBtn.disabled = true;
    return;
  }

  var hasSelectable = false;
  body.innerHTML = slots.map(function (sl, idx) {
    var st = String(sl.status || 'unassigned').toLowerCase();
    var isApproved = (st === 'accepted' || st === 'confirmed');
    var isPending = (st === 'pending' || st === 'requested');
    var badgeLabel = isApproved ? 'Approved · Matrix Synced' : (isPending ? 'Pending Teacher Approval' : (st === 'rejected' ? 'Declined · Reassign' : 'Unassigned'));
    var badgeStyle = isApproved
      ? 'background:#dcfce7;color:#166534;'
      : (isPending ? 'background:#e0f2fe;color:#075985;' : (st === 'rejected' ? 'background:#fee2e2;color:#b91c1c;' : 'background:#fef3c7;color:#92400e;'));

    var cands = Array.isArray(sl.candidates) ? sl.candidates : [];
    var pickerHtml = '';
    if (isApproved) {
      pickerHtml = '<div style="font-size:12.5px;font-weight:600;color:var(--gD,#14532d);">Covered by: ' + escapeHtml(sl.substituteTeacherName || sl.substituteTeacherTrackId || 'Substitute') + '</div>';
    } else {
      hasSelectable = true;
      var selectedTrack = sl.substituteTeacherTrackId || (cands[0] && (cands[0].trackId || cands[0].teacherTrackId)) || '';
      var optsHtml = '<option value="">— Skip / Do not request —</option>';
      cands.forEach(function (c, cIdx) {
        var tid = c.trackId || c.teacherTrackId || c._id || '';
        var tname = c.fullName || c.name || tid;
        var dept = c.deptCode || c.department || '';
        var load = (c.todayPeriods != null) ? (' · ' + c.todayPeriods + 'p today') : ((c.dailyLoad != null) ? (' · ' + c.dailyLoad + 'p today') : '');
        var tag = cIdx === 0 ? ' ★ Top Match' : '';
        var selAttr = (tid && tid === selectedTrack) ? ' selected' : '';
        optsHtml += '<option value="' + escapeHtml(tid) + '"' + selAttr + '>' + escapeHtml(tname + (dept ? ' (' + dept + ')' : '') + load + tag) + '</option>';
      });
      if (selectedTrack && !cands.some(function (c) { return (c.trackId || c.teacherTrackId || c._id) === selectedTrack; })) {
        optsHtml += '<option value="' + escapeHtml(selectedTrack) + '" selected>' + escapeHtml(sl.substituteTeacherName || selectedTrack) + ' (Currently Requested)</option>';
      }
      pickerHtml = '<select class="form-input form-input-sm auto-sub-select" data-slot-idx="' + idx + '" style="min-width:240px;font-size:12.5px;border-color:var(--br,#cfe0d1);">' + optsHtml + '</select>';
    }

    return '<div style="background:#ffffff;border:1px solid var(--br,#d7e3d8);border-radius:12px;padding:12px 14px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">' +
      '<div style="min-width:220px;flex:1;">' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
          '<span style="font-weight:700;color:var(--gD,#14532d);font-size:13px;">' + escapeHtml(sl.date) + ' (' + escapeHtml((sl.day || '').slice(0, 3)) + ') · P' + escapeHtml(sl.periodNumber) + '</span>' +
          '<span style="padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;' + badgeStyle + '">' + badgeLabel + '</span>' +
        '</div>' +
        '<div style="font-size:12.5px;color:var(--td,#1f2937);margin-top:4px;">' +
          '<strong>' + escapeHtml(sl.className || 'Class') + '</strong> · ' + escapeHtml(sl.subjectName || 'Subject') +
          (sl.hallNo ? ' · <span style="color:var(--tmu);">Room ' + escapeHtml(sl.hallNo) + '</span>' : '') +
        '</div>' +
        (sl.rejectionReason ? '<div style="font-size:11.5px;color:#b91c1c;margin-top:2px;">Previous decline: ' + escapeHtml(sl.rejectionReason) + '</div>' : '') +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:8px;">' + pickerHtml + '</div>' +
    '</div>';
  }).join('');

  if (sendBtn) sendBtn.disabled = !hasSelectable;
}

function submitAutoSubRequests(btnArg) {
  var selects = document.querySelectorAll('#auto-sub-body .auto-sub-select');
  var assignments = [];
  selects.forEach(function (sel) {
    var val = sel.value;
    if (!val) return;
    var idx = Number(sel.getAttribute('data-slot-idx'));
    var sl = _autoSubState.slots[idx];
    if (!sl) return;
    assignments.push({
      slotId: sl.slotId || null,
      date: sl.date,
      day: sl.day || '',
      periodNumber: sl.periodNumber,
      classId: sl.classId || null,
      className: sl.className || '',
      subjectName: sl.subjectName || '',
      subjectCode: sl.subjectCode || '',
      hallNo: sl.hallNo || '',
      substituteTrackId: val
    });
  });

  if (!assignments.length) {
    if (typeof dbToast === 'function') dbToast('Select at least one substitute teacher to send requests.', 'warn');
    return;
  }

  var token = getToken();
  var runReq = function () {
    return fetch('/api/substitution/leave-request-batch', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ leaveId: _autoSubState.leaveId, assignments: assignments })
    })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); })
    .then(function (res) {
      if (typeof dbToast === 'function') dbToast(res.message || 'Substitution requests sent!', 'success');
      loadFacultyLeaveData();
      loadInboxData();
      openAutoSubDrawer(_autoSubState.leaveId);
      return res;
    });
  };

  (typeof withBtn === 'function' ? withBtn(btnArg, { busy: 'Sending…', done: 'Sent' }, runReq) : runReq())
    .catch(function (err) {
      if (typeof dbToast === 'function') dbToast(err && err.message ? err.message : 'Failed to send substitution requests.', 'error');
    });
}


function openDirectAssignSubModal(leaveId, slotId, details) {
  _pendingDirectAssign = { leaveId: leaveId, slotId: slotId };
  var info = document.getElementById('fl-assign-sub-info');
  if (info) info.textContent = details || 'Select substitute faculty for teaching coverage';

  var list = document.getElementById('fl-sub-candidates-list');
  if (list) list.innerHTML = '<div style="text-align:center;color:#64748b;font-size:12px;padding:12px;"><div class="spin" style="margin:0 auto 10px;"></div>Searching free teachers…</div>';

  var modal = document.getElementById('m-fl-assign-sub');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }

  var token = getToken();
  fetch('/api/substitution/free-teachers?period=1&date=' + todayIST(), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    var candidates = data.candidates || [];
    if (!candidates.length) {
      if (list) list.innerHTML = '<div style="text-align:center;color:#64748b;font-size:12px;padding:12px;">No free faculty members available for this slot.</div>';
      return;
    }
    if (list) {
      list.innerHTML = candidates.map(function (c) {
        var trackId = c.trackId || c._id;
        return '<label style="display:flex;align-items:center;gap:10px;padding:8px 10px;background:#fff;border:1px solid #e2e8f0;border-radius:6px;cursor:pointer;">' +
          '<input type="radio" name="fl-assign-sub-radio" value="' + trackId + '">' +
          '<div>' +
            '<div style="font-size:13px;font-weight:700;color:#0f172a;">' + escapeHtml(c.name || c.fullName) + '</div>' +
            '<div style="font-size:11.5px;color:#64748b;">' + escapeHtml(c.deptCode || c.department || '') + ' · ' + escapeHtml(c.designation || 'Faculty') + '</div>' +
          '</div>' +
        '</label>';
      }).join('');
    }
  })
  .catch(function (err) {
    if (list) list.innerHTML = '<div style="text-align:center;color:#ef4444;font-size:12px;padding:12px;">Failed to find faculty: ' + escapeHtml(err.message) + '</div>';
  });
}

function confirmDirectAssignSub() {
  if (!_pendingDirectAssign) return;
  var radio = document.querySelector('input[name="fl-assign-sub-radio"]:checked');
  if (!radio) {
    dbToast('Please select a substitute faculty member.');
    return;
  }
  var reason = document.getElementById('fl-assign-reason')?.value || '';
  var token = getToken();
  var btn = document.getElementById('btn-confirm-assign-sub');

  withBtn(btn, {
    busy: 'Confirming Assignment…',
    done: 'Confirmed Assignment',
    doneMs: 700,
    onDone: function () { closeModal('m-fl-assign-sub'); }
  }, function () {
    return fetch('/api/substitution/direct-assign', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leaveId: _pendingDirectAssign.leaveId,
        slotId: _pendingDirectAssign.slotId,
        substituteTrackId: radio.value,
        reason: reason.trim()
      })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      loadFacultyLeaveData();
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('We couldn’t assign the substitute just now', 'error', _dbErr);
  });
}

function openFacultyLeavePolicyModal() {
  var modal = document.getElementById('m-fl-policy-edit');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }
  var sub = document.getElementById('fl-policy-sub');
  if (sub) sub.textContent = 'Department: ' + (controllerContext?.deptCode || 'Department');

  var token = getToken();
  fetch('/api/leave/policy?deptCode=' + encodeURIComponent(controllerContext?.deptCode || ''), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    var p = data.policy || data || {};
    var cl = document.getElementById('pol-cl');
    if (cl) cl.value = p.clQuota != null ? p.clQuota : 12;
    var ml = document.getElementById('pol-ml');
    if (ml) ml.value = p.mlQuota != null ? p.mlQuota : 10;
    var el = document.getElementById('pol-el');
    if (el) el.value = p.elQuota != null ? p.elQuota : 15;
    var thresh = document.getElementById('pol-threshold');
    if (thresh) thresh.value = p.medicalDocThresholdDays != null ? p.medicalDocThresholdDays : 3;
    var cf = document.getElementById('pol-carry-forward');
    if (cf) cf.checked = !!p.allowCarryForward;
  });
}

function saveDepartmentLeavePolicy() {
  var cl = Number(document.getElementById('pol-cl')?.value) || 12;
  var ml = Number(document.getElementById('pol-ml')?.value) || 10;
  var el = Number(document.getElementById('pol-el')?.value) || 15;
  var thresh = Number(document.getElementById('pol-threshold')?.value) || 3;
  var cf = document.getElementById('pol-carry-forward')?.checked || false;
  var reason = document.getElementById('pol-reason')?.value || '';

  if (!reason.trim()) {
    dbToast('Please provide a reason for policy revision.');
    return;
  }

  var token = getToken();
  var btn = document.getElementById('btn-save-fl-policy');
  withBtn(btn, {
    busy: 'Saving Policy…',
    done: 'Saved Policy',
    doneMs: 700,
    onDone: function () { closeModal('m-fl-policy-edit'); }
  }, function () {
    return fetch('/api/leave/policy', {
      method: 'PUT',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deptCode: controllerContext?.deptCode || 'CSE',
        clQuota: cl,
        mlQuota: ml,
        elQuota: el,
        medicalDocThresholdDays: thresh,
        allowCarryForward: cf,
        reason: reason.trim()
      })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t save the leave policy', 'error', _dbErr);
  });
}

// ── DEPARTMENT SETTINGS & LEAVE POLICY ─
var _currentDeptPolicy = null;
var _institutionalDefaults = null;

function loadDeptSettings() {
  var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
    ? event.target.closest('button[onclick*="loadDeptSettings"]')
    : null;
  var token = getToken();
  var dept = (typeof selectedDeptFilter !== 'undefined' && selectedDeptFilter) || controllerContext?.deptCode || '';
  var scopeTitle = document.getElementById('dept-policy-scope-title');
  if (scopeTitle) {
    scopeTitle.textContent = 'Department Jurisdiction: ' + (dept || 'All Departments');
  }

  var runLoad = function () {
    return fetch('/api/leave/policy?deptCode=' + encodeURIComponent(dept), {
      headers: { 'Authorization': 'Bearer ' + token }
    })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (data) {
      var p = data.policy || {};
      _currentDeptPolicy = p;
      _institutionalDefaults = data.defaults || {};

      var revBadge = document.getElementById('dept-policy-rev-badge');
      if (revBadge) {
        revBadge.textContent = 'Revision ' + (p.revision || 1);
      }

      var aqEl = document.getElementById('dept-pol-annual-quota');
      if (aqEl) aqEl.value = p.annualLeaveQuota != null ? p.annualLeaveQuota : (_institutionalDefaults.annualLeaveQuota ?? 15);

      var clEl = document.getElementById('dept-pol-cl');
      if (clEl) clEl.value = (p.allowances && p.allowances.casualLeave != null) ? p.allowances.casualLeave : (p.clQuota != null ? p.clQuota : (_institutionalDefaults.casualLeaveAllowance ?? 12));

      var mlEl = document.getElementById('dept-pol-ml');
      if (mlEl) mlEl.value = (p.allowances && p.allowances.medicalLeave != null) ? p.allowances.medicalLeave : (p.mlQuota != null ? p.mlQuota : (_institutionalDefaults.medicalLeaveAllowance ?? 10));

      var elEl = document.getElementById('dept-pol-el');
      if (elEl) elEl.value = (p.allowances && p.allowances.earnedLeave != null) ? p.allowances.earnedLeave : (p.elQuota != null ? p.elQuota : (_institutionalDefaults.earnedLeaveAllowance ?? 15));

      var cfEl = document.getElementById('dept-pol-carry-forward');
      if (cfEl) cfEl.checked = p.carryForwardEarned != null ? !!p.carryForwardEarned : (p.allowCarryForward != null ? !!p.allowCarryForward : !!_institutionalDefaults.carryForward);

      var mcEl = document.getElementById('dept-pol-max-consec');
      if (mcEl) mcEl.value = p.maxConsecutiveLeaveDays != null ? p.maxConsecutiveLeaveDays : (_institutionalDefaults.maxConsecutiveLeaveDays ?? 3);

      var dtEl = document.getElementById('dept-pol-doc-thresh');
      if (dtEl) dtEl.value = p.medicalDocThresholdDays != null ? p.medicalDocThresholdDays : (_institutionalDefaults.medicalDocThresholdDays ?? 3);

      var rsEl = document.getElementById('dept-pol-require-sub');
      if (rsEl) rsEl.checked = p.requireSubstitution != null ? !!p.requireSubstitution : (_institutionalDefaults.requireSubstitution !== false);

      var apEl = document.getElementById('dept-pol-allow-period');
      if (apEl) apEl.checked = p.allowPeriodLeave != null ? !!p.allowPeriodLeave : (_institutionalDefaults.allowPeriodLeave !== false);

      var aeEl = document.getElementById('dept-pol-auto-escalate');
      if (aeEl) aeEl.checked = p.autoEscalatePrincipal != null ? !!p.autoEscalatePrincipal : !!_institutionalDefaults.autoEscalatePrincipal;

      var reasonEl = document.getElementById('dept-pol-reason');
      if (reasonEl) reasonEl.value = '';

      renderDeptPolicyHistory(p.history || []);
      return data;
    });
  };
  (btn && typeof withBtn === 'function' ? withBtn(btn, { busy: 'Loading…', done: 'Loaded' }, runLoad) : runLoad())
    .catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('We couldn’t load the leave policy just now', 'error', _dbErr);
    });
}

function renderDeptPolicyHistory(history) {
  var tbody = document.getElementById('dept-policy-history-tbody');
  if (!tbody) return;

  if (!history || !history.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center" style="padding:20px;color:var(--tmu);">No previous revisions recorded. Current policy is Revision 1.</td></tr>';
    return;
  }

  tbody.innerHTML = history.slice().reverse().map(function (h) {
    var dateStr = h.revisedAt ? new Date(h.revisedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
    var revBy = (h.revisedBy && (h.revisedBy.name || h.revisedBy.role)) ? (escapeHtml(h.revisedBy.name || '') + ' (' + escapeHtml(h.revisedBy.role || 'HOD') + ')') : 'Administrator';
    var al = h.allowances || {};
    var quotaStr = 'Annual: ' + (h.annualLeaveQuota || 15) + ' | CL: ' + (al.casualLeave != null ? al.casualLeave : 12) + ', ML: ' + (al.medicalLeave != null ? al.medicalLeave : 10) + ', EL: ' + (al.earnedLeave != null ? al.earnedLeave : 15);
    var rules = [];
    if (h.maxConsecutiveLeaveDays != null) rules.push('Max ' + h.maxConsecutiveLeaveDays + 'd consec');
    if (h.medicalDocThresholdDays != null) rules.push('ML doc &gt;' + h.medicalDocThresholdDays + 'd');
    if (h.requireSubstitution) rules.push('Sub required');
    if (h.allowPeriodLeave) rules.push('Period leave ok');
    if (h.carryForwardEarned) rules.push('EL carry forward');
    if (h.autoEscalatePrincipal) rules.push('Auto escalate');
    var rulesStr = rules.join(' · ') || 'Default rules';

    return '<tr>' +
      '<td><span class="status-tag" style="background:#f1f5f9;color:#334155;font-weight:700;">Rev ' + (h.revision || '—') + '</span></td>' +
      '<td>' + dateStr + '</td>' +
      '<td>' + revBy + '</td>' +
      '<td><code>' + quotaStr + '</code></td>' +
      '<td style="font-size:12px;">' + rulesStr + '</td>' +
      '<td style="font-size:12px;color:var(--td);">' + escapeHtml(h.reason || 'Routine revision') + '</td>' +
    '</tr>';
  }).join('');
}

function saveDeptPolicySettings() {
  if (isCtrlPrincipal()) {
    dbToast('Department leave policy configuration is reserved for departmental HoD jurisdiction.', 'warning');
    return;
  }
  var dept = (typeof selectedDeptFilter !== 'undefined' && selectedDeptFilter) || controllerContext?.deptCode || '';
  if (!dept) {
    dbToast('Department code could not be determined.', 'error');
    return;
  }

  var reasonEl = document.getElementById('dept-pol-reason');
  var reason = reasonEl ? reasonEl.value.trim() : '';
  if (!reason) {
    dbToast('Please provide an operational revision reason for the audit trail.', 'warning');
    if (reasonEl) reasonEl.focus();
    return;
  }

  var annualQuota = Number(document.getElementById('dept-pol-annual-quota')?.value) || 15;
  var cl = Number(document.getElementById('dept-pol-cl')?.value) || 12;
  var ml = Number(document.getElementById('dept-pol-ml')?.value) || 10;
  var el = Number(document.getElementById('dept-pol-el')?.value) || 15;
  var carryForward = document.getElementById('dept-pol-carry-forward')?.checked || false;
  var maxConsec = Number(document.getElementById('dept-pol-max-consec')?.value) || 3;
  var docThresh = Number(document.getElementById('dept-pol-doc-thresh')?.value) || 3;
  var requireSub = document.getElementById('dept-pol-require-sub')?.checked || false;
  var allowPeriod = document.getElementById('dept-pol-allow-period')?.checked || false;
  var autoEscalate = document.getElementById('dept-pol-auto-escalate')?.checked || false;

  var token = getToken();
  var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="saveDeptPolicySettings"]');
  withBtn(btn, { busy: 'Saving Policy…', done: 'Saved Policy' }, function () {
    return fetch('/api/leave/policy', {
      method: 'PUT',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deptCode: dept,
        annualLeaveQuota: annualQuota,
        allowances: {
          casualLeave: cl,
          medicalLeave: ml,
          earnedLeave: el
        },
        carryForwardEarned: carryForward,
        maxConsecutiveLeaveDays: maxConsec,
        medicalDocThresholdDays: docThresh,
        requireSubstitution: requireSub,
        allowPeriodLeave: allowPeriod,
        autoEscalatePrincipal: autoEscalate,
        reason: reason
      })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      loadDeptSettings();
      if (typeof loadFacultyLeavePolicyView === 'function') {
        loadFacultyLeavePolicyView();
      }
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t save the leave policy', 'error', _dbErr);
  });
}

function resetDeptPolicyToDefaults() {
  if (!_institutionalDefaults) {
    dbToast('Institutional defaults not available.', 'warning');
    return;
  }
  var defs = _institutionalDefaults;
  var aqEl = document.getElementById('dept-pol-annual-quota');
  if (aqEl) aqEl.value = defs.annualLeaveQuota ?? 15;
  var clEl = document.getElementById('dept-pol-cl');
  if (clEl) clEl.value = defs.casualLeaveAllowance ?? 12;
  var mlEl = document.getElementById('dept-pol-ml');
  if (mlEl) mlEl.value = defs.medicalLeaveAllowance ?? 10;
  var elEl = document.getElementById('dept-pol-el');
  if (elEl) elEl.value = defs.earnedLeaveAllowance ?? 15;
  var cfEl = document.getElementById('dept-pol-carry-forward');
  if (cfEl) cfEl.checked = !!defs.carryForward;
  var mcEl = document.getElementById('dept-pol-max-consec');
  if (mcEl) mcEl.value = defs.maxConsecutiveLeaveDays ?? 3;
  var dtEl = document.getElementById('dept-pol-doc-thresh');
  if (dtEl) dtEl.value = defs.medicalDocThresholdDays ?? 3;
  var rsEl = document.getElementById('dept-pol-require-sub');
  if (rsEl) rsEl.checked = defs.requireSubstitution !== false;
  var apEl = document.getElementById('dept-pol-allow-period');
  if (apEl) apEl.checked = defs.allowPeriodLeave !== false;
  var aeEl = document.getElementById('dept-pol-auto-escalate');
  if (aeEl) aeEl.checked = !!defs.autoEscalatePrincipal;

  var reasonEl = document.getElementById('dept-pol-reason');
  if (reasonEl) reasonEl.value = 'Reset to institutional defaults';
  dbToast('Populated fields with institutional default settings. Click "Save & Apply Policy" to commit.', 'info');
}

window.loadDeptSettings = loadDeptSettings;
window.saveDeptPolicySettings = saveDeptPolicySettings;
window.resetDeptPolicyToDefaults = resetDeptPolicyToDefaults;

// ── ACADEMIC PARTICIPATION COMMAND CENTRE ───
var _cachedParticipationRecords = [];
var _pendingODRevocationId = null;

function loadParticipationTracker() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('part-roster-tbody', 7, 6);
  var token = getToken();
  var search = document.getElementById('part-filter-search')?.value || '';
  var type = document.getElementById('part-filter-type')?.value || '';
  var level = document.getElementById('part-filter-level')?.value || '';
  var status = document.getElementById('part-filter-status')?.value || '';

  var url = '/api/participation/tracker?_t=' + Date.now();
  if (search) url += '&search=' + encodeURIComponent(search);
  if (type) url += '&type=' + encodeURIComponent(type);
  if (level) url += '&level=' + encodeURIComponent(level);
  if (status) url += '&status=' + encodeURIComponent(status);
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('part-roster-tbody');
  if (tbody) tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(10, 5) : '';

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var summary = data.summary || {};
      _cachedParticipationRecords = data.records || [];

      var setVal = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = v != null ? v : 0; };
      setVal('part-kpi-total', summary.total);
      setVal('part-kpi-pending', summary.pending);
      setVal('part-kpi-approved', summary.approved);
      setVal('part-kpi-principal', summary.awaitingPrincipal);
      setVal('part-kpi-completed', summary.completed);
      setVal('part-kpi-verified', summary.verified);
      setVal('part-kpi-certificates', summary.certificates);
      setVal('part-kpi-winners', summary.winners);

      var sbBadge = document.getElementById('sb-part-badge');
      if (sbBadge) {
        sbBadge.textContent = summary.pending || 0;
        sbBadge.style.display = (summary.pending > 0 ? 'inline-block' : 'none');
      }

      renderParticipationRosterTable(_cachedParticipationRecords);
      renderParticipationEventsTable(_cachedParticipationRecords);
      renderParticipationStudentsTable(_cachedParticipationRecords);
      renderParticipationQueueTable(_cachedParticipationRecords);
      renderParticipationCharts(data.charts || {});
    })
    .catch(function (err) {
      console.error('[Participation Load Error]:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="10" class="text-center">Failed to load records: ' + escapeHtml(err.message) + '</td></tr>';
    });
}

function renderParticipationRosterTable(records) {
  var tbody = document.getElementById('part-roster-tbody');
  if (!tbody) return;

  if (!records.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="text-center">No academic participation or OD records found.</td></tr>';
    return;
  }

  tbody.innerHTML = records.map(function (r) {
    var id = r._id || r.requestId;
    var evt = r.eventDetails || {};
    var dates = (Array.isArray(r.dates) && r.dates.length) ? formatDatesDDMMYYYY(r.dates) : (evt.startDate === evt.endDate ? formatDDMMYYYY(evt.startDate) : (formatDDMMYYYY(evt.startDate) + ' → ' + formatDDMMYYYY(evt.endDate)));

    var statusCol = r.status === 'approved' ? '#059669' : r.status === 'pending' ? '#d97706' : r.status === 'completed' ? '#2563eb' : '#dc2626';
    var statusBg = r.status === 'approved' ? '#ecfdf5' : r.status === 'pending' ? '#fffbeb' : r.status === 'completed' ? '#eff6ff' : '#fef2f2';

    var actionsHtml = '<button class="btn btn-sm btn-sec" onclick="openODDetailModal(\'' + id + '\')"><re-icon icon="search" size="12"></re-icon> View</button>';
    if (r.status === 'pending') {
      actionsHtml += ' <button class="btn btn-sm btn-pri" onclick="approveOD(\'' + id + '\')"><re-icon icon="check" size="12"></re-icon></button>';
      actionsHtml += ' <button class="btn btn-sm btn-danger" onclick="rejectOD(\'' + id + '\')"><re-icon icon="x" size="12"></re-icon></button>';
    } else if (r.status === 'approved') {
      actionsHtml += ' <button class="btn btn-sm btn-danger" onclick="openRejectODModal(\'' + id + '\')" title="Revoke Approved OD"><re-icon icon="alert-triangle" size="12"></re-icon> Revoke</button>';
    }

    var scorePill = r.odVerificationScore != null
      ? '<span class="badge" style="background:#e0e7ff;color:#4338ca;font-weight:700;">' + r.odVerificationScore + ' pts</span>'
      : '<span style="color:#94a3b8;">—</span>';

    return '<tr>' +
      '<td><span class="badge" style="background:#f1f5f9;color:#334155;font-weight:700;">' + escapeHtml(r.requestId || id) + '</span></td>' +
      '<td><strong>' + escapeHtml(r.studentName || 'Student') + '</strong><br><small style="color:var(--tmu);">' + escapeHtml(r.studentRegNo || '') + '</small></td>' +
      '<td>' + escapeHtml(r.className || '') + ' · ' + escapeHtml(r.deptCode || '') + '</td>' +
      '<td><strong>' + escapeHtml(evt.name || 'Event') + '</strong><br><small style="color:var(--tmu);">' + escapeHtml(evt.organizer || '') + '</small></td>' +
      '<td>' + escapeHtml(evt.type || 'Technical') + ' (' + escapeHtml(evt.level || 'College') + ')</td>' +
      '<td>' + escapeHtml(dates) + '</td>' +
      '<td><span class="badge" style="background:' + statusBg + ';color:' + statusCol + ';font-weight:700;">' + escapeHtml(r.status || 'pending') + '</span></td>' +
      '<td>' + escapeHtml(r.outcome?.primaryOutcome || 'Pending Verification') + '</td>' +
      '<td>' + scorePill + '</td>' +
      '<td><div style="display:flex;gap:4px;">' + actionsHtml + '</div></td>' +
    '</tr>';
  }).join('');
}

function renderParticipationEventsTable(records) {
  var tbody = document.getElementById('part-events-tbody');
  if (!tbody) return;

  var eventsMap = {};
  records.forEach(function (r) {
    var e = r.eventDetails || {};
    var name = e.name || 'Untitled Event';
    if (!eventsMap[name]) {
      eventsMap[name] = {
        name: name,
        organizer: e.organizer || '—',
        type: e.type || 'Technical',
        level: e.level || 'College',
        dates: (e.startDate ? formatDDMMYYYY(e.startDate) : '') + (e.endDate ? (' → ' + formatDDMMYYYY(e.endDate)) : ''),
        participants: 0,
        approved: 0,
        verified: 0,
        certificates: 0
      };
    }
    eventsMap[name].participants++;
    if (r.status === 'approved' || r.status === 'completed') eventsMap[name].approved++;
    if (r.verification?.status === 'verified') eventsMap[name].verified++;
    if (r.outcome?.evidence?.driveFileId || r.outcome?.evidence?.webViewLink) eventsMap[name].certificates++;
  });

  var list = Object.values(eventsMap);
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center">No academic events tracked.</td></tr>';
    return;
  }

  tbody.innerHTML = list.map(function (ev) {
    return '<tr>' +
      '<td><strong>' + escapeHtml(ev.name) + '</strong></td>' +
      '<td>' + escapeHtml(ev.organizer) + '</td>' +
      '<td>' + escapeHtml(ev.type) + ' (' + escapeHtml(ev.level) + ')</td>' +
      '<td>' + escapeHtml(ev.dates) + '</td>' +
      '<td><strong>' + ev.participants + '</strong></td>' +
      '<td><span style="color:#059669;font-weight:700;">' + ev.approved + '</span></td>' +
      '<td><span style="color:#0891b2;font-weight:700;">' + ev.verified + '</span></td>' +
      '<td>' + ev.certificates + '</td>' +
      '<td><button class="btn btn-sm btn-sec" onclick="filterByEventName(\'' + escapeHtml(ev.name) + '\')"><re-icon icon="search" size="12"></re-icon> View Students</button></td>' +
    '</tr>';
  }).join('');
}

function filterByEventName(name) {
  var searchInput = document.getElementById('part-filter-search');
  if (searchInput) searchInput.value = name;
  switchParticipationTab('roster');
  loadParticipationTracker();
}

function renderParticipationStudentsTable(records) {
  var tbody = document.getElementById('part-students-tbody');
  if (!tbody) return;

  var stuMap = {};
  records.forEach(function (r) {
    var key = r.studentRegNo || r.studentTrackId || r.studentName;
    if (!stuMap[key]) {
      stuMap[key] = {
        name: r.studentName,
        regNo: r.studentRegNo || '—',
        classDept: (r.className || '') + ' · ' + (r.deptCode || ''),
        total: 0,
        verified: 0,
        certificates: 0,
        wins: 0,
        score: 0
      };
    }
    stuMap[key].total++;
    if (r.verification?.status === 'verified') stuMap[key].verified++;
    if (r.outcome?.evidence?.driveFileId || r.outcome?.evidence?.webViewLink) stuMap[key].certificates++;
    if (['Winner', 'Runner-Up', 'Finalist'].includes(r.outcome?.primaryOutcome)) stuMap[key].wins++;
    if (r.odVerificationScore) stuMap[key].score += r.odVerificationScore;
  });

  var list = Object.values(stuMap);
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center">No student participation profiles found.</td></tr>';
    return;
  }

  tbody.innerHTML = list.map(function (s) {
    return '<tr>' +
      '<td><strong>' + escapeHtml(s.name) + '</strong></td>' +
      '<td>' + escapeHtml(s.regNo) + '</td>' +
      '<td>' + escapeHtml(s.classDept) + '</td>' +
      '<td><strong>' + s.total + '</strong></td>' +
      '<td><span style="color:#0891b2;font-weight:700;">' + s.verified + '</span></td>' +
      '<td>' + s.certificates + '</td>' +
      '<td><span style="color:#ca8a04;font-weight:700;">' + s.wins + '</span></td>' +
      '<td><span class="badge" style="background:#e0e7ff;color:#4338ca;font-weight:700;">' + s.score + ' pts</span></td>' +
      '<td><button class="btn btn-sm btn-sec" onclick="filterByEventName(\'' + escapeHtml(s.name) + '\')"><re-icon icon="search" size="12"></re-icon> Activities</button></td>' +
    '</tr>';
  }).join('');
}

function renderParticipationQueueTable(records) {
  var tbody = document.getElementById('part-queue-tbody');
  if (!tbody) return;

  var queue = records.filter(function (r) {
    return r.status === 'pending' || r.status === 'evidence_overdue' || r.status === 'awaiting_outcome';
  });

  if (!queue.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="text-center">No pending authorizations or overdue evidence in queue. <re-icon icon="check-circle"></re-icon></td></tr>';
    return;
  }

  tbody.innerHTML = queue.map(function (r) {
    var id = r._id || r.requestId;
    var evt = r.eventDetails || {};
    var dates = (Array.isArray(r.dates) && r.dates.length) ? formatDatesDDMMYYYY(r.dates) : (evt.startDate === evt.endDate ? formatDDMMYYYY(evt.startDate) : (formatDDMMYYYY(evt.startDate) + ' → ' + formatDDMMYYYY(evt.endDate)));

    var stageBadge = r.currentStage === 'principal'
      ? '<span class="chip chip-purple">Awaiting Principal</span>'
      : r.status === 'evidence_overdue'
        ? '<span class="status-tag rejected">Evidence Overdue</span>'
        : '<span class="chip chip-yellow">HOD Review</span>';

    return '<tr>' +
      '<td><span class="badge" style="background:#f1f5f9;color:#334155;font-weight:700;">' + escapeHtml(r.requestId || id) + '</span></td>' +
      '<td><strong>' + escapeHtml(r.studentName) + '</strong> (' + escapeHtml(r.studentRegNo || '') + ')</td>' +
      '<td>' + escapeHtml(evt.name || 'Event') + '</td>' +
      '<td>' + escapeHtml(dates) + '</td>' +
      '<td>' + stageBadge + '</td>' +
      '<td><span class="badge" style="background:#e0e7ff;color:#4338ca;font-weight:700;">' + (r.odVerificationScore || 0) + ' pts</span></td>' +
      '<td>' +
        '<div style="display:flex;gap:4px;">' +
          '<button class="btn btn-sm btn-sec" onclick="openODDetailModal(\'' + id + '\')">Details</button> ' +
          (r.status === 'pending' ? '<button class="btn btn-sm btn-pri" onclick="approveOD(\'' + id + '\')">Approve</button>' : '') +
          (r.status === 'evidence_overdue' ? '<button class="btn btn-sm btn-danger" onclick="openRejectODModal(\'' + id + '\')">Revoke</button>' : '') +
        '</div>' +
      '</td>' +
    '</tr>';
  }).join('');
}

function renderParticipationCharts(charts) {
  function renderSvgBarChart(containerId, dataMap, barColor) {
    var el = document.getElementById(containerId);
    if (!el) return;
    var entries = Object.entries(dataMap || {});
    if (!entries.length) {
      el.innerHTML = '<div style="padding:40px;text-align:center;color:#94a3b8;font-size:12px;">No distribution data available yet.</div>';
      return;
    }
    var maxVal = Math.max.apply(null, entries.map(function (e) { return e[1]; })) || 1;
    var barsHtml = entries.map(function (e) {
      var label = e[0];
      var count = e[1];
      var pct = Math.max(8, Math.round((count / maxVal) * 100));
      return '<div style="margin-bottom:8px;">' +
        '<div style="display:flex;justify-content:space-between;font-size:11.5px;color:#334155;margin-bottom:2px;">' +
          '<span>' + escapeHtml(label) + '</span>' +
          '<strong>' + count + '</strong>' +
        '</div>' +
        '<div style="background:#e2e8f0;height:8px;border-radius:4px;overflow:hidden;">' +
          '<div style="background:' + barColor + ';width:' + pct + '%;height:100%;border-radius:4px;transition:width 0.3s ease;"></div>' +
        '</div>' +
      '</div>';
    }).join('');

    el.innerHTML = '<div style="padding:12px 4px;">' + barsHtml + '</div>';
  }

  renderSvgBarChart('chart-part-by-type', charts.byType, '#6366f1');
  renderSvgBarChart('chart-part-by-level', charts.byLevel, '#0ea5e9');
  renderSvgBarChart('chart-part-by-outcome', charts.byOutcome, '#10b981');
  renderSvgBarChart('chart-part-by-month', charts.byMonth, '#f59e0b');
}

function switchParticipationTab(tab) {
  var tabs = ['roster', 'events', 'students', 'charts', 'queue'];
  tabs.forEach(function (t) {
    var btn = document.getElementById('tab-btn-part-' + t);
    var view = document.getElementById('part-view-' + t);
    if (btn) {
      if (t === tab) btn.classList.add('act');
      else btn.classList.remove('act');
    }
    if (view) {
      view.style.display = (t === tab ? 'block' : 'none');
    }
  });
}

function onParticipationFilterChange() {
  clearTimeout(window._partFilterTimer);
  window._partFilterTimer = setTimeout(function () {
    loadParticipationTracker();
  }, 250);
}

function openODDetailModal(id) {
  var title = document.getElementById('part-detail-title');
  var sub = document.getElementById('part-detail-sub');
  var body = document.getElementById('part-detail-body');
  var actions = document.getElementById('part-detail-actions');

  if (title) title.textContent = 'Activity Details';
  if (sub) sub.textContent = 'Request ID: ' + id;
  if (body) body.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.modal(4) : '';

  var modal = document.getElementById('m-part-detail');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }

  var token = getToken();
  fetch('/api/od/' + id, {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    var od = data.odRequest || data.request || data;
    var evt = od.eventDetails || {};
    var dates = (Array.isArray(od.dates) && od.dates.length) ? formatDatesDDMMYYYY(od.dates) : (evt.startDate === evt.endDate ? formatDDMMYYYY(evt.startDate) : (formatDDMMYYYY(evt.startDate) + ' → ' + formatDDMMYYYY(evt.endDate)));

    if (body) {
      if (window.MusterODView) {
        body.innerHTML = MusterODView.renderCompleteBundle(od, data.studentSummary || null, { showStudentHeader: true });
      } else {
        body.innerHTML = '<div class="card" style="padding:12px;"><div style="font-size:14px;font-weight:700;color:var(--td);">' + escapeHtml(evt.name || 'Event') + '</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(dates) + '</div></div>';
      }
    }

    if (actions) {
      var btns = '<button class="btn btn-sec" onclick="closeModal(\'m-part-detail\')">Close</button>';
      if (od.status === 'pending') {
        btns += ' <button class="btn btn-sec" style="color:#d97706;" onclick="returnOD(\'' + id + '\')"><re-icon icon="undo" size="12"></re-icon> Return</button>';
        btns += ' <button class="btn btn-danger" onclick="rejectOD(\'' + id + '\')"><re-icon icon="x" size="12"></re-icon> Reject</button>';
        btns += ' <button class="btn btn-pri" onclick="approveOD(\'' + id + '\')"><re-icon icon="check" size="12"></re-icon> Approve OD</button>';
      } else if (od.status === 'approved') {
        btns += ' <button class="btn btn-danger" onclick="closeModal(\'m-part-detail\'); openRejectODModal(\'' + id + '\')"><re-icon icon="alert-triangle" size="12"></re-icon> Revoke Approved OD</button>';
      }
      actions.innerHTML = btns;
    }
  })
  .catch(function (err) {
    if (body) body.innerHTML = '<div style="color:#ef4444;text-align:center;">Failed to load activity details: ' + escapeHtml(err.message) + '</div>';
  });
}

function approveOD(id) {
  var token = getToken();
  var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="approveOD(\'' + id + '\')"]');
  withBtn(btn, {
    busy: 'Approving OD…',
    done: 'Approved OD',
    doneMs: 700,
    onDone: function () { closeModal('m-part-detail'); }
  }, function () {
    return fetch('/api/od/' + id + '/approve', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ comments: 'Approved by HOD' })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      loadParticipationTracker();
      loadInboxData();
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t approve the request', 'error', _dbErr);
  });
}

async function rejectOD(id) {
  var reason = await showPrompt('Enter reason for rejecting OD request:', '', 'Reject OD');
  if (!reason || !reason.trim()) return;

  var token = getToken();
  var btn = document.querySelector('[onclick*="rejectOD(\'' + id + '\')"]');
  withBtn(btn, {
    busy: 'Rejecting…',
    done: 'Rejected',
    doneMs: 700,
    onDone: function () { closeModal('m-part-detail'); }
  }, function () {
    return fetch('/api/od/' + id + '/reject', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: reason.trim() })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      loadParticipationTracker();
      loadInboxData();
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Unable to reject the request right now', 'error', _dbErr);
  });
}

async function returnOD(id) {
  var comments = await showPrompt('Enter correction comments to return to student:', '', 'Return OD');
  if (!comments || !comments.trim()) return;

  var token = getToken();
  var btn = document.querySelector('[onclick*="returnOD(\'' + id + '\')"]');
  withBtn(btn, {
    busy: 'Returning…',
    done: 'Returned',
    doneMs: 700,
    onDone: function () { closeModal('m-part-detail'); }
  }, function () {
    return fetch('/api/od/' + id + '/return', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ comments: comments.trim() })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      loadParticipationTracker();
      loadInboxData();
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Something went wrong while returning the request for correction', 'error', _dbErr);
  });
}

function openRejectODModal(id) {
  _pendingODRevocationId = id;
  var wrap = document.getElementById('part-reject-dates-wrap');
  var prevBox = document.getElementById('part-reject-preview-box');
  var reason = document.getElementById('part-reject-reason');
  if (prevBox) prevBox.style.display = 'none';
  if (reason) reason.value = '';
  if (wrap) wrap.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.inline('120px') : '<div style="color:var(--tmu);font-size:12px;">Loading dates…</div>';

  var modal = document.getElementById('m-part-reject-od');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }

  var token = getToken();
  fetch('/api/od/' + id, {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    var od = data.odRequest || data.request || data;
    var dates = od.dates || [];
    if (wrap) {
      if (!dates.length) {
        wrap.innerHTML = '<div style="color:var(--tmu);font-size:12px;">No specific attendance dates registered.</div>';
      } else {
        wrap.innerHTML = dates.map(function (d) {
          return '<label style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:#334155;background:#fff;padding:4px 8px;border-radius:6px;border:1px solid #cbd5e1;cursor:pointer;">' +
            '<input type="checkbox" name="part-revoke-date" value="' + d + '" checked> ' + formatDDMMYYYY(d) +
          '</label>';
        }).join('');
      }
    }
  });
}

function previewODRevocation() {
  if (!_pendingODRevocationId) return;
  var checks = document.querySelectorAll('input[name="part-revoke-date"]:checked');
  var dates = Array.from(checks).map(function (c) { return c.value; });
  var reason = document.getElementById('part-reject-reason')?.value || '';

  if (!reason.trim()) {
    dbToast('Please enter a reason for revocation before previewing.');
    return;
  }

  var token = getToken();
  var prevBtn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="previewODRevocation"]');
  withBtn(prevBtn, { busy: 'Previewing…', done: 'Previewed' }, function () {
    return fetch('/api/od/' + _pendingODRevocationId + '/reject-approved?dryRun=true', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dates: dates, reason: reason.trim() })
    })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var prev = data.preview || {};
      var box = document.getElementById('part-reject-preview-box');
      if (box) {
        box.style.display = 'block';
        box.innerHTML = '<strong>Revocation Impact Preview:</strong><br>' +
          '• Converted to Absent: ' + (prev.convertedCount != null ? prev.convertedCount : (prev.recordsReverted || dates.length)) + ' period(s)<br>' +
          '• Affected Dates: ' + dates.join(', ');
      }
      return data;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Unable to preview the impact right now', 'error', _dbErr);
  });
}

function confirmODRevocation() {
  if (!_pendingODRevocationId) return;
  var checks = document.querySelectorAll('input[name="part-revoke-date"]:checked');
  var dates = Array.from(checks).map(function (c) { return c.value; });
  var reason = document.getElementById('part-reject-reason')?.value || '';

  if (!reason.trim()) {
    dbToast('A revocation reason is required.');
    return;
  }

  var token = getToken();
  var btn = document.getElementById('btn-confirm-od-rejection');
  withBtn(btn, {
    busy: 'Confirming Revocation…',
    done: 'Confirmed Revocation',
    doneMs: 700,
    onDone: function () { closeModal('m-part-reject-od'); }
  }, function () {
    return fetch('/api/od/' + _pendingODRevocationId + '/reject-approved', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ dates: dates, reason: reason.trim() })
    })
    .then(function (r) { return r.json(); })
    .then(function (res) {
      if (res.error) throw new Error(res.error);
      loadParticipationTracker();
      loadInboxData();
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t revoke the approved OD request', 'error', _dbErr);
  });
}

function exportParticipationCsv() {
  var dept = selectedDeptFilter || controllerContext?.deptCode || '';
  _triggerControllerCsvExport('/participation/tracker/export.csv?deptCode=' + encodeURIComponent(dept), 'controller-participation-tracker', 'participation-tracker.csv');
}

// ── EXECUTIVE AUDIT LOG ─
var _auditSearchTimer = null;
var _auditCurrentPage = 1;
var _auditTotalPages = 1;

function loadAuditLogData(page) {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('audit-log-tbody', 6, 8);
  var tbody = document.getElementById('audit-log-tbody');
  if (!tbody) return;
  tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(7, 5) : '';

  var p = (typeof page === 'number') ? page : _auditCurrentPage;
  _auditCurrentPage = p;

  var token = getToken();
  var search = document.getElementById('audit-search-input')?.value || '';
  var severity = document.getElementById('audit-severity-select')?.value || '';
  var moduleFilter = document.getElementById('audit-module-select')?.value || '';

  var url = '/api/controller/audit?page=' + encodeURIComponent(_auditCurrentPage) + '&limit=25&_t=' + Date.now();
  if (search) url += '&search=' + encodeURIComponent(search);
  if (severity) url += '&severity=' + encodeURIComponent(severity);
  if (moduleFilter) url += '&module=' + encodeURIComponent(moduleFilter);

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var logs = data.logs || [];
      _auditTotalPages = data.totalPages || 1;
      _auditCurrentPage = data.page || _auditCurrentPage;

      // Update pagination bar
      var infoEl = document.getElementById('audit-pagination-info');
      if (infoEl) {
        var total = data.total || logs.length;
        infoEl.textContent = 'Showing ' + logs.length + ' of ' + total + ' logs (Page ' + _auditCurrentPage + ' of ' + _auditTotalPages + ')';
      }
      var prevBtn = document.getElementById('audit-prev-btn');
      if (prevBtn) prevBtn.disabled = _auditCurrentPage <= 1;
      var nextBtn = document.getElementById('audit-next-btn');
      if (nextBtn) nextBtn.disabled = _auditCurrentPage >= _auditTotalPages;

      if (!logs.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="text-center">No audit log records match the current filters.</td></tr>';
        return;
      }

      tbody.innerHTML = logs.map(function (l) {
        var sevClass = l.severity === 'critical' ? 'chip-red' : l.severity === 'warning' ? 'chip-yellow' : 'chip-green';
        var formattedDate = l.createdAt ? new Date(l.createdAt).toLocaleString('en-US', {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit'
        }) : '—';

        var detailsText = '';
        if (l.details && typeof l.details === 'object') {
          detailsText = Object.entries(l.details).map(function (e) {
            return escapeHtml(e[0]) + ': ' + escapeHtml(typeof e[1] === 'object' ? JSON.stringify(e[1]) : String(e[1]));
          }).join(' · ');
        } else {
          detailsText = escapeHtml(String(l.details || ''));
        }

        return '<tr>' +
          '<td style="white-space:nowrap;font-size:12px;color:var(--tmu);">' + escapeHtml(formattedDate) + '</td>' +
          '<td><strong>' + escapeHtml(l.actor || 'System') + '</strong><br><small style="color:var(--tmu);">' + escapeHtml(l.trackId || '') + '</small></td>' +
          '<td><span class="badge" style="background:#f1f5f9;color:#334155;">' + escapeHtml(l.role || 'system') + '</span></td>' +
          '<td><strong>' + escapeHtml(l.action || '—') + '</strong></td>' +
          '<td><span class="chip ' + sevClass + '">' + escapeHtml(l.severity || 'info') + '</span></td>' +
          '<td style="max-width:320px;font-size:12px;color:var(--td);word-break:break-word;">' + (detailsText || '—') + '</td>' +
          '<td style="font-size:11.5px;color:var(--tmu);font-family:monospace;">' + escapeHtml(l.ip || '127.0.0.1') + '</td>' +
        '</tr>';
      }).join('');
    })
    .catch(function (err) {
      console.error('[Audit Log Error]:', err);
      tbody.innerHTML = '<tr><td colspan="7" class="text-center">Failed to load audit logs: ' + escapeHtml(err.message) + '</td></tr>';
    });
}

function changeAuditPage(delta) {
  var newPage = _auditCurrentPage + delta;
  if (newPage >= 1 && newPage <= _auditTotalPages) {
    loadAuditLogData(newPage);
  }
}

function handleAuditSearch(val) {
  clearTimeout(_auditSearchTimer);
  _auditSearchTimer = setTimeout(function () {
    loadAuditLogData(1);
  }, 300);
}

// ── CLASS LIVE TELEMETRY DRAWER ─
var _currentDrawerClassId = null;
var _currentDrawerData = null;
var _liveDateOverride = null;

function getTodayStr() {
  if (_serverDateIST) return _serverDateIST;
  var d = new Date();
  var year = d.getFullYear();
  var month = String(d.getMonth() + 1).padStart(2, '0');
  var day = String(d.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function openClassDrawer(classIdOrSessionId) {
  var drawer = document.getElementById('class-live-drawer');
  if (!drawer) return;
  drawer.classList.add('open');

  var classId = classIdOrSessionId;
  if (typeof classIdOrSessionId === 'object' && classIdOrSessionId !== null) {
    classId = classIdOrSessionId.classId || classIdOrSessionId._id;
  }
  _currentDrawerClassId = classId;

  var titleEl = document.getElementById('drawer-class-title');
  if (titleEl) titleEl.textContent = 'Loading Class…';
  var subEl = document.getElementById('drawer-class-sub');
  if (subEl) subEl.textContent = 'Fetching live attendance telemetry…';
  var rosterList = document.getElementById('drawer-roster-list');
  if (rosterList) rosterList.innerHTML = '<div style="padding:24px;text-align:center;color:var(--tmu);"><div class="spin" style="margin:0 auto 10px;"></div>Loading class telemetry…</div>';

  var token = getToken();
  var dateStr = (typeof _liveDateOverride !== 'undefined' && _liveDateOverride)
    ? _liveDateOverride
    : (_timeMachineActive && _tmDate ? _tmDate : getTodayStr());
  fetch('/api/controller/class/' + encodeURIComponent(classId) + '/live?date=' + encodeURIComponent(dateStr) + '&_t=' + Date.now(), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    if (data.error) throw new Error(data.error);
    _currentDrawerData = data;
    renderClassDrawer(data);
  })
  .catch(function (err) {
    console.error('[Class Live Drawer Error]:', err);
    if (titleEl) titleEl.textContent = 'Class Live View';
    if (subEl) subEl.textContent = 'Failed to load telemetry';
    if (rosterList) rosterList.innerHTML = '<div style="padding:24px;text-align:center;color:#ef4444;">Error: ' + escapeHtml(err.message) + '</div>';
  });
}

function closeClassDrawer() {
  var drawer = document.getElementById('class-live-drawer');
  if (drawer) drawer.classList.remove('open');
  _currentDrawerClassId = null;
  _currentDrawerData = null;
}

function onDrawerBackdropClick(e) {
  if (e.target && e.target.id === 'class-live-drawer') {
    closeClassDrawer();
  }
}

function renderClassDrawer(data) {
  var cls = data.classInfo || {};
  var now = data.nowSession || (data.todaySessions && data.todaySessions[0]) || {};
  var roster = data.roster || [];
  var trend = data.trend || [];

  // Header info
  var titleEl = document.getElementById('drawer-class-title');
  if (titleEl) titleEl.textContent = cls.name || 'Class Live View';
  var subEl = document.getElementById('drawer-class-sub');
  if (subEl) subEl.textContent = 'Room ' + (cls.room || '—') + ' · Advisor: ' + (cls.advisorName || '—') + ' · ' + (cls.enrolledCount || roster.length) + ' Enrolled';

  // Now Card
  var pChip = document.getElementById('drawer-now-period');
  if (pChip) pChip.textContent = now.periodNumber ? 'P' + now.periodNumber : '—';
  var subj = document.getElementById('drawer-now-subject');
  if (subj) subj.textContent = now.subjectName || 'No active session';
  var fac = document.getElementById('drawer-now-faculty');
  if (fac) fac.textContent = (now.actualTeacher && now.actualTeacher.name) || (now.scheduledTeacher && now.scheduledTeacher.name) || now.teacherName || '—';

  var subFlag = document.getElementById('drawer-now-sub-flag');
  if (subFlag) subFlag.style.display = now.isSubstitute ? 'inline' : 'none';

  var statusPill = document.getElementById('drawer-now-status-pill');
  if (statusPill) {
    var st = now.status || 'pending';
    var dotClass = st === 'active' ? 'green' : st === 'marked' ? 'blue' : st === 'cancelled' ? 'red' : 'gray';
    statusPill.innerHTML = '<span class="status-dot ' + dotClass + '"></span> ' + (st.charAt(0).toUpperCase() + st.slice(1));
  }

  var geo = document.getElementById('drawer-now-geofence');
  if (geo) {
    if (now.isStarted) {
      geo.className = 'tile-start-badge started';
      geo.textContent = 'Session In Progress';
    } else {
      geo.className = 'tile-start-badge not-started';
      geo.textContent = 'Pending Start';
    }
  }

  // Summary counts across roster for current target period
  var pCount = 0, odCount = 0, lvCount = 0, abCount = 0;
  roster.forEach(function (s) {
    if (s.status === 'Present') pCount++;
    else if (s.status === 'OD') odCount++;
    else if (s.status === 'Leave') lvCount++;
    else if (s.status === 'Absent') abCount++;
  });
  var stPres = document.getElementById('drawer-stat-present'); if (stPres) stPres.textContent = pCount;
  var stOd = document.getElementById('drawer-stat-od'); if (stOd) stOd.textContent = odCount;
  var stLv = document.getElementById('drawer-stat-leave'); if (stLv) stLv.textContent = lvCount;
  var stAb = document.getElementById('drawer-stat-absent'); if (stAb) stAb.textContent = abCount;

  // Call faculty button link
  var btnCall = document.getElementById('drawer-btn-call');
  if (btnCall) {
    var phone = (now.actualTeacher && now.actualTeacher.phone) || (now.scheduledTeacher && now.scheduledTeacher.phone) || '';
    if (phone) {
      btnCall.href = 'tel:' + phone;
      btnCall.style.display = 'inline-flex';
    } else {
      btnCall.removeAttribute('href');
      btnCall.style.display = 'none';
    }
  }

  // Periods Strip
  var strip = document.getElementById('drawer-periods-strip');
  if (strip) {
    var matrix = data.matrix || [];
    if (!matrix.length) {
      strip.innerHTML = '<div style="font-size:12px;color:var(--tmu);">No schedule for today.</div>';
    } else {
      strip.innerHTML = matrix.map(function (m) {
        var isCurrent = now.periodNumber === m.periodNumber;
        var pClass = isCurrent ? 'period-chip active' : (m.hasSession ? 'period-chip has-session' : 'period-chip');
        var pct = m.totalMarked > 0 ? Math.round((m.present / m.totalMarked) * 100) + '%' : (m.hasSession ? 'Pending' : 'Free');
        return '<div class="' + pClass + '" style="padding:6px 10px;border-radius:8px;border:1px solid #e2e8f0;background:' + (isCurrent ? '#ecfdf5' : '#f8fafc') + ';text-align:center;min-width:68px;">' +
          '<div style="font-size:11px;font-weight:700;color:' + (isCurrent ? '#047857' : '#334155') + ';">P' + m.periodNumber + '</div>' +
          '<div style="font-size:10px;color:var(--tmu);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:64px;">' + escapeHtml(m.subjectName || '—') + '</div>' +
          '<div style="font-size:10.5px;font-weight:600;color:' + (isCurrent ? '#059669' : '#64748b') + ';">' + pct + '</div>' +
        '</div>';
      }).join('');
    }
  }

  // Trend Bars
  var trendBars = document.getElementById('drawer-trend-bars');
  var trendAvg = document.getElementById('drawer-trend-avg');
  if (trendBars) {
    if (!trend.length) {
      trendBars.innerHTML = '<div style="font-size:11.5px;color:var(--tmu);padding:8px 0;">No prior attendance data.</div>';
      if (trendAvg) trendAvg.textContent = '—% avg';
    } else {
      var sum = 0, cnt = 0;
      trendBars.innerHTML = trend.map(function (t) {
        var pct = Number(t.presentPct) || 0;
        sum += pct; cnt++;
        var barColor = pct >= 80 ? '#10b981' : pct >= 75 ? '#f59e0b' : '#ef4444';
        var dStr = t.date ? t.date.slice(5) : '';
        return '<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;">' +
          '<div style="font-size:10px;color:var(--tmu);">' + pct + '%</div>' +
          '<div style="width:100%;max-width:24px;background:#f1f5f9;height:48px;border-radius:4px;display:flex;align-items:flex-end;overflow:hidden;">' +
            '<div style="width:100%;height:' + pct + '%;background:' + barColor + ';border-radius:3px 3px 0 0;"></div>' +
          '</div>' +
          '<div style="font-size:9.5px;color:var(--tmu);white-space:nowrap;">' + escapeHtml(dStr) + '</div>' +
        '</div>';
      }).join('');
      if (trendAvg && cnt > 0) trendAvg.textContent = Math.round(sum / cnt) + '% 7-day avg';
    }
  }

  // Roster
  var rosterSummary = document.getElementById('drawer-roster-summary');
  if (rosterSummary) rosterSummary.textContent = roster.length + ' students · Absentees prioritized';
  var rosterList = document.getElementById('drawer-roster-list');
  if (rosterList) {
    if (!roster.length) {
      rosterList.innerHTML = '<div style="padding:16px;text-align:center;color:var(--tmu);font-size:12px;">No enrolled students found.</div>';
    } else {
      rosterList.innerHTML = roster.map(function (s) {
        var badgeBg = s.status === 'Present' ? '#ecfdf5' : s.status === 'OD' ? '#eff6ff' : s.status === 'Leave' ? '#fffbeb' : '#fef2f2';
        var badgeColor = s.status === 'Present' ? '#065f46' : s.status === 'OD' ? '#1e40af' : s.status === 'Leave' ? '#92400e' : '#991b1b';
        return '<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:12px;">' +
          '<div style="display:flex;align-items:center;gap:10px;min-width:0;">' +
            '<div style="width:28px;height:28px;border-radius:50%;background:#e2e8f0;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px;color:#334155;flex-shrink:0;">' +
              escapeHtml((s.name || '?').charAt(0).toUpperCase()) +
            '</div>' +
            '<div style="min-width:0;">' +
              '<div style="font-weight:600;color:var(--td);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(s.name) + '</div>' +
              '<div style="font-size:10.5px;color:var(--tmu);">' + escapeHtml(s.registerNo || s.trackId || '') + ' · Total: ' + (s.overallPct != null ? s.overallPct + '%' : '—') + '</div>' +
            '</div>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">' +
            '<span style="display:inline-block;padding:2px 8px;border-radius:12px;font-size:11px;font-weight:600;background:' + badgeBg + ';color:' + badgeColor + ';">' + escapeHtml(s.smartTag || s.status) + '</span>' +
            '<button class="btn btn-sm btn-sec" style="padding:2px 6px;font-size:10.5px;" onclick="openStudentRecordModal(\'' + s.trackId + '\')" title="View profile">Profile</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }
  }
}

function drawerNudgeFaculty() {
  if (!_currentDrawerData) return;
  var now = _currentDrawerData.nowSession || (_currentDrawerData.todaySessions && _currentDrawerData.todaySessions[0]);
  if (!now || !now._id) {
    dbToast('No active session selected to nudge.');
    return;
  }
  nudgeTeacherSession(now._id);
}

function drawerOpenSubstituteModal() {
  if (!_currentDrawerData) return;
  var now = _currentDrawerData.nowSession || (_currentDrawerData.todaySessions && _currentDrawerData.todaySessions[0]);
  if (!now || !now._id) {
    dbToast('No session selected for substitute assignment.');
    return;
  }
  var teacherName = (now.actualTeacher && now.actualTeacher.name) || (now.scheduledTeacher && now.scheduledTeacher.name) || 'Faculty';
  var desc = 'Period ' + (now.periodNumber || '—') + ' · ' + (_currentDrawerData.classInfo?.name || '');
  openSubstituteModal(now._id, teacherName, desc);
}

function drawerOpenMoveRoomModal() {
  if (!_currentDrawerData) return;
  var now = _currentDrawerData.nowSession || (_currentDrawerData.todaySessions && _currentDrawerData.todaySessions[0]);
  if (!now || !now._id) {
    dbToast('No session selected to relocate.');
    return;
  }
  openMoveRoomModal(now._id, _currentDrawerData.classInfo?.room);
}

function drawerOpenNoteModal() {
  if (!_currentDrawerData) return;
  var now = _currentDrawerData.nowSession || (_currentDrawerData.todaySessions && _currentDrawerData.todaySessions[0]);
  if (!now || !now._id) {
    dbToast('No session selected to attach note.');
    return;
  }
  openSessionNoteModal(now._id);
}

function drawerOpenCancelModal() {
  if (!_currentDrawerData) return;
  var now = _currentDrawerData.nowSession || (_currentDrawerData.todaySessions && _currentDrawerData.todaySessions[0]);
  if (!now || !now._id) {
    dbToast('No session selected to cancel.');
    return;
  }
  openCancelSessionModal(now._id, now.periodNumber || 1, _currentDrawerData.classInfo?.name || 'Class');
}

// ── GLOBAL WINDOW BINDINGS ──
window.nav = nav;
window.toggleSidebar = toggleSidebar;
window.onGlobalDeptChange = onGlobalDeptChange;
window.loadSectionData = loadSectionData;

// Live Board & Drawers
window.reloadLiveBoardData = reloadLiveBoardData;
window.switchLiveBoardView = switchLiveBoardView;
window.loadDayMatrix = loadDayMatrix;
window.toggleTimeMachine = toggleTimeMachine;
window.applyTimeMachine = applyTimeMachine;
window.resetLiveTimeMachine = resetLiveTimeMachine;
window.toggleProblemsOnly = toggleProblemsOnly;
window.filterBoardTiles = filterBoardTiles;
window.generateTodaySessions = generateTodaySessions;
window.confirmDeclareHoliday = confirmDeclareHoliday;
window.confirmExtendAttendanceLock = confirmExtendAttendanceLock;
window.loadLiveAlerts = loadLiveAlerts;
var loadLiveAlertsRail = loadLiveAlerts;
window.loadLiveAlertsRail = loadLiveAlerts;
window.ackAlert = ackAlert;
window.resolveAlert = resolveAlert;
window.nudgeTeacherSession = nudgeTeacherSession;
window.openSubstituteModal = openSubstituteModal;
window.closeSubstituteModal = closeSubstituteModal;
window.filterSubstituteCandidates = filterSubstituteCandidates;
window.confirmAssignSubstituteFromRadio = confirmAssignSubstituteFromRadio;
window.openCancelSessionModal = openCancelSessionModal;
window.closeCancelSessionModal = closeCancelSessionModal;
window.confirmCancelSession = confirmCancelSession;
window.openMoveRoomModal = openMoveRoomModal;
window.closeMoveRoomModal = closeMoveRoomModal;
window.confirmMoveRoom = confirmMoveRoom;
window.openSessionNoteModal = openSessionNoteModal;
window.closeSessionNoteModal = closeSessionNoteModal;
window.confirmSaveSessionNote = confirmSaveSessionNote;
window.openStudentRecordModal = openStudentRecordModal;
window.closeStudentRecordModal = closeStudentRecordModal;
window.generateWarningLetterFromCurrent = generateWarningLetterFromCurrent;
window.closeWarningLetterModal = closeWarningLetterModal;
window.printWarningLetter = printWarningLetter;
window.openClassDrawer = openClassDrawer;
window.closeClassDrawer = closeClassDrawer;
window.onDrawerBackdropClick = onDrawerBackdropClick;
window.drawerNudgeFaculty = drawerNudgeFaculty;
window.drawerOpenSubstituteModal = drawerOpenSubstituteModal;
window.drawerOpenMoveRoomModal = drawerOpenMoveRoomModal;
window.drawerOpenNoteModal = drawerOpenNoteModal;
window.drawerOpenCancelModal = drawerOpenCancelModal;

// Inbox
window.loadInboxData = loadInboxData;
window.filterInbox = filterInbox;
window.approveUnlockRequest = approveUnlockRequest;
window.rejectUnlockRequest = rejectUnlockRequest;
window.hodApproveInboxSubAdmin = hodApproveInboxSubAdmin;
window.hodDenyInboxSubAdmin = hodDenyInboxSubAdmin;

// Dashboard & Attendance
window.loadDashboardData = loadDashboardData;
window.changeAttendanceDate = changeAttendanceDate;
window.setAttendanceToday = setAttendanceToday;
window.loadDailyAttendance = loadDailyAttendance;

// Student & Teacher Leaves
window.switchLeaveTab = switchLeaveTab;
window.filterLeaves = filterLeaves;
window.loadLeavesData = loadLeavesData;
window.toggleSelectAllLeaves = toggleSelectAllLeaves;
window.handleBulkLeaveAction = handleBulkLeaveAction;
window.openSingleLeaveAction = openSingleLeaveAction;
window.closeLeaveActionModal = closeLeaveActionModal;
window.confirmLeaveAction = confirmLeaveAction;

// Faculty Leave & Substitutions
window.loadFacultyLeaveData = loadFacultyLeaveData;
window.switchFacultyLeaveTab = switchFacultyLeaveTab;
window.loadFacultyLeaveCalendar = loadFacultyLeaveCalendar;
window.loadFacultyLeavePolicyView = loadFacultyLeavePolicyView;
window.openFacultyLeaveReviewModal = openFacultyLeaveReviewModal;
window.decideFacultyLeave = decideFacultyLeave;
window.quickPermitFacultyLeave = quickPermitFacultyLeave;
window.quickRejectFacultyLeave = quickRejectFacultyLeave;
window.canUseAutoSubDrawer = canUseAutoSubDrawer;
window.openAutoSubDrawer = openAutoSubDrawer;
window.closeAutoSubDrawer = closeAutoSubDrawer;
window.submitAutoSubRequests = submitAutoSubRequests;
window.openDirectAssignSubModal = openDirectAssignSubModal;
window.confirmDirectAssignSub = confirmDirectAssignSub;
window.openFacultyLeavePolicyModal = openFacultyLeavePolicyModal;
window.saveDepartmentLeavePolicy = saveDepartmentLeavePolicy;

// Academic Participation & OD
window.loadParticipationTracker = loadParticipationTracker;
window.switchParticipationTab = switchParticipationTab;
window.onParticipationFilterChange = onParticipationFilterChange;
window.filterByEventName = filterByEventName;
window.openODDetailModal = openODDetailModal;
window.approveOD = approveOD;
window.rejectOD = rejectOD;
window.returnOD = returnOD;
window.openRejectODModal = openRejectODModal;
window.previewODRevocation = previewODRevocation;
window.confirmODRevocation = confirmODRevocation;
window.exportParticipationCsv = exportParticipationCsv;

// Directories, Defaulters, Reports
window.loadFacultyData = loadFacultyData;
window.filterFacultyTable = filterFacultyTable;
window.loadStudentsData = loadStudentsData;
window.filterStudentsTable = filterStudentsTable;
window.loadPeriodRecords = loadPeriodRecords;
window.changeRecordsDate = changeRecordsDate;
window.filterPeriodRecords = filterPeriodRecords;
window.loadDefaultersData = loadDefaultersData;
window.filterDefaulterBand = filterDefaulterBand;
window.toggleSelectAllDefaulters = toggleSelectAllDefaulters;
window.openMeetDefaultersModal = openMeetDefaultersModal;
window.closeMeetDefaultersModal = closeMeetDefaultersModal;
window.confirmSendMeetNotice = confirmSendMeetNotice;
window.switchReportTab = switchReportTab;
window.loadDailyReport = loadDailyReport;
window.exportDailyReportCsv = exportDailyReportCsv;
window.loadPunctualityReport = loadPunctualityReport;
window.exportPunctualityCsv = exportPunctualityCsv;
window.loadHeatmapReport = loadHeatmapReport;
window.loadMonthlyReport = loadMonthlyReport;
window.loadSemesterReport = loadSemesterReport;
window.exportReportCsv = exportReportToCsv;
window.exportReportToCsv = exportReportToCsv;
window.exportDefaultersCsv = exportDefaultersCsv;

// Broadcast, Calendar, Timetable, Profile, Audit
window.sendControllerBroadcast = handleSendBroadcast;
window.handleSendBroadcast = handleSendBroadcast;
window.loadBroadcastHistory = loadBroadcastHistory;
window.loadAcademicCalendar = loadAcademicCalendar;
window.loadTimetableClasses = loadTimetableClasses;
window.renderClassTimetable = renderClassTimetable;
window.loadWorkloadSection = loadWorkloadSection;
window.loadAuditLogData = loadAuditLogData;
window.changeAuditPage = changeAuditPage;
window.handleAuditSearch = handleAuditSearch;

// Timetable Verification badge export (panel moved to timetable.html?tab=approvals)
window.updateCtrlTtVerificationBadge = updateCtrlTtVerificationBadge;




// Attendance Overview exports
window.loadAttendanceOverview = loadAttendanceOverview;
window.setAttendanceOverviewScope = setAttendanceOverviewScope;
window.toggleAttendanceChartView = toggleAttendanceChartView;

window.loadStaffCompliance = loadStaffCompliance;


// ── SHARED DIALOG FOCUS TRAP & RETURN HELPER ──
function bindDialog(el, onClose) {
  if (!el || el._dialogBound) return;
  el._dialogBound = true;
  el.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (typeof onClose === 'function') onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    var focusable = Array.prototype.slice.call(
      el.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
    ).filter(function (node) { return node.offsetParent !== null; });
    if (!focusable.length) return;
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
}

// ── GLOBAL SEARCH (Ctrl+K) & ATTENTION STRIP ─
var _globalSearchDebounce = null;
var _globalSearchResults = [];
var _globalSearchActiveIndex = -1;
var _globalSearchOpener = null;

function openGlobalSearch() {
  var modal = document.getElementById('m-global-search');
  var input = document.getElementById('global-search-input');
  var results = document.getElementById('global-search-results');
  _globalSearchOpener = document.activeElement;

  if (modal) {
    bindDialog(modal, closeGlobalSearch);
    modal.style.display = 'flex';
    modal.classList.add('open');
  }
  if (input) {
    input.value = '';
    input.focus();
  }
  if (results) {
    results.innerHTML = '<div class="ctrl-search-hint">Type at least 2 characters to search across your institutional directory.</div>';
  }
  _globalSearchResults = [];
  _globalSearchActiveIndex = -1;
}

function closeGlobalSearch() {
  var modal = document.getElementById('m-global-search');
  if (modal) {
    modal.style.display = 'none';
    modal.classList.remove('open');
  }
  _globalSearchResults = [];
  _globalSearchActiveIndex = -1;
  if (_globalSearchOpener && typeof _globalSearchOpener.focus === 'function') {
    _globalSearchOpener.focus();
    _globalSearchOpener = null;
  }
}

function onGlobalSearchInput(val) {
  clearTimeout(_globalSearchDebounce);
  var query = (val || '').trim();
  var container = document.getElementById('global-search-results');

  // Phase 5 (5.10): Command Palette v2 (prefix '>' for capability-filtered commands)
  if (query.charAt(0) === '>') {
    var cmdQuery = query.slice(1).trim().toLowerCase();
    var allCommands = [
      { label: 'Go to Live Board', hint: 'Dashboard', action: function () { nav('dashboard', 'board'); } },
      { label: 'Go to Overview', hint: 'Dashboard', action: function () { nav('dashboard', 'overview'); } },
      { label: 'Go to Approvals Inbox', hint: 'Inbox', action: function () { nav('inbox'); } },
      { label: 'Go to Notifications', hint: 'Alerts & Circulars', action: function () { nav('notifications'); } },
      { label: 'Go to Defaulters', hint: 'Attendance', action: function () { nav('attendance', 'defaulters'); } },
      { label: 'Sync Today Timetable Sessions', hint: 'Action', can: 'liveBoard', action: function () { generateTodaySessions(); } },
      { label: 'Declare Holiday / Half-Day', hint: 'Action', can: 'declareHoliday', action: function () { openModal('m-declare-holiday'); } }
    ].filter(function (c) {
      if (c.can && window.CtrlAccess && !window.CtrlAccess.can(c.can)) return false;
      return !cmdQuery || c.label.toLowerCase().indexOf(cmdQuery) !== -1;
    });

    if (container) {
      if (!allCommands.length) {
        container.innerHTML = '<div class="ctrl-search-hint">No matching commands for your role.</div>';
      } else {
        container.innerHTML = allCommands.map(function (c, idx) {
          return '<div class="ctrl-search-item" data-cmd-idx="' + idx + '">' +
            '<span>' + escapeHtml(c.label) + '</span>' +
            '<span class="search-kbd">' + escapeHtml(c.hint) + '</span>' +
          '</div>';
        }).join('');
        var cmdEls = container.querySelectorAll('[data-cmd-idx]');
        for (var ci = 0; ci < cmdEls.length; ci++) {
          (function (cmd) {
            cmdEls[ci].addEventListener('click', function () {
              closeGlobalSearch();
              cmd.action();
            });
          })(allCommands[ci]);
        }
      }
    }
    return;
  }

  if (query.length < 2) {
    if (container) {
      container.innerHTML = '<div class="ctrl-search-hint">Type at least 2 characters to search directory, or type <code>&gt;</code> for commands.</div>';
    }
    _globalSearchResults = [];
    _globalSearchActiveIndex = -1;
    return;
  }

  if (container) {
    container.innerHTML = '<div style="text-align:center;padding:24px;color:var(--tmu);"><div class="spin" style="margin:0 auto 8px;"></div>Searching directory…</div>';
  }

  _globalSearchDebounce = setTimeout(function () {
    var token = getToken();
    fetch('/api/controller/search?q=' + encodeURIComponent(query), {
      headers: { 'Authorization': 'Bearer ' + token }
    })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      _globalSearchResults = data.results || [];
      _globalSearchActiveIndex = _globalSearchResults.length > 0 ? 0 : -1;
      renderGlobalSearchResults();
    })
    .catch(function (err) {
      console.error('[Global Search Error]:', err);
      if (container) container.innerHTML = '<div style="color:var(--danger);padding:16px;text-align:center;">Search failed: ' + escapeHtml(err.message) + '</div>';
    });
  }, 250);
}

function renderGlobalSearchResults() {
  var container = document.getElementById('global-search-results');
  if (!container) return;

  if (!_globalSearchResults.length) {
    container.innerHTML = '<div class="ctrl-search-empty" style="text-align:center;padding:28px 16px;color:var(--tmu);font-size:13px;">No matching students, faculty, or classes found.</div>';
    return;
  }

  container.innerHTML = _globalSearchResults.map(function (item, idx) {
    var isAct = idx === _globalSearchActiveIndex;
    var badgeClass = item.type === 'student' ? 'badge-blue' : (item.type === 'faculty' ? 'badge-green' : 'badge-amber');
    var typeLabel = item.type === 'student' ? 'Student' : (item.type === 'faculty' ? 'Faculty' : 'Class');

    return '<div class="ctrl-search-item ' + (isAct ? 'act' : '') + '" ' +
      'id="search-item-' + idx + '" ' +
      'onclick="selectGlobalSearchResult(' + idx + ')" ' +
      'style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-radius:8px;cursor:pointer;background:' + (isAct ? 'rgba(27,77,62,0.08)' : 'transparent') + ';transition:all .15s ease;">' +
      '<div style="display:flex;align-items:center;gap:10px;">' +
        '<re-icon icon="' + escapeHtml(item.icon || 'search') + '" size="16" style="color:var(--tmu);"></re-icon>' +
        '<div>' +
          '<div style="font-weight:600;font-size:13.5px;color:var(--td);">' + escapeHtml(item.title) + '</div>' +
          '<div style="font-size:12px;color:var(--tmu);">' + escapeHtml(item.sub || '') + '</div>' +
        '</div>' +
      '</div>' +
      '<span class="badge" style="font-size:11px;padding:2px 7px;border-radius:4px;background:var(--bg2,#f1f5f9);color:var(--td);font-weight:600;">' + typeLabel + '</span>' +
    '</div>';
  }).join('');
}

function selectGlobalSearchResult(index) {
  var item = _globalSearchResults[index];
  if (!item) return;

  closeGlobalSearch();

  if (item.type === 'student') {
    nav('students', 'directory');
    if (typeof openStudentRecordModal === 'function' && item.trackId) {
      setTimeout(function () { openStudentRecordModal(item.trackId); }, 200);
    }
  } else if (item.type === 'faculty') {
    nav('staff', 'directory');
  } else if (item.type === 'class') {
    nav('timetable', 'view');
  }
}

function updateNeedsAttentionStrip(inboxCounts, liveOverdueCount) {
  var strip = document.getElementById('ctrl-needs-attention-strip');
  var container = document.getElementById('ctrl-attention-pills');
  if (!strip || !container) return;

  var pending = (inboxCounts && inboxCounts.all) || 0;
  var unres = (inboxCounts && inboxCounts.unresolved_substitution) || 0;
  var escalations = (inboxCounts && inboxCounts.escalations) || 0;
  var overdue = liveOverdueCount || 0;

  var pills = [];
  if (escalations > 0) {
    pills.push('<span class="badge" style="background:#fee2e2;color:#dc2626;cursor:pointer;padding:4px 9px;border-radius:6px;font-weight:700;" onclick="nav(\'inbox\')"><re-icon icon="alert-circle" size="12"></re-icon> ' + escalations + ' Escalated (&gt;48h)</span>');
  }
  if (unres > 0) {
    pills.push('<span class="badge" style="background:#fef3c7;color:#b45309;cursor:pointer;padding:4px 9px;border-radius:6px;font-weight:700;" onclick="nav(\'staff\',\'leaves\')"><re-icon icon="refresh" size="12"></re-icon> ' + unres + ' Unresolved Sub(s)</span>');
  }
  if (pending > 0) {
    pills.push('<span class="badge" style="background:#eff6ff;color:#2563eb;cursor:pointer;padding:4px 9px;border-radius:6px;font-weight:600;" onclick="nav(\'inbox\')"><re-icon icon="inbox" size="12"></re-icon> ' + pending + ' Pending Approvals</span>');
  }
  if (overdue > 0) {
    pills.push('<span class="badge" style="background:#fef2f2;color:#dc2626;cursor:pointer;padding:4px 9px;border-radius:6px;font-weight:600;" onclick="nav(\'dashboard\',\'board\')"><re-icon icon="clock" size="12"></re-icon> ' + overdue + ' Overdue Attendance</span>');
  }

  if (pills.length > 0) {
    container.innerHTML = pills.join('');
    strip.style.display = 'block';
  } else {
    strip.style.display = 'none';
  }
}

function closeControllerModalBackdrop(modalEl) {
  if (!modalEl || modalEl.classList.contains('no-backdrop-close')) return;
  switch (modalEl.id) {
    case 'substitute-picker-modal': closeSubstituteModal(); break;
    case 'cancel-session-modal': closeCancelSessionModal(); break;
    case 'move-room-modal': closeMoveRoomModal(); break;
    case 'session-note-modal': closeSessionNoteModal(); break;
    case 'student-record-modal': closeStudentRecordModal(); break;
    case 'warning-letter-modal': closeWarningLetterModal(); break;
    case 'leave-action-modal': closeLeaveActionModal(); break;
    case 'meet-modal': closeMeetDefaultersModal(); break;
    case 'm-global-search': closeGlobalSearch(); break;
    default: closeModal(modalEl); break;
  }
}

document.addEventListener('click', function (e) {
  if (e.target && e.target.classList && e.target.classList.contains('modal-backdrop')) {
    closeControllerModalBackdrop(e.target);
  }
});

// Global Keyboard Listeners for Ctrl+K & Search Navigation
document.addEventListener('keydown', function (e) {
  // Ctrl+K or Cmd+K
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    openGlobalSearch();
    return;
  }

  var popupBg = document.getElementById('eams-popup-window-bg');
  if (e.key === 'Escape' && !e.defaultPrevented && !(popupBg && popupBg.classList.contains('open'))) {
    var searchModalEl = document.getElementById('m-global-search');
    if (searchModalEl && searchModalEl.style.display !== 'none' && searchModalEl.classList.contains('open')) {
      e.preventDefault();
      closeGlobalSearch();
      return;
    }
    var openBackdrops = Array.from(document.querySelectorAll('.modal-backdrop')).filter(function (m) {
      return m.id !== 'm-global-search' && (m.classList.contains('open') || (m.style.display && m.style.display !== 'none'));
    });
    if (openBackdrops.length) {
      var topBackdrop = openBackdrops[openBackdrops.length - 1];
      if (!topBackdrop.classList.contains('no-escape-close')) {
        e.preventDefault();
        closeControllerModalBackdrop(topBackdrop);
        return;
      }
    }
  }

  var modal = document.getElementById('m-global-search');
  if (!modal || modal.style.display === 'none' || !modal.classList.contains('open')) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    closeGlobalSearch();
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (_globalSearchResults.length > 0) {
      _globalSearchActiveIndex = (_globalSearchActiveIndex + 1) % _globalSearchResults.length;
      renderGlobalSearchResults();
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (_globalSearchResults.length > 0) {
      _globalSearchActiveIndex = (_globalSearchActiveIndex - 1 + _globalSearchResults.length) % _globalSearchResults.length;
      renderGlobalSearchResults();
    }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (_globalSearchActiveIndex >= 0 && _globalSearchActiveIndex < _globalSearchResults.length) {
      selectGlobalSearchResult(_globalSearchActiveIndex);
    }
  }
});

// Wire input listener
document.addEventListener('DOMContentLoaded', function () {
  var sInput = document.getElementById('global-search-input');
  if (sInput) {
    sInput.addEventListener('input', function (e) { onGlobalSearchInput(e.target.value); });
  }
});

window.openGlobalSearch = openGlobalSearch;
window.closeGlobalSearch = closeGlobalSearch;
window.onGlobalSearchInput = onGlobalSearchInput;
window.selectGlobalSearchResult = selectGlobalSearchResult;
window.updateNeedsAttentionStrip = updateNeedsAttentionStrip;


// ─── LIVE CAMPUS PULSE WIDGET ───────────────────────────────────────────────
function loadCampusPulse() {
  var rCnt = document.getElementById('pulse-free-rooms-count');
  var fCnt = document.getElementById('pulse-free-fac-count');
  var uCnt = document.getElementById('pulse-unmarked-count');
  var rList = document.getElementById('pulse-free-rooms-list');
  var fList = document.getElementById('pulse-free-fac-list');
  var uList = document.getElementById('pulse-unmarked-list');
  var tag = document.getElementById('pulse-period-tag');
  if (!rCnt) return;

  var token = getToken();
  var url = '/api/controller/campus-pulse?_t=' + Date.now();
  if (typeof selectedDeptFilter !== 'undefined' && selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d || !d.ok) return;
      if (tag) tag.textContent = (d.weekday || 'Today') + ' · Period P' + (d.currentPeriod || 1) + (d.hhmm ? ' (' + d.hhmm + ')' : '');
      rCnt.textContent = d.freeRoomsCount != null ? d.freeRoomsCount : 0;
      fCnt.textContent = d.freeTeachersCount != null ? d.freeTeachersCount : 0;
      uCnt.textContent = d.unmarkedCount != null ? d.unmarkedCount : 0;

      if (rList) {
        rList.innerHTML = (d.freeRooms && d.freeRooms.length)
          ? d.freeRooms.slice(0, 10).map(function (r) { return '<span style="display:inline-block;margin:2px 4px 2px 0;padding:2px 7px;border-radius:8px;background:var(--gP,#f3f8f4);color:var(--gD,#14532d);font-weight:600;">' + escapeHtml(r.hallNo) + '</span>'; }).join('')
          : 'No empty rooms right now.';
      }
      if (fList) {
        fList.innerHTML = (d.freeTeachers && d.freeTeachers.length)
          ? d.freeTeachers.slice(0, 8).map(function (t) { return '<span style="display:inline-block;margin:2px 4px 2px 0;padding:2px 7px;border-radius:8px;background:#f0fdf4;color:#166534;">' + escapeHtml(t.name) + '</span>'; }).join('')
          : 'All faculty scheduled right now.';
      }
      if (uList) {
        uList.innerHTML = (d.unmarkedClasses && d.unmarkedClasses.length)
          ? d.unmarkedClasses.slice(0, 6).map(function (c) { return '<div style="padding:2px 0;border-bottom:1px dashed #e5e7eb;"><b>' + escapeHtml(c.className) + '</b> · ' + escapeHtml(c.teacher) + '</div>'; }).join('')
          : '<span style="color:var(--gK,#15803d);font-weight:600;">All active classes marked!</span>';
      }
    })
    .catch(function () {});
}

// ─── ONE-CLICK DEFAULTER WARNING BATCH ──────────────────────────────────────
async function sendDefaulterWarningBatch(btnArg) {
  var checks = Array.prototype.slice.call(document.querySelectorAll('.defaulter-item-check:checked'));
  var ids = checks.map(function (c) { return c.getAttribute('data-trackid'); }).filter(Boolean);
  if (!ids.length) {
    if (typeof dbToast === 'function') dbToast('Select at least one defaulter student first.', 'warn');
    return;
  }
  var note = '';
  if (typeof showPrompt === 'function') {
    var resp = await showPrompt('Send attendance shortage warning (with exact % & classes needed) to ' + ids.length + ' selected student(s)? Optional note:', '', 'Send Defaulter Warning Batch');
    if (resp === null) return;
    note = String(resp || '').trim();
  }
  var threshEl = document.getElementById('defaulter-threshold-lbl');
  var threshMatch = threshEl ? String(threshEl.textContent || '').match(/(\d+)/) : null;
  var threshold = threshMatch ? Number(threshMatch[1]) : 75;

  var token = getToken();
  var runReq = function () {
    return fetch('/api/controller/defaulters/warn-batch', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentTrackIds: ids, threshold: threshold, customNote: note, sendEmail: true })
    })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); })
    .then(function (res) {
      if (typeof dbToast === 'function') dbToast(res.message || ('Warnings sent to ' + ids.length + ' students.'), 'success');
      return res;
    });
  };
  (typeof withBtn === 'function' ? withBtn(btnArg, { busy: 'Sending…', done: 'Sent' }, runReq) : runReq())
    .catch(function (err) {
      if (typeof dbToast === 'function') dbToast(err && err.message ? err.message : 'Failed to send warning batch.', 'error');
    });
}

window.loadCampusPulse = loadCampusPulse;
window.sendDefaulterWarningBatch = sendDefaulterWarningBatch;
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(function () { if (document.getElementById('campus-pulse-card')) loadCampusPulse(); }, 600);
  });
}


/* ═══ Bulk OD / Medical Leave Retroactive Attendance Credit (Batch 7) ═══ */
function _escRetro(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function _retroToken() {
  return (typeof getToken === 'function' ? getToken() : null) || sessionStorage.getItem('eams_token') || '';
}

function openRetroClaimDrawer() {
  if (typeof openModal === 'function') openModal('m-retro-claim');
  switchRetroTab('queue');
  loadRetroClaims();
  _populateRetroClassDropdown();
}

function switchRetroTab(tab) {
  var qPane = document.getElementById('retro-pane-queue');
  var sPane = document.getElementById('retro-pane-submit');
  var qBtn = document.getElementById('retro-tab-queue');
  var sBtn = document.getElementById('retro-tab-submit');
  if (!qPane || !sPane) return;
  if (tab === 'submit') {
    qPane.style.display = 'none';
    sPane.style.display = 'block';
    if (qBtn) { qBtn.classList.remove('btn-pri'); qBtn.classList.add('btn-sec'); }
    if (sBtn) { sBtn.classList.remove('btn-sec'); sBtn.classList.add('btn-pri'); }
  } else {
    qPane.style.display = 'block';
    sPane.style.display = 'none';
    if (sBtn) { sBtn.classList.remove('btn-pri'); sBtn.classList.add('btn-sec'); }
    if (qBtn) { qBtn.classList.remove('btn-sec'); qBtn.classList.add('btn-pri'); }
  }
}

function _populateRetroClassDropdown() {
  var sel = document.getElementById('retro-class-id');
  if (!sel || sel.options.length > 1) return;
  var tok = _retroToken();
  fetch('/api/classes', { headers: tok ? { Authorization: 'Bearer ' + tok } : {} })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      var list = Array.isArray(d) ? d : (d && (d.classes || d.data) || []);
      list.forEach(function (c) {
        var opt = document.createElement('option');
        opt.value = c.classTrackId || c._id || '';
        opt.textContent = (c.name || c.classTrackId || 'Class') + (c.deptCode ? ' (' + c.deptCode + ')' : '');
        sel.appendChild(opt);
      });
    }).catch(function () {});
}

function loadRetroClaims() {
  var el = document.getElementById('retro-claims-list');
  if (!el) return;
  el.innerHTML = '<div style="padding:14px;color:var(--tmu);">Loading bulk OD / Medical claims…</div>';
  var tok = _retroToken();
  fetch('/api/od/retro-claims?_t=' + Date.now(), { headers: tok ? { Authorization: 'Bearer ' + tok } : {} })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Failed'); return j; }); })
    .then(function (res) {
      var claims = res.claims || [];
      if (!claims.length) {
        el.innerHTML = '<div style="padding:20px;text-align:center;color:var(--tmu);border:1px dashed var(--br,#d4e5d9);border-radius:10px;">No retroactive OD / Medical claims yet. Use <strong>+ Submit Bulk Claim</strong> to file one.</div>';
        return;
      }
      el.innerHTML = claims.map(function (c) {
        var badgeBg = c.status === 'approved' ? '#dcfce7;color:#14532d' : c.status === 'rejected' ? '#fee2e2;color:#991b1b' : '#fef3c7;color:#92400e';
        var typeBg = c.claimType === 'MEDICAL' ? '#e0f2fe;color:#075985' : '#f0fdf4;color:#166534';
        var stuCount = Array.isArray(c.students) ? c.students.length : 0;
        var summaryHtml = '';
        if (c.status === 'approved' && c.creditSummary) {
          summaryHtml = '<div style="margin-top:6px;font-size:12px;color:#166534;background:#f0fdf4;padding:6px 10px;border-radius:8px;border:1px solid #bbf7d0;">' +
            'Credited <strong>' + Number(c.creditSummary.periodsConverted || 0) + '</strong> absent period(s) across <strong>' +
            ((c.creditSummary.affectedSubjects || []).length) + '</strong> subject(s) for <strong>' + Number(c.creditSummary.studentsCredited || stuCount) + '</strong> student(s).' +
          '</div>';
        }
        var actionsHtml = c.status === 'pending'
          ? '<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">' +
              '<button type="button" class="btn btn-sm btn-sec" onclick="previewRetroClaimImpact(\'' + _escRetro(c.claimId) + '\', this)">Preview Impact</button>' +
              '<button type="button" class="btn btn-sm btn-pri" onclick="approveRetroClaim(\'' + _escRetro(c.claimId) + '\', this)">Approve &amp; Credit</button>' +
              '<button type="button" class="btn btn-sm btn-danger" onclick="rejectRetroClaim(\'' + _escRetro(c.claimId) + '\', this)">Reject</button>' +
            '</div>'
          : '';
        return '<div style="border:1px solid var(--br,#d4e5d9);border-radius:10px;padding:12px 14px;margin-bottom:10px;background:#fff;">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
            '<div style="font-weight:700;color:var(--gD,#14532d);">' + _escRetro(c.title) +
              ' <span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:10px;background:' + typeBg + ';margin-left:6px;">' + _escRetro(c.claimType) + '</span>' +
              ' <span style="font-size:11px;color:var(--tmu);font-weight:600;margin-left:6px;">' + _escRetro(c.claimId) + '</span>' +
            '</div>' +
            '<span style="font-size:11px;font-weight:700;padding:2px 9px;border-radius:10px;text-transform:uppercase;background:' + badgeBg + ';">' + _escRetro(c.status) + '</span>' +
          '</div>' +
          '<div style="font-size:12px;color:var(--tmu,#526656);margin-top:4px;">' +
            '<strong>' + _escRetro(c.startDate) + '</strong> to <strong>' + _escRetro(c.endDate) + '</strong> · ' +
            '<strong>' + stuCount + '</strong> student(s)' + (c.className ? ' (' + _escRetro(c.className) + ')' : '') +
            ' · Filed by ' + _escRetro(c.submittedBy && c.submittedBy.name || 'User') +
          '</div>' +
          '<div id="retro-preview-' + _escRetro(c.claimId) + '" style="margin-top:6px;"></div>' +
          summaryHtml +
          actionsHtml +
        '</div>';
      }).join('');
    })
    .catch(function (err) {
      el.innerHTML = '<div style="padding:14px;color:#b91c1c;">' + _escRetro(err && err.message || 'Could not load claims.') + '</div>';
    });
}

function previewRetroClaimImpact(claimId, btn) {
  var box = document.getElementById('retro-preview-' + claimId);
  var tok = _retroToken();
  if (box) box.innerHTML = '<span style="font-size:12px;color:var(--tmu);">Calculating affected absences…</span>';
  fetch('/api/od/retro-claims/' + encodeURIComponent(claimId) + '/preview?_t=' + Date.now(), {
    headers: tok ? { Authorization: 'Bearer ' + tok } : {}
  })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Preview failed'); return j; }); })
    .then(function (res) {
      var p = res.preview || {};
      if (box) {
        box.innerHTML = '<div style="font-size:12px;padding:6px 10px;border-radius:8px;background:#fefce8;border:1px solid #fde047;color:#854d0e;">' +
          'Dry-Run Preview: <strong>' + Number(p.periodsToConvert || 0) + '</strong> marked absent period(s) across <strong>' +
          ((p.affectedSubjects || []).length) + '</strong> subject(s) for <strong>' + Number(p.studentsAffected || 0) + '</strong> student(s) will be converted to Present (OD).' +
        '</div>';
      }
    })
    .catch(function (err) {
      if (box) box.innerHTML = '<span style="font-size:12px;color:#b91c1c;">' + _escRetro(err && err.message || 'Preview error') + '</span>';
    });
}

function approveRetroClaim(claimId, btn) {
  var tok = _retroToken();
  var runReq = function () {
    return fetch('/api/od/retro-claims/' + encodeURIComponent(claimId) + '/approve', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ remarks: 'Approved via Controller Retroactive Credit' })
    })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Approval failed'); return j; }); })
    .then(function (res) {
      if (typeof dbToast === 'function') dbToast(res.message || 'Retroactive credit approved!', 'success');
      loadRetroClaims();
      return res;
    });
  };
  (typeof withBtn === 'function' ? withBtn(btn, { busy: 'Crediting…', done: 'Approved' }, runReq) : runReq())
    .catch(function (err) {
      if (typeof dbToast === 'function') dbToast((err && err.message) || 'Approval failed', 'error');
    });
}

function rejectRetroClaim(claimId, btn) {
  var tok = _retroToken();
  var runReq = function () {
    return fetch('/api/od/retro-claims/' + encodeURIComponent(claimId) + '/reject', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ remarks: 'Rejected by approver' })
    })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Reject failed'); return j; }); })
    .then(function (res) {
      if (typeof dbToast === 'function') dbToast(res.message || 'Claim rejected.', 'info');
      loadRetroClaims();
      return res;
    });
  };
  (typeof withBtn === 'function' ? withBtn(btn, { busy: 'Rejecting…', done: 'Rejected' }, runReq) : runReq())
    .catch(function (err) {
      if (typeof dbToast === 'function') dbToast((err && err.message) || 'Reject failed', 'error');
    });
}

function submitRetroClaimFromController(btn) {
  var claimType = (document.getElementById('retro-type') || {}).value || 'OD';
  var title = ((document.getElementById('retro-title') || {}).value || '').trim();
  var startDate = ((document.getElementById('retro-start') || {}).value || '').trim();
  var endDate = ((document.getElementById('retro-end') || {}).value || '').trim();
  var organizerOrDoctor = ((document.getElementById('retro-org') || {}).value || '').trim();
  var periodsRaw = ((document.getElementById('retro-periods') || {}).value || '').trim();
  var studentsRaw = ((document.getElementById('retro-students') || {}).value || '').trim();
  var classId = ((document.getElementById('retro-class-id') || {}).value || '').trim();
  var evidenceUrl = ((document.getElementById('retro-evidence') || {}).value || '').trim();
  var remarks = ((document.getElementById('retro-remarks') || {}).value || '').trim();

  if (!title || !startDate || !endDate) {
    if (typeof dbToast === 'function') dbToast('Title, Start Date, and End Date are required.', 'warning');
    return;
  }
  var studentIdentifiers = studentsRaw ? studentsRaw.split(/[\s,;]+/).map(function (s) { return s.trim(); }).filter(Boolean) : [];
  if (!studentIdentifiers.length && !classId) {
    if (typeof dbToast === 'function') dbToast('Enter student Register Nos / Track IDs or select a Class.', 'warning');
    return;
  }
  var periodNumbers = periodsRaw ? periodsRaw.split(/[\s,]+/).map(function (n) { return parseInt(n, 10); }).filter(function (n) { return n >= 1 && n <= 12; }) : [];

  var payload = {
    claimType: claimType,
    title: title,
    startDate: startDate,
    endDate: endDate
  };
  if (organizerOrDoctor) payload.organizerOrDoctor = organizerOrDoctor;
  if (remarks) payload.remarks = remarks;
  if (evidenceUrl) payload.evidenceUrl = evidenceUrl;
  if (periodNumbers.length) payload.periodNumbers = periodNumbers;
  if (studentIdentifiers.length) payload.studentIdentifiers = studentIdentifiers;
  else if (classId) payload.classId = classId;

  var tok = _retroToken();
  var runReq = function () {
    return fetch('/api/od/retro-claims', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Submission failed'); return j; }); })
    .then(function (res) {
      if (typeof dbToast === 'function') dbToast(res.message || 'Bulk claim submitted!', 'success');
      switchRetroTab('queue');
      loadRetroClaims();
      return res;
    });
  };
  (typeof withBtn === 'function' ? withBtn(btn, { busy: 'Submitting…', done: 'Submitted' }, runReq) : runReq())
    .catch(function (err) {
      if (typeof dbToast === 'function') dbToast((err && err.message) || 'Submission failed', 'error');
    });
}

window.openRetroClaimDrawer = openRetroClaimDrawer;
window.switchRetroTab = switchRetroTab;
window.loadRetroClaims = loadRetroClaims;
window.previewRetroClaimImpact = previewRetroClaimImpact;
window.approveRetroClaim = approveRetroClaim;
window.rejectRetroClaim = rejectRetroClaim;
window.submitRetroClaimFromController = submitRetroClaimFromController;
