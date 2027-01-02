// ── CONTROLLER SHELL STATE & SERVER IST DATE ──
var _serverDateIST = null;
function escapeJsAttr(val) {
  return escapeHtml(String(val == null ? '' : val).replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
}

var _activePage = 'overview';
var _activeTabs = {
  attendance: 'summary',
  students: 'directory',
  staff: 'directory',
  notices: 'write'
};

// Which page and tab to show. Old names (dashboard/board, defaulters, policy-audit, ...) map to where that
// screen lives now, from the same table that redirects old addresses (route.shared.js).
function ctrlTarget(pageId, tabId) {
  var P = window.MusterRoute.PORTALS.controller;
  var to = window.MusterRoute.movedTo(P, pageId, tabId);
  var page = to[0];
  var tab = to[1];
  if (page === 'department') {
    var principalOnly = tab === 'scorecard' || tab === 'hods';
    if (!tab) tab = _activeTabs.department || (isCtrlPrincipal() ? 'scorecard' : 'policy');
    else if (principalOnly && !isCtrlPrincipal()) tab = 'policy';
  }
  var subs = P.subs[page] || [];
  if (!subs.length) tab = null;
  else if (!subs.some(function (s) { return s.seg === tab; })) tab = _activeTabs[page] || subs[0].seg;
  return { page: page, tab: tab };
}

/* Global escapeHtml is provided by js/core/session.js (loaded before controller.page.js). */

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
var leaveFilterStatus = 'all';
var cachedLeaves = [];
var cachedDefaulters = [];
var cachedFaculty = [];
var cachedStudents = [];
var cachedMonthlyReport = [];
var cachedSemReport = [];

// Action modal state
var pendingLeaveAction = null; // { type: 'approve'|'reject', ids: [] }

(function init() {
  if (!currentUser) return;

  // Set today's date in pickers
  var todayISO = todayIST();
  var rptPicker = document.getElementById('rpt-daily-picker');
  if (rptPicker) rptPicker.value = todayISO;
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
    if (window.MusterLoader) window.MusterLoader.done();
    var shell = document.getElementById('app-shell');
    if (shell) shell.classList.add('vis');

    // Initial Load: the address picks the page and tab (/hod/attendance/daily; old #attendance/daily links are
    // rewritten by the router). controller.routes.js applies the role-aware default for a bare /hod.
    if (window.ControllerRoutes) {
      window.ControllerRoutes.start();
    } else {
      nav('overview');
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
    textEl.textContent = 'Polling (Stale)';
  } else if (state === 'error') {
    textEl.textContent = 'Offline';
  } else {
    textEl.textContent = 'Live';
  }
}

function isLiveBoardActive() {
  return _activePage === 'live';
}

function startFallbackPolling() {
  if (_fallbackPollTimer) return;
  _fallbackPollTimer = setInterval(function () {
    if (isLiveBoardActive()) window.CtrlLive.changed();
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

      // Sent whenever attendance is saved or a class changes; the open screen redraws in place.
      es.addEventListener('session.update', function () { window.CtrlLive.changed(); });

      es.addEventListener('session.nudge', function () { window.CtrlLive.changed(); });

      es.addEventListener('alert.new', function () {
        window.CtrlSkeleton.quietly(loadLiveAlerts);
      });

      es.addEventListener('alert.resolved', function () {
        window.CtrlSkeleton.quietly(loadLiveAlerts);
      });

      es.addEventListener('calendar:holiday', function () { window.CtrlLive.changed(); });

      es.addEventListener('attendance:lock-extended', function () { window.CtrlLive.changed(); });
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
              return '<option value="' + escapeHtml(String(d._id || '')) + '" data-code="' + escapeHtml(String(d.code || '')) + '">' + escapeHtml(String(d.name || '')) + ' (' + escapeHtml(String(d.code || d.threeLetterCode || '')) + ')</option>';
            }).join('');
        }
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
      scopeText.textContent = 'All departments';
    } else {
      scopeIcon.innerHTML = '<re-icon icon="building2"></re-icon>';
      scopeText.textContent = (ctx.deptName || ctx.deptCode || 'Department');
    }
  }

  var titleEl = document.getElementById('sidebar-role-title');
  var subEl = document.getElementById('sidebar-role-subtitle');
  if (titleEl && subEl) {
    if (isCtrlPrincipal()) {
      titleEl.textContent = 'Principal';
      subEl.textContent = 'All departments';
    } else {
      titleEl.textContent = 'Head of Department';
      subEl.textContent = ctx.deptCode || 'Department';
    }
  }

  window.controllerCtx = ctx;
  if (window.CtrlScreens) window.CtrlScreens.applyRole();
  var authorTag = document.getElementById('broadcast-author-tag');
  if (authorTag) {
    authorTag.textContent = isCtrlPrincipal() ? 'Principal' : ('HOD, ' + (ctx.deptCode || 'Department'));
  }
  if (typeof syncControllerBroadcastTypeUI === 'function') {
    syncControllerBroadcastTypeUI();
  }
}

function onGlobalDeptChange(val) {
  selectedDeptFilter = val;
  var scopeText = document.getElementById('scope-text');
  var select = document.getElementById('global-dept-select');
  if (scopeText && select && isCtrlPrincipal()) {
    var deptCode = val ? select.options[select.selectedIndex].getAttribute('data-code') : '';
    scopeText.textContent = deptCode || 'All departments';
    var sideScope = document.getElementById('sidebar-role-subtitle');
    if (sideScope) sideScope.textContent = deptCode || 'All departments';
  }
  loadSectionData(_activePage, _activeTabs[_activePage]);
  if (_activePage !== 'inbox' && _activePage !== 'overview') loadInboxData();
}

// ── NAVIGATION ROUTING ──
// ── NAVIGATION ROUTING & TAB MANAGER ──
function nav(pageId, tabId) {
  var target = ctrlTarget(pageId, tabId);
  pageId = target.page;
  tabId = target.tab;

  if (window.CtrlHttp && typeof window.CtrlHttp.resetNavigationAbort === 'function') {
    window.CtrlHttp.resetNavigationAbort();
  }
  if (pageId !== 'notifications' && window.MusterNotifications && typeof window.MusterNotifications.unmount === 'function') {
    window.MusterNotifications.unmount();
  }

  // A new page or tab starts at the top, not where the last one was scrolled to
  if (pageId !== _activePage || (tabId && tabId !== _activeTabs[pageId])) window.scrollTo(0, 0);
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

  if (tabId) {
    _activeTabs[pageId] = tabId;
    activatePageTab(pageId, tabId);
  }

  // URL plan 7c: the address follows the page and tab (/hod/attendance/daily); a new page is a new history entry
  if (window.MusterRouter) window.MusterRouter.go({ legacyTab: pageId, legacySub: tabId });

  loadSectionData(pageId, tabId);
}

// Tabs and panels of a page carry data-tab; a panel can serve several tabs ("now grid").
function activatePageTab(pageId, tabId) {
  var page = document.getElementById('pg-' + pageId);
  if (!page) return;
  page.querySelectorAll('.cx-tab[data-tab]').forEach(function (btn) {
    var on = btn.getAttribute('data-tab') === tabId;
    btn.classList.toggle('act', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  page.querySelectorAll('.ctrl-tab-panel[data-tab]').forEach(function (panel) {
    panel.classList.toggle('act', panel.getAttribute('data-tab').split(' ').indexOf(tabId) !== -1);
  });
}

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
  var target = ctrlTarget(pageId, tabId);
  var loaders = {
    overview: function () { window.CtrlScreens.loadOverview(); },
    'management/classes': function () { window.CtrlManage.load('classes'); },
    'management/tools': function () { window.CtrlManage.load('tools'); },
    'management/people': function () { window.CtrlManage.load('people'); },
    'management/rights': function () { window.CtrlManage.load('rights'); },
    inbox: function () { refreshActiveInboxView(); },
    live: function () { switchLiveBoardView('now'); reloadLiveBoardData(); if (window.CtrlDay) window.CtrlDay.load('lv-day'); },
    'attendance/summary': function () { window.CtrlAttendance.load(); },
    'attendance/shortage': function () { window.CtrlScreens.loadShortage(); },
    'attendance/log': function () { loadPeriodRecords(); },
    'attendance/reports': function () { switchReportTab(window._activeReportTab || 'daily'); },
    'students/directory': function () { loadStudentsData(); },
    'students/activities': function () { loadParticipationTracker(); },
    'students/leaves': function () { loadLeavesData(); },
    'staff/directory': function () { window.loadStaffDirectory(); },
    'staff/workload': function () { loadWorkloadSection(); },
    'staff/leaves': function () { loadFacultyLeaveData(); },
    'notices/write': function () { syncControllerBroadcastTypeUI(); },
    'notices/sent': function () { loadBroadcastHistory(); },
    'department/scorecard': function () { window.loadDepartmentScorecard(); },
    'department/hods': function () { window.CtrlScreens.loadHods(); },
    'department/policy': function () { loadDeptSettings(); },
    'department/delegations': function () { window.loadDelegationOverview(); },
    'department/activity': function () { loadAuditLogData(); },
    profile: function () {
      if (window.CtrlSkeleton) window.CtrlSkeleton.form('profile-content', 4);
      if (window.MusterProfile) window.MusterProfile.show('profile-content');
    },
    notifications: function () {
      var mount = document.getElementById('ctrl-notifications-mount');
      if (!mount || !window.MusterNotifications || typeof window.MusterNotifications.mount !== 'function') return;
      if (window.CtrlSkeleton) window.CtrlSkeleton.list(mount, 5);
      window.MusterNotifications.mount({ el: mount, portal: 'controller' });
    }
  };
  var load = loaders[target.tab ? target.page + '/' + target.tab : target.page];
  if (load) load();
}

function loadStaffCompliance() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('staff-compliance-tbody', 6, 6);
  var token = getToken();
  var url = '/api/controller/staff/compliance?_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('staff-compliance-tbody');
  var gapList = document.getElementById('staff-coverage-gaps-list');
  var gapCard = document.getElementById('staff-coverage-gaps-card');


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
          var rate = t.punctualityRate != null ? t.punctualityRate : null;
          var standing = rate === null
            ? '<span class="status-tag">Nothing marked yet</span>'
            : rate >= 90
            ? '<span class="status-tag approved" style="font-weight:700;">' + rate + '% (Excellent)</span>'
            : rate >= 75
              ? '<span class="status-tag pending" style="font-weight:700;">' + rate + '% (Good)</span>'
              : '<span class="status-tag rejected" style="font-weight:700;">' + rate + '% (Needs Attention)</span>';

          return '<tr>' +
            '<td><strong>' + escapeHtml(t.teacherName) + '</strong></td>' +
            '<td>' + escapeHtml(t.deptCode || '—') + '</td>' +
            '<td>' + (t.totalSessions || 0) + '</td>' +
            '<td>' + (t.onTimeSessions || 0) + ' / ' + ((t.onTimeSessions || 0) + (t.lateSessions || 0)) + '</td>' +
            '<td>' + (rate === null ? '–' : '<strong>' + rate + '%</strong>' + window.CtrlGraph.meter(rate, 100, rate >= 90 ? 'ok' : rate >= 75 ? 'low' : 'bad')) + '</td>' +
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

// Past the marking window with nothing saved, whether the period just ended (overdue) or ended long ago (unmarked).
function isNotMarkedInTime(tile) {
  var state = tile.derived && tile.derived.state;
  return state === 'overdue' || state === 'unmarked';
}

function reloadLiveBoardData() {
  var quiet = window.CtrlSkeleton.isQuiet();
  window.CtrlSkeleton.cards('board-tiles-container', 6);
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

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (!data || data.error) throw new Error(data?.error || 'Failed to load board');

      _cachedBoardSessions = data.tiles || [];
      filterBoardTiles();

      var loadRest = function () {
        loadLiveAlerts();
      };
      if (quiet) window.CtrlSkeleton.quietly(loadRest); else loadRest();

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
  var filtering = Boolean(yearVal || secVal || searchVal || _problemsOnly);

  // "Now" is the running period plus anything that needs someone today. Outside class hours, or while
  // searching, the whole day is listed.
  var needsSomeone = function (s) { return Boolean(s.derived && s.derived.requiresAttention); };
  var running = _cachedBoardSessions.filter(function (s) { return s.isCurrentPeriod; });
  var pool = (running.length && !filtering)
    ? _cachedBoardSessions.filter(function (s) { return s.isCurrentPeriod || needsSomeone(s); })
    : _cachedBoardSessions;

  var matches = function (s) {
    if (yearVal && String(s.year) !== yearVal) return false;
    if (secVal && String(s.section).toUpperCase() !== secVal.toUpperCase()) return false;
    if (_problemsOnly && !needsSomeone(s)) return false;
    if (!searchVal) return true;
    return [s.className, s.actualTeacher && s.actualTeacher.name, s.scheduledTeacher && s.scheduledTeacher.name, s.subjectName, s.subjectCode, s.room]
      .some(function (v) { return String(v || '').toLowerCase().indexOf(searchVal) !== -1; });
  };
  var filtered = pool.filter(matches);
  var filteredGroups = groupBoardSessions(filtered);
  var allGroups = groupBoardSessions(_cachedBoardSessions);

  var note = document.getElementById('lv-scope-note');
  if (note) {
    note.textContent = !allGroups.length ? ''
      : filtering ? filteredGroups.length + ' of ' + allGroups.length + ' classes today'
      : running.length ? 'Classes running now, and earlier ones that still need someone.'
      : 'No class is running. Showing all ' + allGroups.length + ' classes of the day.';
  }
  renderBoardTiles(filtered, filteredGroups);
  if (filtering) {
    var ids = new Set();
    filteredGroups.forEach(function (g) {
      ids.add(String(g.primary._id));
      (g.sessionIds || []).forEach(function (sid) { ids.add(String(sid)); });
    });
    _liveMatchIds = ids;
  } else {
    _liveMatchIds = null;
  }
  if (_cachedMatrixRows) renderDayMatrix(_cachedMatrixRows);
}

var _cachedMatrixRows = null;
var _liveMatchIds = null; // sessions that pass the filters, or null when nothing is filtered

// derived.state (utils/sessionState.js) -> tone of the tile
var LIVE_TONES = {
  marked_on_time: 'ok', marked_late: 'late', marking_window: 'open', overdue: 'bad', needs_substitute: 'bad',
  leave_pending_principal: 'late', substitute: 'open', unmarked: 'bad', cancelled: 'off', holiday: 'off', exam: 'off', non_teaching: 'off'
};

function hmToMins(hm) {
  var m = /^(\d{1,2}):(\d{2})/.exec(String(hm || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function isLabSubject(name, slotType) {
  return String(slotType || '').toLowerCase() === 'lab' || /\blab\b|-l$/i.test(String(name || '').trim());
}

// Group consecutive lab/double sessions of the same class into one card (prefers backend block metadata).
function groupBoardSessions(sessions) {
  var sorted = sessions.slice().sort(function (a, b) {
    var ca = String(a.classId || a.className || ''), cb = String(b.classId || b.className || '');
    if (ca !== cb) return ca.localeCompare(cb, 'en', { numeric: true });
    return Number(a.periodNumber || 0) - Number(b.periodNumber || 0);
  });
  var groups = [];
  var byBlockKey = {};
  sorted.forEach(function (s) {
    var pNum = Number(s.periodNumber || 0);
    var blk = s.block && s.block.key ? s.block : null;
    if (blk && Number(blk.span) > 1) {
      var existing = byBlockKey[blk.key];
      if (existing) {
        if (pNum < existing.fromPeriod) { existing.primary = s; existing.fromPeriod = pNum; }
        existing.toPeriod = Math.max(existing.toPeriod, Number(blk.toPeriod || pNum));
        if (existing.sessionIds.indexOf(String(s._id)) === -1) existing.sessionIds.push(String(s._id));
        return;
      }
      var entry = {
        sig: blk.key,
        primary: s,
        fromPeriod: Number(blk.fromPeriod || pNum),
        toPeriod: Number(blk.toPeriod || pNum),
        start: blk.start || s.start || '',
        end: blk.end || s.end || '',
        count: Number(blk.span || 1),
        isLab: Boolean(blk.isLab) || isLabSubject(s.subjectName || s.subjectCode, s.slotType),
        sessionIds: Array.isArray(blk.sessionIds) && blk.sessionIds.length ? blk.sessionIds.map(String) : [String(s._id)]
      };
      byBlockKey[blk.key] = entry;
      groups.push(entry);
      return;
    }

    var d = s.derived || {};
    var tone = LIVE_TONES[d.state] || 'idle';
    var teacher = (s.actualTeacher && s.actualTeacher.name) || (s.scheduledTeacher && s.scheduledTeacher.name) || 'No teacher';
    var covering = Boolean(s.actualTeacher && s.scheduledTeacher && s.actualTeacher.trackId !== s.scheduledTeacher.trackId);
    var saved = Boolean(s.attendance && s.attendance.savedAt);
    var sStart = hmToMins(s.start);
    var isLab = isLabSubject(s.subjectName || s.subjectCode, s.slotType);
    var sig = JSON.stringify([
      String(s.classId || s.className || ''),
      String(s.subjectName || s.subjectCode || '').trim().toLowerCase(),
      teacher.trim().toLowerCase(),
      String(s.room || '').trim().toLowerCase(),
      tone, saved, covering,
      String(s.slotType || '').toLowerCase()
    ]);
    var prev = groups[groups.length - 1];
    var prevEnd = prev ? hmToMins(prev.end) : null;
    var gapOk = (prevEnd === null || sStart === null) ? true : (sStart - prevEnd <= 25);
    if (prev && !(prev.primary.block && Number(prev.primary.block.span) > 1) && prev.sig === sig && prev.toPeriod + 1 === pNum && gapOk) {
      prev.toPeriod = pNum;
      prev.end = s.end || prev.end;
      prev.count++;
      prev.isLab = prev.isLab || isLab;
      prev.sessionIds.push(String(s._id));
      // Keep the earliest period as primary so late time & reminders reflect when the block actually started
    } else {
      groups.push({
        sig: sig, primary: s, fromPeriod: pNum, toPeriod: pNum,
        start: s.start || '', end: s.end || '', count: 1,
        isLab: isLab, sessionIds: [String(s._id)]
      });
    }
  });
  return groups;
}

function renderBoardTiles(sessions, pregrouped) {
  var container = document.getElementById('board-tiles-container');
  if (!container) return;
  container.setAttribute('aria-busy', 'false');

  if (!sessions.length) {
    container.innerHTML = '<div class="cx-empty">' + (_cachedBoardSessions.length
      ? 'No class matches these filters.'
      : 'No classes are set up for this day. Use More, then Sync with timetable, to create them.') + '</div>';
    return;
  }

  var before = {};
  container.querySelectorAll('.lv-tile').forEach(function (t) { before[t.getAttribute('data-id')] = t.getAttribute('data-state'); });

  var groups = Array.isArray(pregrouped) ? pregrouped : groupBoardSessions(sessions);
  container.innerHTML = groups.map(function (g) {
    var s = g.primary;
    var id = escapeJsAttr(s._id);
    var d = s.derived || {};
    var tone = LIVE_TONES[d.state] || 'idle';
    var teacher = (s.actualTeacher && s.actualTeacher.name) || (s.scheduledTeacher && s.scheduledTeacher.name) || 'No teacher';
    var covering = s.actualTeacher && s.scheduledTeacher && s.actualTeacher.trackId !== s.scheduledTeacher.trackId;
    var saved = Boolean(s.attendance && s.attendance.savedAt);
    var closed = saved || tone === 'off';
    var isMulti = g.count > 1;
    var isLab = Boolean(g.isLab);
    var pTag = isMulti ? ('P' + g.fromPeriod + '–P' + g.toPeriod) : ('P' + Number(s.periodNumber));
    var timeText = g.start && g.end ? (g.start + '–' + g.end) : (g.start || '');
    var spanNote = isMulti ? (g.count + ' periods') : '';
    var typeTag = isLab
      ? '<span class="lv-tag lv-tag-lab">Lab</span>'
      : (isMulti ? '<span class="lv-tag lv-tag-dbl">' + (g.count === 2 ? 'Double' : g.count + '×') + '</span>' : '');
    var pInfo = isMulti ? ('Periods ' + g.fromPeriod + '–' + g.toPeriod) : ('Period ' + Number(s.periodNumber));
    var item = function (label, js) { return '<button type="button" class="cx-mi" onclick="' + js + '">' + label + '</button>'; };

    var main = '';
    if (d.state === 'needs_substitute') {
      main = '<button type="button" class="btn btn-sm btn-pri" onclick="openSubstituteModal(\'' + id + '\', \'' + escapeJsAttr(teacher) + '\', \'' + escapeJsAttr(pInfo + ', ' + (s.className || '')) + '\')">Find substitute</button>';
    } else if (d.isOverdue && !saved) {
      main = '<button type="button" class="btn btn-sm btn-pri" onclick="nudgeTeacherSession(\'' + id + '\')">Remind teacher</button>';
    }

    var was = before[String(s._id)];
    return '<article class="lv-tile is-' + tone + (isMulti ? ' is-span' : '') + (isLab ? ' is-lab' : '') + (was && was !== String(d.state) ? ' is-changed' : '') + '" data-id="' + escapeHtml(String(s._id)) + '" data-state="' + escapeHtml(String(d.state)) + '">' +
      '<button type="button" class="lv-tile-main" onclick="openClassDrawer(\'' + escapeJsAttr(s.classId || s._id) + '\')" title="Open this class">' +
        '<span class="lv-tile-top"><strong>' + escapeHtml(s.className || 'Class') + '</strong><span class="lv-tile-tags">' + typeTag + '<span class="lv-tag lv-tag-p">' + escapeHtml(pTag) + '</span></span></span>' +
        '<span class="lv-tile-sub lv-tile-subj">' + escapeHtml(s.subjectName || s.subjectCode || 'No subject') + '</span>' +
        '<span class="lv-tile-sub">' + escapeHtml(teacher) + (covering ? ' (covering)' : '') + ' · ' + escapeHtml(s.room || 'no room') + '</span>' +
        (timeText ? '<span class="lv-tile-time">' + escapeHtml(timeText) + (spanNote ? ' · ' + escapeHtml(spanNote) : '') + '</span>' : '') +
        '<span class="lv-tile-state">' + escapeHtml(d.label || 'Scheduled') + (saved ? ' <b>' + Number(s.attendance.present) + '/' + Number(s.attendance.total) + '</b>' : '') + '</span>' +
      '</button>' +
      '<div class="lv-tile-acts">' + main +
        '<details class="cx-more"><summary class="btn btn-sm btn-sec">More</summary><div class="cx-menu">' +
          (closed ? '' :
            item('Assign substitute', "openSubstituteModal('" + id + "', '" + escapeJsAttr(teacher) + "', '" + escapeJsAttr(pInfo + ', ' + (s.className || '')) + "')") +
            item('Move room', "openMoveRoomModal('" + id + "', '" + escapeJsAttr(s.room || '') + "')") +
            item('Cancel class', "openCancelSessionModal('" + id + "', '" + Number(s.periodNumber) + "', '" + escapeJsAttr(s.className) + "')")) +
          item('Add note', "openSessionNoteModal('" + id + "')") +
        '</div></details>' +
      '</div>' +
    '</article>';
  }).join('');
}

function switchLiveBoardView() {
  var tiles = document.getElementById('board-view-grid');
  if (tiles) tiles.style.display = '';
}

function loadDayMatrix() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('matrix-tbody', 8, 5);
  var tbody = document.getElementById('matrix-tbody');
  if (!tbody) return;

  var token = getToken();
  var url = '/api/controller/day-matrix?_t=' + Date.now();
  if (_timeMachineActive && _tmDate) url += '&date=' + encodeURIComponent(_tmDate);
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (!data || data.error) throw new Error(data?.error || 'Failed to load day matrix');
      _cachedMatrixRows = data.sections || [];
      renderDayMatrix(_cachedMatrixRows);
    })
    .catch(function (err) {
      console.error('[Day Matrix Error]:', err);
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:30px;color:var(--tmu);">Failed to load day matrix: ' + escapeHtml(err.message) + '</td></tr>';
    });
}

// Subject colours of the Timetable page's matrix (teacherTimetable.module.js): block, edge, block of a longer class
var MATRIX_COLOURS = [
  ['#efecfc', '#7c73d1', '#e5e1fa'], ['#edf0f6', '#7a8ab0', '#e2e7f1'], ['#e6f5f2', '#3fa79a', '#d9eee9'], ['#fdedf2', '#d96b8f', '#fae0e8'],
  ['#e8f3fc', '#5a99d6', '#dcebf9'], ['#fcf2df', '#d6a449', '#f8e9cb'], ['#e9f7ed', '#49a868', '#dcf2e2'], ['#fdf0e6', '#df854b', '#fae4d4'],
  ['#eaeeff', '#6978d8', '#dfe5fc'], ['#e5f7fa', '#3ba3b8', '#d6f0f5'], ['#f8ecfc', '#b862cc', '#f2dff8'], ['#f1f8e4', '#7ea838', '#e7f2d3'],
  ['#fdeaeb', '#d96a6a', '#fadcdc'], ['#f7f3eb', '#b08b4f', '#efe8da']
];

// A lab shares the colour of its theory subject: "DSA-L" and "DSA".
function matrixSubjectKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s*\(lab\)$|\s+lab$|-l$/, '').trim();
}

function clock12(hm) {
  var m = /^(\d{1,2}):(\d{2})/.exec(hm || '');
  return m ? (Number(m[1]) % 12 || 12) + ':' + m[2] + (Number(m[1]) < 12 ? ' AM' : ' PM') : '';
}

function clockRange(start, end) {
  return [clock12(start), clock12(end)].filter(Boolean).join('-');
}

// Marking state, short enough for one period of the grid; the full wording is in the block's tooltip.
var MATRIX_STATES = {
  unmarked: 'Not marked', overdue: 'Not marked', needs_substitute: 'No teacher', leave_pending_principal: 'On leave',
  substitute: 'Covered', scheduled: 'To come', upcoming: 'To come', non_teaching: 'No class'
};
function matrixState(c) {
  if (c.total) return Number(c.present) + '/' + Number(c.total);
  if (c.state === 'marking_window') return (/\d+m left/.exec(c.label) || ['Can mark'])[0];
  return MATRIX_STATES[c.state] || c.label || '';
}

// Back-to-back periods become one block only when everything the block says is the same for all of them.
function matrixBlocks(row, last, shown) {
  var sameBlock = function (c) { return JSON.stringify([c.subjectName, c.teacher, c.room, LIVE_TONES[c.state], matrixState(c), shown(c)]); };
  var blocks = [];
  for (var p = 1; p <= last; p++) {
    var c = (row.periods || {})[p];
    var prev = blocks[blocks.length - 1];
    if (c && prev && prev.cell && sameBlock(prev.cell) === sameBlock(c)) { prev.span++; prev.end = c.end; }
    else blocks.push({ cell: c || null, from: p, span: 1, end: c ? c.end : '' });
  }
  return blocks;
}

function renderDayMatrix(rows) {
  var tbody = document.getElementById('matrix-tbody');
  var thead = document.getElementById('matrix-thead');
  if (!tbody) return;

  var last = rows.reduce(function (m, r) {
    return Object.keys(r.periods || {}).reduce(function (n, p) { return Math.max(n, Number(p)); }, m);
  }, 0);
  if (!last) {
    if (thead) thead.innerHTML = '';
    tbody.innerHTML = '<tr><td class="text-center">No classes are set up for this day.</td></tr>';
    return;
  }
  var periods = Array.from({ length: last }, function (_, i) { return i + 1; });
  var running = _cachedBoardSessions.filter(function (s) { return s.isCurrentPeriod; }).map(function (s) { return Number(s.periodNumber); });
  tbody.closest('table').style.minWidth = (110 + last * 108) + 'px';
  var differs = {}; // years can follow different timing sets, so one period can start at two times
  if (thead) thead.innerHTML = '<tr><th>Class / Period</th>' + periods.map(function (p) {
    var times = rows.map(function (r) { var c = (r.periods || {})[p]; return c ? clockRange(c.start, c.end) : ''; }).filter(Boolean);
    var same = times.every(function (t) { return t === times[0]; });
    differs[p] = !same;
    var now = running.indexOf(p) !== -1;
    return '<th class="' + (now ? 'is-now' : '') + '"><b>P' + p + '</b>' + (now ? '<em>NOW</em>' : '') + (times.length ? '<small>' + (same ? times[0] : 'Differs by set') + '</small>' : '') + '</th>';
  }).join('') + '</tr>';

  var shown = function (c) { return !_liveMatchIds || _liveMatchIds.has(String(c.sessionId)); };
  var visible = rows.filter(function (r) { return Object.values(r.periods || {}).some(shown); });
  if (!visible.length) {
    tbody.innerHTML = '<tr><td class="text-center" colspan="' + (last + 1) + '">No class matches these filters.</td></tr>';
    return;
  }

  // Colours come from all classes of the day, so a filter never recolours a subject.
  var subjects = Array.from(new Set(rows.reduce(function (all, r) {
    return all.concat(Object.values(r.periods || {}).map(function (c) { return matrixSubjectKey(c.subjectName); }));
  }, []))).sort();

  tbody.innerHTML = visible.map(function (row) {
    return '<tr><th scope="row"><button type="button" class="cx-link" data-ov-class="' + escapeHtml(row.classId) + '">' + escapeHtml(row.className || 'Class') + '</button></th>' +
      matrixBlocks(row, last, shown).map(function (b) {
        var c = b.cell;
        if (!c) return '<td class="lv-cell is-free"></td>';
        var colour = MATRIX_COLOURS[subjects.indexOf(matrixSubjectKey(c.subjectName)) % MATRIX_COLOURS.length];
        var long = b.span > 1;
        var time = clockRange(c.start, b.end);
        var state = matrixState(c);
        var tip = [c.subjectName, c.teacher, c.room, time, c.label].filter(Boolean).join('\n');
        return '<td class="lv-cell' + (shown(c) ? '' : ' is-dim') + '" colspan="' + b.span + '">' +
          '<button type="button" class="mx-block is-' + (LIVE_TONES[c.state] || 'idle') + (long ? ' is-long' : '') + '" data-ov-class="' + escapeHtml(row.classId) + '" title="' + escapeHtml(tip) + '" style="--t:' + colour[long ? 2 : 0] + ';--b:' + colour[1] + '">' +
            '<b>' + escapeHtml(c.subjectName || 'No subject') + '</b><span class="mx-who">' + escapeHtml(c.teacher || 'No teacher') + '</span>' +
            // The heading already gives the time of a single period.
            (long || differs[b.from] ? '<span class="mx-time">' + escapeHtml(time) + '</span>' : '') +
            '<span class="mx-foot">' + (c.room ? '<span class="mx-room"><re-icon icon="pin" size="11"></re-icon>' + escapeHtml(c.room) + '</span>' : '') + '<span class="mx-state">' + escapeHtml(state) + '</span></span></button></td>';
      }).join('') + '</tr>';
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
    btn.classList.toggle('act', _problemsOnly);
    btn.setAttribute('aria-pressed', _problemsOnly ? 'true' : 'false');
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

// ── Declare Holiday dialog: the Principal picks the college or one department; a HOD's goes to their own ──
function openDeclareHoliday() {
  var row = document.getElementById('hol-dept-row');
  var select = document.getElementById('hol-dept');
  var all = document.getElementById('global-dept-select');
  if (row && select) {
    row.style.display = isCtrlPrincipal() ? '' : 'none';
    select.innerHTML = '<option value="">Whole college</option>' + Array.from((all && all.options) || [])
      .filter(function (o) { return o.dataset.code; })
      .map(function (o) { return '<option value="' + escapeHtml(o.dataset.code) + '">' + escapeHtml(o.textContent) + '</option>'; })
      .join('');
  }
  openModal('m-declare-holiday');
  loadDeptHolidays();
}

function loadDeptHolidays() {
  var list = document.getElementById('hol-dept-list');
  if (!list) return;
  list.innerHTML = window.CtrlSkeleton ? '' : (window.MusterSkeleton ? window.MusterSkeleton.list(3) : 'Loading…');
  if (window.CtrlSkeleton) window.CtrlSkeleton.list('hol-dept-list', 3);
  apiCall('GET', '/controller/calendar/dept-holidays').then(function (res) {
    var rows = res.data || [];
    if (!rows.length) { list.textContent = 'None'; return; }
    var kinds = { holiday: 'Holiday', leave: 'Holiday', 'half-day': 'Half day' };
    list.innerHTML = rows.map(function (h) {
      return '<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--br);">' +
        '<span style="flex:1;"><strong>' + escapeHtml(h.date) + '</strong> · ' + escapeHtml(h.deptCode) + ' · ' + escapeHtml(kinds[h.dayType] || h.dayType) +
        (h.comments ? '<br><span style="color:var(--tmu);">' + escapeHtml(h.comments) + '</span>' : '') + '</span>' +
        (canCtrl('declareHoliday')
          ? '<button type="button" class="btn btn-sec btn-sm" data-remove-dept-holiday="' + escapeHtml(h._id) + '" aria-label="Remove ' + escapeHtml(h.deptCode + ' holiday on ' + h.date) + '">Remove</button>'
          : '') + '</div>';
    }).join('');
  }).catch(function (err) {
    list.textContent = err.message || 'The list could not be loaded.';
  });
}

document.addEventListener('click', function (e) {
  var btn = e.target.closest('[data-remove-dept-holiday]');
  if (!btn) return;
  withBtn(btn, { busy: 'Removing…', done: 'Removed', doneMs: 500, onDone: loadDeptHolidays }, function () {
    return apiCall('DELETE', '/controller/calendar/dept-holidays/' + encodeURIComponent(btn.getAttribute('data-remove-dept-holiday')))
      .then(function (res) { reloadLiveBoardData(); return res; });
  }).catch(function (err) {
    dbToast('The holiday wasn’t removed', 'error', err);
  });
});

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
  var deptVal = isCtrlPrincipal() ? (document.getElementById('hol-dept')?.value || '') : '';
  if (typeVal === 'leave' && isCtrlPrincipal() && !deptVal) {
    dbToast('Choose the department for a department holiday.');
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
        deptCode: deptVal,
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
  fetch('/api/controller/alerts?status=active' + (selectedDeptFilter ? '&deptId=' + encodeURIComponent(selectedDeptFilter) : ''), {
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
      var emptyHtml = '<div class="cx-empty">No open alerts.</div>';
      if (list) list.innerHTML = '<div style="text-align:center;padding:24px 10px;color:var(--tdi);font-size:12px;">No active alerts. System running smoothly.</div>';
      if (fullList) fullList.innerHTML = emptyHtml;
      return;
    }

    var rendered = alerts.map(function (a) {
      var id = escapeJsAttr(a._id || a.id || '');
      var when = a.createdAt ? new Date(a.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      return '<article class="lv-alert is-' + (a.severity === 'critical' ? 'bad' : a.severity === 'warning' ? 'late' : 'idle') + '">' +
        '<div><strong>' + escapeHtml(a.title || 'Alert') + '</strong><p>' + escapeHtml(a.message || (a.context && a.context.reason) || '') + '</p></div>' +
        '<span class="cx-note">' + escapeHtml([a.deptCode, when].filter(Boolean).join(', ')) + '</span>' +
        '<div class="cx-acts">' +
          '<button type="button" class="btn btn-sm btn-sec" onclick="snoozeAlert(\'' + id + '\', 60, this)">Snooze 1 hour</button>' +
          '<button type="button" class="btn btn-sm btn-sec" onclick="ackAlert(\'' + id + '\')">Acknowledge</button>' +
          '<button type="button" class="btn btn-sm btn-pri" onclick="resolveAlert(\'' + id + '\')">Resolve</button>' +
        '</div></article>';
    }).join('');

    if (list) list.innerHTML = rendered;
    if (fullList) { fullList.innerHTML = rendered; fullList.setAttribute('aria-busy', 'false'); }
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
  if (list && window.CtrlSkeleton) window.CtrlSkeleton.list(list, 4);

  var modal = document.getElementById('substitute-picker-modal');
  if (modal) {
    openModal(modal);
  }

  var token = getToken();
  var qs = ['_t=' + Date.now()];
  var nowSess = _currentDrawerData && (_currentDrawerData.nowSession || (_currentDrawerData.todaySessions && _currentDrawerData.todaySessions.find(function (s) { return String(s._id) === String(sessionId); })));
  if (nowSess) {
    if (nowSess.date) qs.push('date=' + encodeURIComponent(nowSess.date));
    if (nowSess.periodNumber) qs.push('period=' + encodeURIComponent(nowSess.periodNumber));
    if (nowSess.deptCode) qs.push('deptCode=' + encodeURIComponent(nowSess.deptCode));
    if (nowSess.subjectCode) qs.push('subjectCode=' + encodeURIComponent(nowSess.subjectCode));
    if (nowSess.classId) qs.push('classId=' + encodeURIComponent(nowSess.classId));
  }
  var loadSubs = function () {
    return fetch('/api/controller/free-teachers?' + qs.join('&'), {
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
      if (list) list.innerHTML = window.MusterSubPicker.note('The free teachers could not be loaded. Close this and try again.', 'bad');
      if (typeof dbToast === 'function') dbToast('Something went wrong while loading the available faculty. Try again, or reload the page if it keeps happening.', 'error');
    });
}

function renderSubstituteCandidates(candidates) {
  var list = document.getElementById('sub-candidates-list');
  if (!list) return;
  list.innerHTML = candidates.length
    ? window.MusterSubPicker.rows(candidates.map(subPickerRow), { best: candidates[0] === _subCandidatesCache[0] })
    : window.MusterSubPicker.note(_subCandidatesCache.length ? 'No free teacher matches this search.' : 'No teacher is free in this period.');
}

// One free teacher from the server -> one row of the shared list
function subPickerRow(c) {
  var tags = Array.isArray(c.tags) ? c.tags : [];
  var isWarn = function (t) { return t === 'RESERVED' || t === 'Adjacent Class'; };
  return {
    id: String(c.trackId || c._id || ''),
    name: c.fullName || c.name || 'Teacher',
    detail: [c.designation, c.department || c.deptCode].filter(Boolean).join(', '),
    today: c.dailyLoad != null ? c.dailyLoad : c.todayPeriods,
    tags: tags.filter(function (t) { return !isWarn(t); }),
    warn: tags.filter(isWarn).map(function (t) { return t === 'RESERVED' ? 'Already asked for another class' : 'Teaches right before or after'; })
  };
}

document.addEventListener('click', function (e) {
  var go = e.target.closest && e.target.closest('.sub-go[data-sub]');
  if (!go) return;
  if (go.closest('#sub-candidates-list')) confirmAssignSubstitute(go.dataset.sub);
  else if (go.closest('#fl-sub-candidates-list')) confirmDirectAssignSub(go.dataset.sub);
});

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

function confirmAssignSubstitute(trackId) {
  if (!_currentSessionActionId) return;
  var reason = document.getElementById('sub-assign-reason')?.value || '';
  var token = getToken();
    var btn = document.querySelector('#sub-candidates-list [data-sub="' + CSS.escape(trackId) + '"]');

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
    closeModal(modal);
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
    openModal(modal);
  }
}

function closeCancelSessionModal() {
  var modal = document.getElementById('cancel-session-modal');
  if (modal) {
    closeModal(modal);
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
    openModal(modal);
  }
  if (typeof window.loadFreeRoomsForModal === 'function') {
    var nowSess = _currentDrawerData && (_currentDrawerData.nowSession || (_currentDrawerData.todaySessions && _currentDrawerData.todaySessions.find(function (s) { return String(s._id) === String(sessionId); })));
    window.loadFreeRoomsForModal({
      date: nowSess && nowSess.date,
      period: nowSess && nowSess.periodNumber,
      span: nowSess && nowSess.span,
      excludeRoom: currentRoom || ''
    });
  }
}

function closeMoveRoomModal() {
  var modal = document.getElementById('move-room-modal');
  if (modal) {
    closeModal(modal);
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
    openModal(modal);
  }
}

function closeSessionNoteModal() {
  var modal = document.getElementById('session-note-modal');
  if (modal) {
    closeModal(modal);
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

// Student record: drawn by admin.students.js, with the record of this portal and the warning letter
function openStudentRecordModal(trackId, tab) {
  _currentStudentRecord = null;
  window.openStuDetail(trackId, tab, {
    trust: true,
    buttons: canCtrl('warnStudents') ? '<button type="button" class="stx-btn" onclick="generateWarningLetterFromCurrent()"><re-icon icon="file-text" size="14"></re-icon>Warning letter</button>' : '',
    wait: function (el) { window.CtrlSkeleton.record(el); },
    close: function () { closeStudentRecordModal(); },
    load: function () {
      return apiCall('GET', '/controller/students/' + encodeURIComponent(trackId) + '/record').then(function (data) {
        if (!data || !data.overview) throw new Error('Failed to load student');
        _currentStudentRecord = data;
        return { data: data.overview };
      });
    }
  });
}

function closeStudentRecordModal() {
  window.closeStuDetail();
  _currentStudentRecord = null;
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
  if (stats.overallPct == null) { dbToast('No attendance has been marked for this student yet.', 'warn'); return; }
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
    var pct = stats.overallPct;
    var held = stats.totalHeld || 0;
    var att = stats.totalAtt || 0;
    var thresh = math.threshold || 75;
    wlBody.innerHTML = '<p>Dear Parent / Guardian,</p>' +
      '<p>This is to bring to your urgent notice that your ward <strong>' + escapeHtml(sName) + '</strong> (Register No: <strong>' + escapeHtml(sReg) + '</strong>, Class: <strong>' + escapeHtml(sClass) + '</strong>) currently has an overall attendance of <strong>' + pct + '%</strong> (' + att + ' of ' + held + ' classes attended' + (stats.adjustmentPct ? ', with a correction of ' + (stats.adjustmentPct > 0 ? '+' : '') + stats.adjustmentPct + '%' : '') + '), which is below the institutional minimum requirement of <strong>' + thresh + '%</strong>.</p>' +
      '<p>You are requested to advise your ward to attend all upcoming classes regularly to avoid condonation or examination eligibility restrictions.</p>';
  }

  var cachedInst = (window.Guard && window.Guard.publicSettings && window.Guard.publicSettings.institution) || (window._pubSettings && window._pubSettings.institution) || {};
  _applyWarningLetterInstitution(cachedInst);

  var modal = document.getElementById('warning-letter-modal');
  if (modal) {
    openModal(modal);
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
    closeModal(modal);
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

function renderTrendChart(items) {
  var wrap = document.getElementById('chart-bars-wrap');
  if (!wrap) return;

  if (!items.length) {
    wrap.innerHTML = '<div class="chart-placeholder">No attendance records found for the past 7 days.</div>';
    return;
  }

  wrap.innerHTML = items.map(function (item) {
    // A day nobody marked (or a Sunday) has no percentage; it is not 0%
    if (!item.total) {
      return '<div class="chart-bar-col" title="No attendance marked"><span class="chart-bar-pct is-none">–</span><div class="chart-bar-pillar is-none"></div><span class="chart-bar-day">' + item.day + '</span></div>';
    }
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


function renderHodMatrix(hods) {
  var tbody = document.getElementById('hod-matrix-tbody');
  if (!tbody) return;

  tbody.innerHTML = hods.map(function (h) {
    return '' +
      '<tr>' +
        '<td><strong>' + escapeHtml(h.deptName) + '</strong></td>' +
        '<td>' + escapeHtml(h.deptCode) + '</td>' +
        '<td>' + escapeHtml(h.hodName) + '</td>' +
        '<td>' + escapeHtml(h.courseType) + '</td>' +
        '<td>' + escapeHtml(h.branch) + '</td>' +
      '</tr>';
  }).join('');
}

// ── LEAVE APPROVALS WORKFLOW (Students) ─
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
  var url = '/api/controller/leaves/student?status=' + encodeURIComponent(leaveFilterStatus);
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('leaves-tbody');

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
        : '<span class="status-tag pending">' + (String(leave.advisorStatus || '').toLowerCase() === 'pending' ? 'With the advisor' : 'Pending') + '</span>';

    var dateRange = leave.fromDate === leave.toDate ? formatDDMMYYYY(leave.fromDate) : (formatDDMMYYYY(leave.fromDate) + ' <re-icon icon="arrow-right"></re-icon> ' + formatDDMMYYYY(leave.toDate));

    var approveBtn = isApproved
      ? '<button class="btn btn-sm btn-sec" disabled data-disabled-title="Already approved" data-disabled-reason="This leave request has already been approved. Click Reject only if you need to revoke it." style="opacity:0.6;cursor:not-allowed;background:#f1f5f9;color:#64748b;border:1px solid #cbd5e1;"><re-icon icon="check" size="13"></re-icon> Approved</button>'
      : '<button class="btn btn-sm btn-pri" onclick="openSingleLeaveAction(\'approve\', \'' + leave._id + '\')"><re-icon icon="check" size="13"></re-icon> Approve</button>';

    var rejectBtn = isRejected
      ? '<button class="btn btn-sm btn-sec" disabled data-disabled-title="Already rejected" data-disabled-reason="This leave request has already been rejected. Click Approve if you want to approve it instead." style="opacity:0.6;cursor:not-allowed;background:#f1f5f9;color:#94a3b8;border:1px solid #cbd5e1;"><re-icon icon="x" size="13"></re-icon> Rejected</button>'
      : '<button class="btn btn-sm btn-danger" onclick="openSingleLeaveAction(\'reject\', \'' + leave._id + '\')"><re-icon icon="x" size="13"></re-icon> Reject</button>';

    var checkDisabled = (isApproved || isRejected)
      ? 'disabled style="cursor:not-allowed;opacity:0.35;" data-disabled-title="Already decided" data-disabled-reason="Bulk actions only apply to pending requests. This leave is already ' + (isApproved ? 'approved' : 'rejected') + '."'
      : '';

    return '' +
      '<tr' + (leave.studentTrackId ? ' data-student="' + escapeHtml(leave.studentTrackId) + '" tabindex="0"' : '') + '>' +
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
    openModal(modal);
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
    openModal(modal);
  }
}

function closeLeaveActionModal() {
  var modal = document.getElementById('leave-action-modal');
  if (modal) {
    closeModal(modal);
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
        type: 'student',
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

window.ADMIN_STUDENTS_CONFIG = {
  hostId: 'tab-stu-directory',
  drawerModalId: 'student-record-modal',
  hideDept: true,
  showHeader: false,
  readOnlyActions: true
};

var _ctrlCatalogPromise = null;
function ensureControllerCatalog() {
  if (window._ctrlCatalog && window._ctrlCatalog.loaded) return Promise.resolve(window._ctrlCatalog);
  if (_ctrlCatalogPromise) return _ctrlCatalogPromise;
  var token = getToken();
  _ctrlCatalogPromise = fetch('/api/classes', {
    headers: token ? { 'Authorization': 'Bearer ' + token } : {}
  })
    .then(function (r) { return r.json().catch(function () { return {}; }); })
    .then(function (res) {
      var list = Array.isArray(res) ? res : (res.classes || (res.data && res.data.classes) || res.data || []);
      var classes = Array.isArray(list) ? list : [];
      var batchSet = {};
      classes.forEach(function (c) {
        if (c && c.batch) batchSet[String(c.batch).trim()] = true;
      });
      var batches = Object.keys(batchSet).sort().reverse();
      window._ctrlCatalog = { loaded: true, classes: classes, batches: batches, depts: [] };
      return window._ctrlCatalog;
    })
    .catch(function () {
      window._ctrlCatalog = { loaded: true, classes: [], batches: [], depts: [] };
      return window._ctrlCatalog;
    });
  return _ctrlCatalogPromise;
}

function loadStudentsData() {
  if (typeof window.initStudentsPage === 'function') {
    ensureControllerCatalog().then(function () {
      window.initStudentsPage();
    });
    return;
  }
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
    var pct = s.attendancePct != null ? s.attendancePct : null;
    var standing = pct === null
      ? '<span class="status-tag">No records yet</span>'
      : pct >= s.minimum
      ? '<span class="status-tag approved" style="font-weight:700;">' + pct + '%</span>'
      : pct >= s.condonationMin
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

    return '<tr data-student="' + escapeHtml(s.trackId || s._id) + '" tabindex="0">' +
      '<td class="sticky-col"><strong>' + escapeHtml(regNo) + '</strong></td>' +
      '<td><div style="font-weight:600;color:var(--td);">' + escapeHtml(s.fullName || '—') + '</div></td>' +
      '<td>' + escapeHtml(classSec) + '</td>' +
      '<td>' + escapeHtml(s.department || '—') + '</td>' +
      '<td>' + entryBadge + '</td>' +
      '<td>' + residencyBadge + '</td>' +
      '<td>' + escapeHtml(s.gender || '—') + '</td>' +
      '<td>' + (s.classesAttended || 0) + ' / ' + (s.classesHeld || 0) + '</td>' +
      '<td>' + standing + (s.attendancePct != null ? window.CtrlGraph.meter(pct, 100, window.CtrlGraph.pctTone(pct, s.minimum)) : '') + '</td>' +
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
    var topicDisplay = rec.topic && rec.topic !== '—' ? escapeHtml(rec.topic) : '<span style="color:#94a3b8;font-style:italic;">No topic entered</span>';
    var notesDisplay = rec.notes && rec.notes !== '—' ? escapeHtml(rec.notes) : '<span style="color:#94a3b8;font-style:italic;">—</span>';
    var periodsStr = Array.isArray(rec.periodNumbers) && rec.periodNumbers.length ? rec.periodNumbers.join(', ') : (rec.periodNumber || '1');
    return '' +
      '<tr>' +
        '<td><strong>' + escapeHtml(rec.className + (rec.section && rec.section !== '—' ? ' (' + rec.section + ')' : '')) + '</strong></td>' +
        '<td>Period ' + periodsStr + '</td>' +
        '<td>' + escapeHtml(rec.subjectName || rec.subjectTrackId) + '</td>' +
        '<td>' + escapeHtml(rec.markedByName || rec.markedBy) + '</td>' +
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

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      cachedDefaulters = data.defaulters || [];
      var badge = document.getElementById('defaulter-count-badge');
      if (badge) badge.textContent = (data.totalDefaulters != null ? data.totalDefaulters : cachedDefaulters.length) + ' students';

      var bAll = document.getElementById('count-def-all');
      if (bAll) bAll.textContent = data.totalDefaulters != null ? data.totalDefaulters : cachedDefaulters.length;
      var bCond = document.getElementById('count-def-cond');
      if (bCond) bCond.textContent = data.condonationCount != null ? data.condonationCount : 0;
      var bCrit = document.getElementById('count-def-crit');
      if (bCrit) bCrit.textContent = data.criticalCount != null ? data.criticalCount : 0;
      var from = data.condonationBand[0];
      _defBands = { minimum: data.threshold, condonation: from + '% to ' + data.threshold + '%', critical: 'Below ' + from + '%' };
      [['lbl-def-cond', _defBands.condonation], ['lbl-def-crit', _defBands.critical], ['def-reset-min', 'Reset to ' + data.threshold + '%']].forEach(function (x) {
        var el = document.getElementById(x[0]);
        if (el) el.textContent = x[1];
      });
      window.CtrlGraph.parts('short-graph', [
        { label: _defBands.condonation, value: Number(data.condonationCount) || 0, tone: 'low' },
        { label: _defBands.critical, value: Number(data.criticalCount) || 0, tone: 'bad' }
      ]);

      var threshLbl = document.getElementById('defaulter-threshold-lbl');
      if (threshLbl) threshLbl.textContent = 'below ' + data.threshold + '% this academic year, up to yesterday';

      if (!cachedDefaulters.length) {
        tbody.innerHTML = '<tr><td colspan="10" class="text-center">No students in this band below minimum attendance threshold! <re-icon icon="confetti"></re-icon></td></tr>';
        return;
      }

      // Start unchecked so bulk mutating actions require intentional selection
      var tickAll = document.getElementById('defaulter-select-all');
      if (tickAll) {
        tickAll.checked = false;
        tickAll.indeterminate = false;
      }

      tbody.innerHTML = cachedDefaulters.map(function (d) {
        var bandBadge = d.band === 'condonation'
          ? '<span class="status-tag pending" style="background:#fffbeb;color:#d97706;">' + escapeHtml(_defBands.condonation) + '</span>'
          : '<span class="status-tag rejected" style="background:#fef2f2;color:#dc2626;">' + escapeHtml(_defBands.critical) + '</span>';
        var classesNeededStr = d.classesNeeded != null ? (d.classesNeeded + ' classes') : '—';
        var adjVal = Number(d.adjustmentPct || 0);
        var adjBadge = adjVal !== 0
          ? '<div><span class="cx-adj-pill' + (adjVal < 0 ? ' is-neg' : '') + '">incl. ' + (adjVal > 0 ? '+' : '') + adjVal + '% adj</span></div>'
          : '';

        return '<tr data-student="' + escapeHtml(d.studentTrackId || '') + '" tabindex="0">' +
          '<td><input type="checkbox" class="defaulter-item-check" data-trackid="' + escapeHtml(d.studentTrackId) + '" onchange="updateDefaulterSelectionUI()"></td>' +
          '<td><strong>' + escapeHtml(d.regNo || '—') + '</strong></td>' +
          '<td><strong>' + escapeHtml(d.name || 'Student') + '</strong></td>' +
          '<td>' + escapeHtml(d.className || '') + '<span class="cx-note">' + escapeHtml(d.deptName || '') + '</span></td>' +
          '<td>' + (d.classesHeld || 0) + '</td>' +
          '<td>' + (d.classesAttended || 0) + '</td>' +
          '<td><strong style="color:#ef4444;">' + d.pct + '%</strong>' + adjBadge + window.CtrlGraph.meter(d.pct, 100, window.CtrlGraph.pctTone(d.pct, d.threshold)) + '</td>' +
          '<td>' + bandBadge + '</td>' +
          '<td><span class="chip chip-red">' + classesNeededStr + '</span></td>' +
          '<td><button class="btn btn-sm btn-sec" onclick="openStudentRecordModal(\'' + escapeHtml(d.studentTrackId) + '\')">Open</button></td>' +
        '</tr>';
      }).join('');
      updateDefaulterSelectionUI();
    })
    .catch(function (err) {
      console.error('[Defaulters Error]:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="10" class="text-center" style="color:#ef4444;">Failed to load defaulters: ' + escapeHtml(err.message) + '</td></tr>';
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
    if (!window.MusterExport || typeof window.MusterExport.trigger !== 'function') {
      throw new Error('Export authorization service is unavailable.');
    }
    var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
    var deptMatch = String(apiPath || '').match(/[?&]deptCode=([^&]+)/i);
    var deptCode = deptMatch ? decodeURIComponent(deptMatch[1]) : '';
    var effDeptId = (typeof isCtrlPrincipal === 'function' && isCtrlPrincipal() ? (typeof selectedDeptFilter !== 'undefined' ? selectedDeptFilter : '') : (typeof controllerContext !== 'undefined' && controllerContext && controllerContext.deptId || '')) || '';
    var ctrlFilters = {};
    if (deptCode) ctrlFilters.deptCode = deptCode;
    if (effDeptId) ctrlFilters.deptId = String(effDeptId);
    await window.MusterExport.trigger({
      button: btn,
      reportType: reportType,
      format: 'xlsx',
      sourcePortal: 'controller',
      sourcePage: window.location.pathname,
      title: String(fileName || reportType).replace(/\.csv$/i, ''),
      filters: ctrlFilters,
      options: deptCode ? { deptCode: deptCode } : {}
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Could not prepare the export right now. Please try again.', 'error', err);
  }
}

function exportDefaultersCsv() {
  _triggerControllerCsvExport('/controller/export/defaulters.csv', 'controller-defaulters', 'defaulters.csv');
}

function toggleSelectAllDefaulters(master) {
  var checks = document.querySelectorAll('.defaulter-item-check');
  checks.forEach(function (c) { c.checked = master.checked; });
  updateDefaulterSelectionUI();
}

function getSelectedDefaulterTrackIds() {
  return Array.prototype.slice.call(document.querySelectorAll('.defaulter-item-check:checked'))
    .map(function (c) { return c.getAttribute('data-trackid'); })
    .filter(Boolean);
}

function updateDefaulterSelectionUI() {
  var all = Array.prototype.slice.call(document.querySelectorAll('.defaulter-item-check'));
  var checkedCount = 0;
  all.forEach(function (cb) {
    if (cb.checked) checkedCount++;
    var row = cb.closest('tr');
    if (row) row.classList.toggle('is-selected', cb.checked);
  });
  var tickAll = document.getElementById('defaulter-select-all');
  if (tickAll) {
    tickAll.checked = all.length > 0 && checkedCount === all.length;
    tickAll.indeterminate = checkedCount > 0 && checkedCount < all.length;
  }
  var bar = document.getElementById('def-sel-bar');
  var countEl = document.getElementById('def-sel-count');
  if (countEl) countEl.textContent = String(checkedCount);
  if (bar) bar.style.display = checkedCount > 0 ? 'flex' : 'none';
}

function clearDefaulterSelection() {
  document.querySelectorAll('.defaulter-item-check').forEach(function (c) { c.checked = false; });
  updateDefaulterSelectionUI();
}

var _defAdjustMode = 'target';

function setDefAdjustMode(mode) {
  _defAdjustMode = mode === 'delta' ? 'delta' : 'target';
  var bT = document.getElementById('def-adj-mode-target');
  var bD = document.getElementById('def-adj-mode-delta');
  if (bT) bT.classList.toggle('act', _defAdjustMode === 'target');
  if (bD) bD.classList.toggle('act', _defAdjustMode === 'delta');
  var lbl = document.getElementById('def-adjust-value-lbl');
  var inp = document.getElementById('def-adjust-value');
  var hint = document.getElementById('def-adjust-hint');
  if (_defAdjustMode === 'target') {
    if (lbl) lbl.textContent = 'Target attendance percentage (%)';
    if (inp) { inp.min = '0'; inp.max = '100'; inp.value = '75'; }
    if (hint) hint.textContent = 'Each selected student receives the exact delta needed to reach this percentage.';
  } else {
    if (lbl) lbl.textContent = 'Adjustment delta (%) — use negative to deduct';
    if (inp) { inp.min = '-100'; inp.max = '100'; inp.value = '5'; }
    if (hint) hint.textContent = 'Example: 5 adds +5% to each selected student (clamped between 0% and 100%).';
  }
}

// The minimum and the bands of the Shortage list, as the server judged it
var _defBands = { minimum: '', condonation: 'Condonation', critical: 'Critical' };

function openDefAdjustModal(preset) {
  if (window.CtrlAccess && window.CtrlAccess.isActingHod) {
    dbToast('Only the department’s own HOD or the Principal can adjust attendance percentages.', 'warning');
    return;
  }
  var ids = getSelectedDefaulterTrackIds();
  if (!ids.length) {
    dbToast('Please select at least one student first.', 'warning');
    return;
  }
  var countEl = document.getElementById('def-adjust-count');
  if (countEl) countEl.textContent = String(ids.length);
  setDefAdjustMode('target');
  var titleEl = document.getElementById('def-adjust-title');
  var reasonEl = document.getElementById('def-adjust-reason');
  var valEl = document.getElementById('def-adjust-value');
  if (preset === 'minimum') {
    if (titleEl) titleEl.textContent = 'Reset Attendance to ' + _defBands.minimum + '%';
    if (valEl) valEl.value = String(_defBands.minimum);
    if (reasonEl) reasonEl.value = 'Reset attendance to ' + _defBands.minimum + '% eligibility threshold';
  } else {
    if (titleEl) titleEl.textContent = 'Adjust Attendance %';
    if (reasonEl) reasonEl.value = '';
  }
  var modal = document.getElementById('def-adjust-modal');
  if (modal) {
    bindDialog(modal, closeDefAdjustModal);
    openModal(modal);
    if (reasonEl) setTimeout(function () { reasonEl.focus(); }, 0);
  }
}

function closeDefAdjustModal() {
  var modal = document.getElementById('def-adjust-modal');
  if (modal) {
    closeModal(modal);
  }
}

function confirmDefAdjust(btnArg) {
  var ids = getSelectedDefaulterTrackIds();
  if (!ids.length) {
    closeDefAdjustModal();
    return;
  }
  var rawVal = Number(document.getElementById('def-adjust-value')?.value);
  var reason = String(document.getElementById('def-adjust-reason')?.value || '').trim();
  if (Number.isNaN(rawVal)) {
    dbToast('Enter a valid percentage value.', 'warning');
    return;
  }
  if (_defAdjustMode === 'target' && (rawVal < 0 || rawVal > 100)) {
    dbToast('Target percentage must be between 0 and 100.', 'warning');
    return;
  }
  if (_defAdjustMode === 'delta' && (rawVal === 0 || rawVal < -100 || rawVal > 100)) {
    dbToast('Delta must be a non-zero number between -100 and 100.', 'warning');
    return;
  }
  if (reason.length < 5) {
    dbToast('Please enter a reason (at least 5 characters) for the audit log.', 'warning');
    return;
  }
  var payload = {
    studentTrackIds: ids,
    mode: _defAdjustMode,
    reason: reason
  };
  if (_defAdjustMode === 'target') payload.targetPct = rawVal;
  else payload.deltaPct = rawVal;

  var token = getToken();
  var runReq = function () {
    return fetch('/api/controller/defaulters/adjust', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); })
      .then(function (res) {
        closeDefAdjustModal();
        if (typeof dbToast === 'function') dbToast(res.message || 'Attendance adjusted.', 'success');
        loadDefaultersData(_activeDefaulterBand);
        return res;
      });
  };
  (typeof withBtn === 'function' ? withBtn(btnArg, { busy: 'Applying…', done: 'Applied' }, runReq) : runReq())
    .catch(function (err) {
      if (typeof dbToast === 'function') dbToast(err.message || 'Could not adjust attendance right now.', 'error', err);
    });
}

async function revertSelectedAdjustments(btnArg) {
  if (window.CtrlAccess && window.CtrlAccess.isActingHod) {
    dbToast('Only the department’s own HOD or the Principal can revert manual adjustments.', 'warning');
    return;
  }
  var ids = getSelectedDefaulterTrackIds();
  if (!ids.length) {
    dbToast('Select at least one student first.', 'warning');
    return;
  }
  var reason = await showPrompt('Revert all manual (ADMIN_MANUAL) attendance adjustments for ' + ids.length + ' selected student(s)? Dispute bonuses and penalties stay untouched. Reason:', '', 'Revert Manual Adjustments');
  if (reason === null) return;
  reason = String(reason || '').trim();
  if (reason.length < 5) {
    dbToast('Please enter a reason (at least 5 characters) for the audit log.', 'warning');
    return;
  }
  var token = getToken();
  var runReq = function () {
    return fetch('/api/controller/defaulters/revert-adjustments', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentTrackIds: ids, reason: reason })
    })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); })
      .then(function (res) {
        if (typeof dbToast === 'function') dbToast(res.message || 'Adjustments reverted.', 'success');
        loadDefaultersData(_activeDefaulterBand);
        return res;
      });
  };
  (typeof withBtn === 'function' ? withBtn(btnArg, { busy: 'Reverting…', done: 'Reverted' }, runReq) : runReq())
    .catch(function (err) {
      if (typeof dbToast === 'function') dbToast(err.message || 'Could not revert adjustments right now.', 'error', err);
    });
}

async function notifySelectedAdvisors(btnArg) {
  var ids = getSelectedDefaulterTrackIds();
  if (!ids.length) {
    dbToast('Select at least one student first.', 'warning');
    return;
  }
  var note = await showPrompt('Send a follow-up alert to the Class Advisor(s) of ' + ids.length + ' selected student(s). Optional note:', '', 'Notify Class Advisors');
  if (note === null) return;
  var token = getToken();
  var runReq = function () {
    return fetch('/api/controller/defaulters/notify-advisors', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentTrackIds: ids, customNote: String(note || '').trim() })
    })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); })
      .then(function (res) {
        if (typeof dbToast === 'function') dbToast(res.message || 'Class advisors notified.', 'success');
        return res;
      });
  };
  (typeof withBtn === 'function' ? withBtn(btnArg, { busy: 'Notifying…', done: 'Sent' }, runReq) : runReq())
    .catch(function (err) {
      if (typeof dbToast === 'function') dbToast(err.message || 'Could not notify class advisors right now.', 'error', err);
    });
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
    openModal(modal);
  }
}

function closeMeetDefaultersModal() {
  var modal = document.getElementById('meet-modal');
  if (modal) {
    closeModal(modal);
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
// The report picker. Each report keeps its own loader; `csv` is its export, when it has one.
var CTRL_REPORTS = {
  daily: { sec: 'rpt-daily-sec', load: function () { loadDailyReport(); }, csv: function () { exportDailyReportCsv(); } },
  weekly: { sec: 'rpt-weekly-sec', load: function () { window.loadWeeklyReport(); } },
  monthly: { sec: 'rpt-monthly-sec', load: function () { loadMonthlyReport(); }, csv: function () { exportReportToCsv(); } },
  semester: { sec: 'rpt-semester-sec', load: function () { loadSemesterReport(); }, csv: function () { exportReportToCsv(); } },
  subjects: { sec: 'rpt-subjects-sec', load: function () { window.loadSubjectsReport(); } },
  punctuality: { sec: 'rpt-punct-sec', load: function () { loadPunctualityReport(); }, csv: function () { exportPunctualityCsv(); } },
  heatmap: { sec: 'rpt-heat-sec', load: function () { loadHeatmapReport(); } }
};

function switchReportTab(tab) {
  if (tab === 'exam-eligibility') {
    window.CtrlScreens.showShortage('exam');
    nav('attendance', 'shortage');
    return;
  }
  if (!CTRL_REPORTS[tab]) tab = 'daily';
  window._activeReportTab = tab;
  Object.keys(CTRL_REPORTS).forEach(function (key) {
    var sec = document.getElementById(CTRL_REPORTS[key].sec);
    if (sec) sec.style.display = key === tab ? 'block' : 'none';
  });
  var picker = document.getElementById('rpt-picker');
  if (picker) picker.value = tab;
  var exportBtn = document.getElementById('rpt-export-btn');
  if (exportBtn) exportBtn.style.display = CTRL_REPORTS[tab].csv ? '' : 'none';
  CTRL_REPORTS[tab].load();
}

function exportActiveReport() {
  var report = CTRL_REPORTS[window._activeReportTab || 'daily'];
  if (report && report.csv) report.csv();
}

function loadDailyReport() {
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('daily-rpt-tbody', 6, 6);
  var token = getToken();
  var dateStr = document.getElementById('rpt-daily-picker')?.value || todayIST();
  var url = '/api/controller/reports/daily?date=' + encodeURIComponent(dateStr);
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  var tbody = document.getElementById('daily-rpt-tbody');

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var s = data.summary || {};
      var setVal = function(id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
      setVal('dr-scheduled', s.totalScheduled || 0);
      setVal('dr-held', s.held || 0);
      setVal('dr-ontime', s.held ? (s.onTimeRate || 0) + '%' : '–');
      setVal('dr-late', s.markedLate || 0);
      setVal('dr-overdue', s.overdue || 0);
      setVal('dr-presence', s.held ? (s.averagePresence || 0) + '%' : '–');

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
          '<td><span style="color:#2563eb;font-weight:700;">' + (row.onTime || 0) + (row.held ? ' (' + (row.onTimePct || 0) + '%)' : '') + '</span></td>' +
          '<td><span style="color:#d97706;font-weight:700;">' + (row.late || 0) + '</span></td>' +
          '<td><strong>' + (row.held ? (row.presencePct || 0) + '%' : '–') + '</strong></td>' +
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
    !window.Guard?.access?.flags?.isSudo && (
      window.controllerCtx?.role === 'principal' ||
      window.Guard?.access?.flags?.isPrincipal
    )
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
      var box = document.getElementById('broadcast-history-list');
      if (box) box.innerHTML = '<div class="cx-empty">Couldn’t load the notices sent.</div>';
    });
}

// ── FACULTY WORKLOAD & SCHEDULE (uses TTWorkloadView from Timetable Studio)
var _ctrlWlState = {
  tab: 'faculty',
  selectedFaculty: 'all',
  entries: [],
  classes: [],
  teachers: [],
  staffByName: {},
  workloadByTeacher: {},
  deptCode: ''
};

function _ctrlWlNormDay(d) {
  var map = { mon: 'Mon', monday: 'Mon', tue: 'Tue', tuesday: 'Tue', wed: 'Wed', wednesday: 'Wed', thu: 'Thu', thursday: 'Thu', fri: 'Fri', friday: 'Fri', sat: 'Sat', saturday: 'Sat' };
  var k = String(d || '').trim().toLowerCase();
  return map[k] || map[k.slice(0, 3)] || 'Mon';
}

function _ctrlWlPeriodNum(p) {
  var m = String(p || '').match(/\d+/);
  return m ? parseInt(m[0], 10) : 1;
}

function _ctrlWlBuildWeeklyGrid(entries) {
  if (typeof TeacherTimetable !== 'undefined' && typeof TeacherTimetable.renderHtml === 'function') {
    return TeacherTimetable.renderHtml({
      timingSets: TeacherTimetable.CANONICAL_TIMING_SETS,
      slots: entries || [],
      classes: _ctrlWlState.classes || [],
      timeFormat: '12h',
      theme: 'light'
    });
  }
  var days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var maxP = 8;
  var byDayP = {};
  (entries || []).forEach(function (e) {
    var d = _ctrlWlNormDay(e.day);
    var p = _ctrlWlPeriodNum(e.period);
    if (p > maxP) maxP = p;
    var key = d + '_' + p;
    if (!byDayP[key]) byDayP[key] = [];
    byDayP[key].push(e);
  });
  var cols = [];
  for (var i = 1; i <= maxP; i++) cols.push(i);
  var html = '<div class="wl-table-wrap"><table class="wl-settings-table" style="min-width:780px;border-collapse:collapse;"><thead><tr><th style="width:68px;">Day</th>' +
    cols.map(function (p) { return '<th style="text-align:center;">P' + p + '</th>'; }).join('') +
    '</tr></thead><tbody>';
  days.forEach(function (d) {
    html += '<tr><td style="font-weight:700;color:var(--td,#1d1b3a);background:#f8f8fb;">' + d + '</td>';
    cols.forEach(function (p) {
      var list = byDayP[d + '_' + p] || [];
      if (!list.length) {
        html += '<td style="padding:6px;"></td>';
        return;
      }
      html += '<td style="padding:4px;vertical-align:top;">' + list.map(function (e) {
        var isLab = String(e.type || '').toLowerCase() === 'lab';
        var sub = escapeHtml(e.subject || 'Subject');
        var sec = escapeHtml(e.section || '');
        var rm = escapeHtml(e.room || '');
        return '<div class="ttx-card-wrap ttx-wm-colored ' + (isLab ? 'lab' : 'theory') + '"' +
          ' data-ttx-subject="' + escapeHtml(e.subject || '') + '"' +
          ' data-ttx-section="' + escapeHtml(e.section || '') + '"' +
          ' data-ttx-room="' + escapeHtml(e.room || '') + '">' +
          '<div class="faculty-slot-top"><span class="faculty-slot-sub">' + sub + '</span></div>' +
          '<div class="faculty-slot-meta">' + sec + (rm ? ' · ' + rm : '') + '</div>' +
          '</div>';
      }).join('') + '</td>';
    });
    html += '</tr>';
  });
  html += '</tbody></table></div>';
  return html;
}

function _ctrlWlBuildCtx() {
  var entries = _ctrlWlState.entries || [];
  var staffByName = _ctrlWlState.staffByName || {};
  var deptCode = _ctrlWlState.deptCode || controllerContext.deptCode || controllerContext.deptName || '';
  return {
    TEACHERS: _ctrlWlState.teachers || [],
    workloadTab: _ctrlWlState.tab,
    selectedFaculty: _ctrlWlState.selectedFaculty || 'all',
    userDeptId: '',
    currentUserDeptCode: deptCode,
    getAllClassesEntries: function () { return entries; },
    getAnnotatedTeacherViewEntries: function (list) { return list || entries; },
    getTeacherDeptCode: function (name) {
      var t = staffByName[String(name || '').toLowerCase()];
      return (t && (t.deptCode || t.department)) || deptCode;
    },
    getTeacherPolicyLimits: function (name) {
      var key = String(name || '').trim().toLowerCase();
      var t = staffByName[key] || null;
      var canon = (_ctrlWlState.workloadByTeacher && _ctrlWlState.workloadByTeacher[key]) || null;
      var ov = (t && t.workloadOverride) || {};
      var minW = ov.minPerWeek != null ? Number(ov.minPerWeek) : (canon && canon.minPerWeek != null ? Number(canon.minPerWeek) : null);
      var maxW = ov.maxPerWeek != null ? Number(ov.maxPerWeek) : (canon && canon.allowedMax != null ? Number(canon.allowedMax) : null);
      return {
        tDoc: t ? {
          _id: t._id,
          fullName: t.fullName,
          designation: t.designation,
          department: t.department || deptCode,
          deptId: t.deptId,
          responsibilities: []
        } : null,
        totalLoad: maxW,
        floorLoad: minW
      };
    },
    getTeacherSummaryData: function (facName, annotatedAll) {
      var key = String(facName || '').trim().toLowerCase();
      var t = staffByName[key] || null;
      var canon = (_ctrlWlState.workloadByTeacher && _ctrlWlState.workloadByTeacher[key]) || null;
      var pol = (t && t.policyWorkload) || {};
      var ov = (t && t.workloadOverride) || {};
      var minW = ov.minPerWeek != null ? Number(ov.minPerWeek) : (canon && canon.minPerWeek != null ? Number(canon.minPerWeek) : null);
      var maxW = ov.maxPerWeek != null ? Number(ov.maxPerWeek) : (canon && canon.allowedMax != null ? Number(canon.allowedMax) : null);
      var mine = (annotatedAll || entries).filter(function (e) {
        return e && String(e.teacher || '').trim().toLowerCase() === key;
      });
      var theory = 0, lab = 0;
      var sections = new Set(), rooms = new Set(), subjects = new Set();
      mine.forEach(function (e) {
        var dur = Number(e.duration || 1);
        if (String(e.type || '').toLowerCase() === 'lab') lab += dur;
        else theory += dur;
        if (e.section) sections.add(e.section);
        if (e.room) rooms.add(e.room);
        if (e.subject) subjects.add(e.subject);
      });
      // The rulebook's figures: added up from the cells, a combined class would count once for every section
      if (canon && typeof canon.theoryHours === 'number') { theory = canon.theoryHours; lab = canon.labHours; }
      var canonicalHours = (canon && typeof canon.workload === 'number')
        ? canon.workload
        : ((t && typeof t.weeklyHours === 'number') ? t.weeklyHours : (theory + lab));
      return {
        entries: mine,
        workload: canonicalHours,
        theoryHours: theory,
        labHours: lab,
        hasPolicy: Boolean(maxW > 0),
        allowedMax: maxW,
        weeklyMin: minW,
        maxPerDay: ov.maxPerDay != null ? Number(ov.maxPerDay) : (pol.maxPerDay != null ? Number(pol.maxPerDay) : 5),
        sections: sections,
        rooms: rooms,
        subjects: subjects
      };
    },
    renderTeacherWeeklyGrid: _ctrlWlBuildWeeklyGrid,
    emptyState: function (title, sub) {
      return '<div class="wl-empty-inline"><h3>' + escapeHtml(title || 'No slots scheduled') + '</h3><p>' + escapeHtml(sub || '') + '</p></div>';
    },
    filterFacultyDropdown: function (query, inputEl) {
      var q = String(query || '').trim().toLowerCase();
      var menu = document.getElementById('tt-faculty-dropdown-menu');
      var list = document.getElementById('tt-faculty-options-list');
      var empty = document.getElementById('tt-faculty-dropdown-empty');
      var emptyQ = document.getElementById('tt-empty-faculty-query');
      var clearBtn = document.getElementById('tt-faculty-search-clear');
      if (clearBtn) clearBtn.style.display = q ? '' : 'none';
      if (!list) return;
      var shown = 0;
      list.querySelectorAll('.tt-dropdown-item').forEach(function (item) {
        var hay = String(item.getAttribute('data-search') || item.textContent || '').toLowerCase();
        var match = !q || hay.indexOf(q) !== -1;
        item.style.display = match ? '' : 'none';
        if (match) shown++;
      });
      if (empty) empty.style.display = shown === 0 ? '' : 'none';
      if (emptyQ) emptyQ.textContent = String(query || '').trim();
      if (menu && inputEl && menu.style.display === 'none') menu.style.display = '';
    },
    compactHeader: true,
    selectFaculty: function (val) {
      _ctrlWlState.selectedFaculty = val || 'all';
      _ctrlRenderWl();
    },
    selectWorkloadTab: function (tab) {
      if (tab !== 'schedule' && tab !== 'faculty') { location.href = '/timetable'; return; } // the load rules live there
      _ctrlWlState.tab = tab;
      _ctrlWlState.selectedFaculty = 'all';
      _ctrlRenderWl();
    },
    exportWorkloadCSV: function () {
      var rows = [['Faculty', 'Total Periods', 'Theory', 'Lab', 'Sections', 'Subjects']];
      var ctx = _ctrlWlBuildCtx();
      (_ctrlWlState.teachers || []).forEach(function (name) {
        var s = ctx.getTeacherSummaryData(name, _ctrlWlState.entries);
        rows.push([name, s.workload, s.theoryHours, s.labHours, Array.from(s.sections).join('; '), Array.from(s.subjects).join('; ')]);
      });
      var csv = rows.map(function (r) {
        return r.map(function (v) { return '"' + String(v ?? '').replace(/"/g, '""') + '"'; }).join(',');
      }).join('\n');
      var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'faculty-workload.csv';
      a.click();
    }
  };
}

function _ctrlRenderWl() {
  var c = document.getElementById('ctrl-workload-container');
  if (!c || !window.TTWorkloadView) return;
  var ctx = _ctrlWlBuildCtx();
  c.innerHTML = window.TTWorkloadView.render(ctx);
  if (typeof window.TTWorkloadView.bind === 'function') {
    window.TTWorkloadView.bind(c);
  }
  [['tab-workload-fac', 'faculty'], ['tab-workload-sch', 'schedule']].forEach(function (t) {
    var btn = document.getElementById(t[0]);
    if (btn) btn.addEventListener('click', function () { ctx.selectWorkloadTab(t[1]); });
  });
  var exportBtn = document.getElementById('export-workload-btn');
  if (exportBtn) exportBtn.addEventListener('click', function () { ctx.exportWorkloadCSV(); });
  var ddTrigger = document.getElementById('tt-faculty-dropdown-trigger');
  var ddMenu = document.getElementById('tt-faculty-dropdown-menu');
  if (ddTrigger && ddMenu) {
    var toggleDd = function (open) {
      var show = open == null ? ddMenu.style.display === 'none' : Boolean(open);
      ddMenu.style.display = show ? '' : 'none';
      ddTrigger.setAttribute('aria-expanded', show ? 'true' : 'false');
      if (show) {
        var s = document.getElementById('tt-faculty-search-input');
        if (s) setTimeout(function () { s.focus(); }, 0);
      }
    };
    ddTrigger.addEventListener('click', function (e) {
      e.stopPropagation();
      toggleDd();
    });
    ddTrigger.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleDd();
      } else if (e.key === 'Escape') {
        toggleDd(false);
      }
    });
    ddMenu.addEventListener('click', function (e) {
      e.stopPropagation();
      if (e.target.closest('#tt-faculty-search-clear')) {
        var s = document.getElementById('tt-faculty-search-input');
        if (s) {
          s.value = '';
          ctx.filterFacultyDropdown('', s);
          s.focus();
        }
        return;
      }
      var item = e.target.closest('.tt-dropdown-item');
      if (item) {
        toggleDd(false);
        ctx.selectFaculty(item.getAttribute('data-value') || 'all');
      }
    });
    if (!c._wlDdOutsideBound) {
      c._wlDdOutsideBound = true;
      document.addEventListener('click', function (e) {
        if (!e.target.closest('#tt-faculty-dropdown')) {
          var m = document.getElementById('tt-faculty-dropdown-menu');
          var t = document.getElementById('tt-faculty-dropdown-trigger');
          if (m) m.style.display = 'none';
          if (t) t.setAttribute('aria-expanded', 'false');
        }
      });
    }
  }
}

function loadWorkloadSection() {
  var c = document.getElementById('ctrl-workload-container');
  if (window.CtrlSkeleton) window.CtrlSkeleton.cards('ctrl-workload-container', 4);
  if (!window.TTWorkloadView) {
    if (typeof WorkloadShared !== 'undefined') {
      var isPrincipal = isCtrlPrincipal();
      WorkloadShared.init({
        containerId: 'ctrl-workload-container',
        isPrincipal: isPrincipal,
        deptId: isPrincipal ? (selectedDeptFilter || null) : controllerContext.deptId,
        deptName: controllerContext.deptName || controllerContext.deptCode || ''
      });
    }
    return;
  }

  var token = getToken();
  var headers = token ? { 'Authorization': 'Bearer ' + token } : {};
  var deptParam = (isCtrlPrincipal() ? selectedDeptFilter : controllerContext.deptId) || '';
  var wlUrl = '/api/controller/workload?_t=' + Date.now() + (deptParam ? '&deptId=' + encodeURIComponent(deptParam) : '');
  var stUrl = '/api/controller/staff/management?_t=' + Date.now() + (deptParam ? '&deptId=' + encodeURIComponent(deptParam) : '');

  Promise.all([
    fetch(wlUrl, { headers: headers }).then(function (r) { return r.json().catch(function () { return {}; }); }),
    fetch(stUrl, { headers: headers }).then(function (r) { return r.json().catch(function () { return {}; }); }).catch(function () { return {}; })
  ]).then(function (results) {
    var wlJson = results[0] || {};
    var stJson = results[1] || {};
    var slotSources = Array.isArray(wlJson.data) ? wlJson.data : (Array.isArray(wlJson) ? wlJson : []);
    var staffList = Array.isArray(stJson.data) ? stJson.data : (Array.isArray(stJson.staff) ? stJson.staff : (Array.isArray(stJson) ? stJson : []));

    var staffByName = {};
    var teachersSet = new Set(Array.isArray(wlJson.teachers) ? wlJson.teachers : []);
    staffList.forEach(function (t) {
      if (!t || !t.fullName) return;
      staffByName[String(t.fullName).trim().toLowerCase()] = t;
      teachersSet.add(String(t.fullName).trim());
    });

    var entries = [];
    slotSources.forEach(function (st) {
      var clsName = st.className || 'General';
      var slots = st.slots || {};
      Object.keys(slots).forEach(function (key) {
        var slot = slots[key];
        if (!slot || slot.isSpanContinuation || Number(slot.spanIndex) > 0) return;
        var pStr = String(slot.period !== undefined && slot.period !== null ? slot.period : '');
        var pCode = pStr ? (pStr.startsWith('P') ? pStr : 'P' + pStr) : (key.split('_')[1] ? (key.split('_')[1].startsWith('P') ? key.split('_')[1] : 'P' + key.split('_')[1]) : 'P1');
        var teacherName = String(slot.teacher || slot.teacherName || slot.staff || '').trim();
        if (teacherName) teachersSet.add(teacherName);
        var subLabel = String(slot.subject || slot.subjectName || slot.code || 'Subject').trim();
        entries.push({
          id: slot._id || slot.id || ('slot_' + Math.random().toString(36).slice(2)),
          day: slot.day || key.split('_')[0] || 'Monday',
          period: pCode,
          duration: Number(slot.span || slot.duration || 1),
          subject: subLabel,
          teacher: teacherName,
          room: slot.room || '',
          section: clsName,
          className: clsName,
          classId: st.classId,
          timingSetCode: st.timingSetCode || slot.timingSetCode || '',
          year: st.year || slot.year || '',
          type: slot.isLab ? 'Lab' : 'Theory',
          isLab: Boolean(slot.isLab),
          isSub: Boolean(slot.isSub || slot.isSubstitute),
          isCombined: Boolean(slot.isCombined),
          combinedWith: slot.combinedWith || null,
          blendTeachers: slot.blendTeachers || null,
          blendTeachersLabel: slot.blendTeachersLabel || ''
        });
      });
    });

    _ctrlWlState.entries = entries;
    _ctrlWlState.classes = slotSources.map(function (st) {
      return {
        _id: st.classId,
        id: st.classId,
        name: st.className || 'General',
        deptId: st.deptId,
        deptName: st.deptName,
        timingSetCode: st.timingSetCode || '',
        year: st.year || ''
      };
    });
    _ctrlWlState.staffByName = staffByName;
    _ctrlWlState.workloadByTeacher = wlJson.workloadByTeacher || {};
    _ctrlWlState.teachers = Array.from(teachersSet).filter(Boolean).sort(function (a, b) { return a.localeCompare(b); });
    _ctrlWlState.deptCode = controllerContext.deptCode || controllerContext.deptName || '';
    _ctrlRenderWl();
  }).catch(function () {
    if (c) c.innerHTML = '<div class="wl-empty-inline"><h3>Could not load workload data</h3><p>Please refresh and try again.</p></div>';
  });
}

// ── APPROVALS INBOX (HOD & EXECUTIVE QUEUE) ─
var _inboxItems = [];
var _inboxCounts = {};
var _inboxFilter = 'all';
var _inboxSort = 'priority'; // 'priority' | 'newest' | 'oldest'
var _selectedInboxId = null;
var _pendingInboxRequestFromUrl = null;
try {
  var _ixUrlParams = new URLSearchParams(window.location.search || '');
  _pendingInboxRequestFromUrl = _ixUrlParams.get('request') || _ixUrlParams.get('item') || _ixUrlParams.get('id') || null;
} catch (_) {}

// BUG-050: Keep the HOD Inbox in sync with the same live notification socket that updates the bell
var _inboxLiveRefreshTimer = null;
window.addEventListener('muster:inbox-update', function () {
  if (_activePage !== 'inbox' && _activePage !== 'overview') return;
  if (_inboxMode !== 'pending' && _activePage === 'inbox') return;
  clearTimeout(_inboxLiveRefreshTimer);
  _inboxLiveRefreshTimer = setTimeout(function () {
    loadInboxData();
  }, 500);
});

function loadInboxData() {
  var listContainer = document.getElementById('inbox-items-container');
  var detailEmpty = document.getElementById('ctrl-inbox-detail-empty');
  var detailContent = document.getElementById('ctrl-inbox-detail-content');
  if (listContainer) listContainer.setAttribute('aria-busy', 'true');
  if (window.CtrlSkeleton) window.CtrlSkeleton.list('inbox-items-container', 6);

  var token = getToken();
  var sortParam = encodeURIComponent(_inboxSort || 'priority');

  var inboxUrl = '/api/controller/inbox?sort=' + sortParam + '&_t=' + Date.now();
  if (selectedDeptFilter) inboxUrl += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  fetch(inboxUrl, {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  })
  .then(function (data) {
    var rawItems = data.items || (Array.isArray(data) ? data : []);

    _inboxItems = rawItems;

    // The server counts every waiting item; the list itself holds only the oldest few of each type.
    var counts = {
      all: 0,
      faculty_leave: 0,
      student_leave: 0,
      student_od: 0,
      attendance_unlock: 0,
      unresolved_substitution: 0,
      role_access: 0,
      unavailable_slots: 0,
      event: 0,
      timetable_verification: 0,
      retro_claim: 0,
      subject_set: 0,
      escalations: 0
    };

    var serverCounts = data.counts || {};
    Object.keys(counts).forEach(function (k) {
      if (serverCounts[k] != null) counts[k] = Number(serverCounts[k]) || 0;
    });
    _inboxCounts = counts;

    Object.keys(counts).forEach(function (k) {
      var el = document.getElementById('inbox-count-' + k);
      if (!el) return;
      el.textContent = counts[k];
      if (k === 'all') return;
      el.parentElement.setAttribute('data-share', '');
      el.parentElement.style.setProperty('--share', counts.all ? Math.min(1, counts[k] / counts.all).toFixed(3) : 0);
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

    var kpiPend = document.getElementById('ix-kpi-pending');
    if (kpiPend) kpiPend.textContent = counts.all;
    var urgentTotal = (Number(serverCounts.urgent) || 0) + counts.escalations;
    var kpiUrg = document.getElementById('ix-kpi-urgent');
    if (kpiUrg) kpiUrg.textContent = urgentTotal;
    var kpiUrgCard = document.getElementById('ix-kpi-card-urgent');
    if (kpiUrgCard) kpiUrgCard.classList.toggle('is-alert', urgentTotal > 0);
    var kpiLeaves = document.getElementById('ix-kpi-leaves');
    if (kpiLeaves) kpiLeaves.textContent = (counts.faculty_leave || 0) + (counts.student_leave || 0) + (counts.student_od || 0);

    renderInboxItems();
    window.CtrlScreens.renderWaiting();

    // Auto-select exact requested item from notice link (?request=...), else current selection, else first item on desktop
    var filtered = getFilteredInboxItems();
    if (filtered.length > 0) {
      var fromUrl = _pendingInboxRequestFromUrl && filtered.find(function (it) {
        return String(it.id || it._id) === String(_pendingInboxRequestFromUrl) ||
          (it.context && String(it.context.requestId || '') === String(_pendingInboxRequestFromUrl));
      });
      var stillSelected = _selectedInboxId && filtered.find(function (it) { return String(it.id || it._id) === String(_selectedInboxId); });
      if (fromUrl) {
        _pendingInboxRequestFromUrl = null;
        selectInboxItem(fromUrl.id || fromUrl._id);
      } else if (stillSelected) {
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
    window.CtrlScreens.renderWaiting(err);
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

function onInboxKpiClick(kind) {
  if (kind === 'history') {
    switchInboxMode('history');
    return;
  }
  if (_inboxMode !== 'pending') switchInboxMode('pending');
  var searchEl = document.getElementById('inbox-pending-search');
  if (searchEl && searchEl.value) searchEl.value = '';
  if (kind === 'urgent') {
    var escChip = document.getElementById('chip-inbox-escalations');
    var escCount = _inboxItems.filter(function (it) { return it.isEscalated === true; }).length;
    if (escChip && escCount > 0) {
      filterInbox('escalations', escChip);
    } else {
      _inboxSort = 'priority';
      var lbl = document.getElementById('inbox-sort-label');
      if (lbl) lbl.textContent = 'Urgent First';
      var allBtn = document.querySelector('#inbox-filter-chips .filter-chip');
      filterInbox('all', allBtn);
    }
    return;
  }
  if (kind === 'leaves') {
    var hasFac = _inboxItems.some(function (it) { return it.type === 'faculty_leave'; });
    var hasStu = _inboxItems.some(function (it) { return it.type === 'student_leave'; });
    var targetType = hasFac ? 'faculty_leave' : (hasStu ? 'student_leave' : 'student_od');
    var chip = document.querySelector('#inbox-filter-chips [onclick*="\'' + targetType + '\'"]');
    filterInbox(targetType, chip);
    return;
  }
  var allChip = document.querySelector('#inbox-filter-chips .filter-chip');
  filterInbox('all', allChip);
}

function switchInboxMode(mode) {
  _inboxMode = mode === 'history' ? 'history' : 'pending';
  var btnPend = document.getElementById('btn-inbox-mode-pending');
  var btnHist = document.getElementById('btn-inbox-mode-history');
  var barPend = document.getElementById('inbox-pending-filter-bar');
  var barHist = document.getElementById('inbox-history-filter-bar');
  var ctrlPend = document.getElementById('ix-pending-controls');
  var ctrlHist = document.getElementById('ix-history-controls');

  if (btnPend) { btnPend.classList.toggle('act', _inboxMode === 'pending'); btnPend.setAttribute('aria-selected', String(_inboxMode === 'pending')); }
  if (btnHist) { btnHist.classList.toggle('act', _inboxMode === 'history'); btnHist.setAttribute('aria-selected', String(_inboxMode === 'history')); }
  if (barPend) barPend.style.display = _inboxMode === 'pending' ? '' : 'none';
  if (barHist) barHist.style.display = _inboxMode === 'history' ? '' : 'none';
  if (ctrlPend) ctrlPend.style.display = _inboxMode === 'pending' ? '' : 'none';
  if (ctrlHist) ctrlHist.style.display = _inboxMode === 'history' ? '' : 'none';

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
    if (window.CtrlSkeleton) window.CtrlSkeleton.list(listContainer, 6);
  }
  var token = getToken();
  var historyUrl = '/api/controller/inbox/history?limit=150&_t=' + Date.now();
  if (selectedDeptFilter) historyUrl += '&deptId=' + encodeURIComponent(selectedDeptFilter);
  fetch(historyUrl, {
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
    var kpiHist = document.getElementById('ix-kpi-history');
    if (kpiHist) kpiHist.textContent = _inboxHistoryItems.length;

    ['all', 'student_od', 'student_leave', 'faculty_leave', 'attendance_unlock', 'role_access', 'unavailable_slots', 'event'].forEach(function (k) {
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

  var countEl = document.getElementById('ix-history-stream-count');
  if (countEl) countEl.textContent = items.length + (items.length === 1 ? ' decision' : ' decisions');

  if (!items.length) {
    setInboxEmptyState(true);
    container.innerHTML = '<div class="ix-stream-empty">' +
      '<span class="ix-stream-empty-ico" aria-hidden="true"><re-icon icon="history" size="22"></re-icon></span>' +
      '<div class="ix-stream-empty-title">No Approval History Yet</div>' +
      '<div class="ix-stream-empty-sub">Completed inbox decisions matching your filters will appear here.</div>' +
    '</div>';
    clearInboxDetail();
    return;
  }
  setInboxEmptyState(false);

  container.innerHTML = items.map(function (item) {
    var id = String(item.id || item._id);
    var key = item.type + ':' + id;
    var isSelected = String(_selectedHistoryId) === key;
    var decCls = item.decision === 'approved' ? 'dec-approved' : (item.decision === 'returned' ? 'dec-returned' : 'dec-rejected');
    var toneCls = 'tone-' + escapeHtml(item.type || 'default');
    var dateStr = item.decidedAt ? new Date(item.decidedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

    return '<div class="ctrl-inbox-item-card ix-row' + (isSelected ? ' act is-selected' : '') + '" ' +
      'id="hist-card-' + escapeHtml(key.replace(/[^a-zA-Z0-9_-]/g, '_')) + '" ' +
      'role="button" tabindex="0" ' +
      (isSelected ? 'aria-current="true" ' : '') +
      'onclick="selectInboxHistoryItem(\'' + escapeHtml(key) + '\')">' +
      '<div class="ix-row-top">' +
        '<div class="ix-row-badges">' +
          '<span class="ix-type-pill ' + toneCls + '">' + escapeHtml(item.badge || item.type) + '</span>' +
          '<span class="ix-flag-pill ' + decCls + '">' + escapeHtml(item.statusLabel || item.decision) + '</span>' +
        '</div>' +
        (dateStr ? '<span class="ix-row-time">' + escapeHtml(dateStr) + '</span>' : '') +
      '</div>' +
      '<div class="ix-row-title">' + escapeHtml(item.title) + '</div>' +
      '<div class="ix-row-sub">' + escapeHtml(item.subtitle || '') + '</div>' +
      (item.type === 'student_od' && window.MusterODView && item.context ? ('<div class="ix-row-extra">' + MusterODView.renderMiniWorkflowPills(item.context) + '</div>') : '') +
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
    card.classList.remove('act', 'is-selected');
    card.removeAttribute('aria-current');
  });
  var activeCard = document.getElementById('hist-card-' + key.replace(/[^a-zA-Z0-9_-]/g, '_'));
  if (activeCard) {
    activeCard.classList.add('act', 'is-selected');
    activeCard.setAttribute('aria-current', 'true');
    if (typeof activeCard.scrollIntoView === 'function') activeCard.scrollIntoView({ block: 'nearest' });
  }

  var detailEmpty = document.getElementById('ctrl-inbox-detail-empty');
  var detailContent = document.getElementById('ctrl-inbox-detail-content');
  if (detailEmpty) detailEmpty.style.display = 'none';
  if (!detailContent) return;
  detailContent.style.display = 'flex';

  var decCls = item.decision === 'approved' ? 'dec-approved' : (item.decision === 'returned' ? 'dec-returned' : 'dec-rejected');
  var toneCls = 'tone-' + escapeHtml(item.type || 'default');
  var decidedStr = item.decidedAt ? new Date(item.decidedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—';
  var ctx = item.context || {};

  var bodyHtml = '';
  if (item.type === 'student_od' && window.MusterODView) {
    bodyHtml = '<div id="hist-od-bundle">' + MusterODView.renderCompleteBundle(ctx, ctx.studentSummary || null, { showStudentHeader: true }) + '</div>';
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
    bodyHtml = '<div class="ix-meta-grid">' +
      '<div class="ix-section-card"><div class="ix-field-lbl">Student</div><div class="ix-field-val">' + escapeHtml(item.requester) + '</div><div class="ix-field-sub">' + escapeHtml([ctx.rollNumber, ctx.className].filter(Boolean).join(' · ')) + '</div></div>' +
      '<div class="ix-section-card"><div class="ix-field-lbl">Leave Type &amp; Dates</div><div class="ix-field-val">' + escapeHtml(ctx.leaveType || 'Leave') + ' (' + escapeHtml(ctx.daysCount || 1) + 'd)</div><div class="ix-field-sub">' + escapeHtml(ctx.fromDate || '') + ' → ' + escapeHtml(ctx.toDate || '') + '</div></div>' +
    '</div>' +
    '<div class="ix-section-card"><div class="ix-field-lbl">Reason</div><div style="font-size:13px;color:var(--td);line-height:1.5;">' + escapeHtml(ctx.reason || '—') + '</div></div>';
  } else if (item.type === 'faculty_leave') {
    bodyHtml = '<div class="ix-meta-grid">' +
      '<div class="ix-section-card"><div class="ix-field-lbl">Faculty</div><div class="ix-field-val">' + escapeHtml(item.requester) + '</div><div class="ix-field-sub">' + escapeHtml(item.department || '') + '</div></div>' +
      '<div class="ix-section-card"><div class="ix-field-lbl">Duration</div><div class="ix-field-val">' + escapeHtml(ctx.leaveType || 'Leave') + ' (' + escapeHtml(ctx.daysCount || 1) + 'd)</div><div class="ix-field-sub">' + escapeHtml(ctx.fromDate || '') + ' → ' + escapeHtml(ctx.toDate || '') + '</div></div>' +
    '</div>' +
    '<div class="ix-section-card"><div class="ix-field-lbl">Reason</div><div style="font-size:13px;color:var(--td);line-height:1.5;">' + escapeHtml(ctx.reason || '—') + '</div></div>';
  } else {
    bodyHtml = '<div class="ix-section-card"><div class="ix-field-lbl">Details</div><div style="font-size:13px;color:var(--td);line-height:1.5;">' + escapeHtml(ctx.modules || ctx.reason || item.subtitle || '—') + '</div></div>';
  }

  detailContent.innerHTML =
    '<div class="ix-detail-head">' +
      '<div class="ix-detail-meta-row">' +
        '<div class="ix-detail-badges">' +
          '<span class="ix-type-pill ' + toneCls + '">' + escapeHtml(item.badge || item.type) + '</span>' +
          '<span class="ix-flag-pill ' + decCls + '">' + escapeHtml(item.statusLabel || item.decision) + '</span>' +
        '</div>' +
        '<span class="ix-detail-time">' + escapeHtml(decidedStr) + '</span>' +
      '</div>' +
      '<h2 class="ix-detail-title">' + escapeHtml(item.title) + '</h2>' +
      '<p class="ix-detail-sub">' + escapeHtml(item.subtitle || '') + '</p>' +
      '<div class="ix-decision-banner ' + decCls + '">' +
        '<div style="font-weight:700;display:flex;align-items:center;gap:6px;">' +
          '<re-icon icon="' + (item.decision === 'approved' ? 'check-circle' : 'x-circle') + '" size="15"></re-icon> ' +
          escapeHtml(item.statusLabel || item.decision) + ' by ' + escapeHtml(item.decidedBy || 'HoD') +
        '</div>' +
        (item.remarks ? '<div style="width:100%;font-size:12px;font-style:italic;">Remarks: “' + escapeHtml(item.remarks) + '”</div>' : '') +
      '</div>' +
    '</div>' +
    '<div class="ix-detail-body">' + bodyHtml + '</div>' +
    '<div class="ix-detail-foot">' +
      '<div class="ix-detail-foot-meta">' +
        '<span>Archived decision record (read-only)</span>' +
        '<span class="ix-detail-id">#' + escapeHtml(String(item.id || item._id)) + '</span>' +
      '</div>' +
    '</div>';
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
  var list = _inboxItems;
  if (_inboxFilter === 'escalations') {
    list = list.filter(function (i) { return i.isEscalated === true; });
  } else if (_inboxFilter !== 'all') {
    list = list.filter(function (i) { return i.type === _inboxFilter; });
  }
  var qEl = document.getElementById('inbox-pending-search');
  var q = qEl && qEl.value ? qEl.value.trim().toLowerCase() : '';
  if (q) {
    list = list.filter(function (it) {
      var c = it.context || {};
      var hay = [it.title, it.subtitle, it.requester, it.department, it.badge, it.id, c.className, c.reason, c.rollNumber, c.registerNumber, c.eventTitle, c.eventName].filter(Boolean).join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });
  }
  return list;
}

function renderInboxItems() {
  var container = document.getElementById('inbox-items-container');
  if (!container || _inboxMode !== 'pending') return;
  container.setAttribute('aria-busy', 'false');

  var items = getFilteredInboxItems();
  var countEl = document.getElementById('ix-pending-stream-count');
  if (countEl) {
    var waiting = _inboxFilter === 'all' ? _inboxCounts.all : _inboxCounts[_inboxFilter];
    var searching = Boolean((document.getElementById('inbox-pending-search') || {}).value);
    countEl.textContent = (!searching && waiting > items.length)
      ? 'Oldest ' + items.length + ' of ' + waiting
      : items.length + (items.length === 1 ? ' item' : ' items');
  }

  if (items.length === 0) {
    setInboxEmptyState(true);
    container.innerHTML = '<div class="ix-stream-empty">' +
      '<span class="ix-stream-empty-ico" aria-hidden="true"><re-icon icon="inbox" size="22"></re-icon></span>' +
      '<div class="ix-stream-empty-title">No Pending Items</div>' +
      '<div class="ix-stream-empty-sub">No approval items match the current queue or search filter.</div>' +
    '</div>';
    clearInboxDetail();
    return;
  }
  setInboxEmptyState(false);

  container.innerHTML = items.map(function (item) {
    var id = String(item.id || item._id);
    var isSelected = String(_selectedInboxId) === id;
    var isUrgent = item.isUrgent || item.isEscalated;
    var toneCls = 'tone-' + escapeHtml(item.type || 'default');

    var typeIcon = item.type === 'faculty_leave' ? 'user-x'
      : item.type === 'student_leave' ? 'file-text'
      : item.type === 'student_od' ? 'award'
      : item.type === 'attendance_unlock' ? 'lock-open'
      : item.type === 'evidence_overdue' ? 'alert-triangle'
      : item.type === 'role_access' ? 'shield'
      : item.type === 'unavailable_slots' ? 'calendar-x'
      : item.type === 'timetable_verification' ? 'calendar-days'
      : item.type === 'retro_claim' ? 'history'
      : item.type === 'subject_set' ? 'book-open'
      : 'inbox';

    var dateStr = item.createdAt ? new Date(item.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

    return '<div class="ctrl-inbox-item-card ix-row' + (isSelected ? ' act is-selected' : '') + (isUrgent ? ' is-urgent' : '') + '" ' +
      'id="inbox-card-' + escapeHtml(id) + '" ' +
      'role="button" tabindex="0" ' +
      (isSelected ? 'aria-current="true" ' : '') +
      'onclick="selectInboxItem(\'' + escapeHtml(id) + '\')">' +
      '<div class="ix-row-top">' +
        '<div class="ix-row-badges">' +
          '<span class="ix-type-pill ' + toneCls + '">' +
            '<re-icon icon="' + typeIcon + '" size="11"></re-icon> ' + escapeHtml(item.badge || item.type) +
          '</span>' +
          (item.isEscalated ? '<span class="ix-flag-pill is-escalated"><re-icon icon="alert-circle" size="10"></re-icon> &gt;48h</span>' : '') +
          (item.isUrgent && !item.isEscalated ? '<span class="ix-flag-pill is-urgent"><re-icon icon="clock" size="10"></re-icon> Urgent</span>' : '') +
        '</div>' +
        (dateStr ? ('<span class="ix-row-time">' + escapeHtml(dateStr) + '</span>') : '') +
      '</div>' +
      '<div class="ix-row-title">' + escapeHtml(item.title) + '</div>' +
      '<div class="ix-row-sub">' + escapeHtml(item.subtitle || '') + '</div>' +
      (item.type === 'student_od' && window.MusterODView && item.context ? ('<div class="ix-row-extra">' + MusterODView.renderMiniWorkflowPills(item.context) + '</div>') : '') +
    '</div>';
  }).join('');
}

function setInboxEmptyState(isEmpty) {
  var shell = document.getElementById('ctrl-inbox-shell');
  if (shell) shell.classList.toggle('is-empty', Boolean(isEmpty));
}

function clearInboxDetail() {
  _selectedInboxId = null;
  var detailEmpty = document.getElementById('ctrl-inbox-detail-empty');
  var detailContent = document.getElementById('ctrl-inbox-detail-content');
  if (detailEmpty) detailEmpty.style.display = 'flex';
  if (detailContent) {
    detailContent.style.display = 'none';
    detailContent.innerHTML = '';
  }
}

// On a phone the open request stands under the list: a tap on a card brings it into view.
document.addEventListener('click', function (e) {
  if (!window.MusterPhone || !window.MusterPhone.isOn() || !e.target.closest('.ctrl-inbox-item-card') || e.target.closest('input, button, a')) return;
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.getElementById('ctrl-inbox-detail-pane').scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
});

function selectInboxItem(id) {
  setInboxEmptyState(false);
  _selectedInboxId = String(id);

  // Update visual selection in master list
  document.querySelectorAll('.ctrl-inbox-item-card').forEach(function (card) {
    card.classList.remove('act', 'is-selected');
    card.removeAttribute('aria-current');
  });
  var activeCard = document.getElementById('inbox-card-' + id);
  if (activeCard) {
    activeCard.classList.add('act', 'is-selected');
    activeCard.setAttribute('aria-current', 'true');
    if (typeof activeCard.scrollIntoView === 'function') activeCard.scrollIntoView({ block: 'nearest' });
  }

  var item = _inboxItems.find(function (it) { return String(it.id || it._id) === String(id); });
  if (!item) return;

  var detailEmpty = document.getElementById('ctrl-inbox-detail-empty');
  var detailContent = document.getElementById('ctrl-inbox-detail-content');
  if (detailEmpty) detailEmpty.style.display = 'none';
  if (!detailContent) return;
  detailContent.style.display = 'flex';

  var toneCls = 'tone-' + escapeHtml(item.type || 'default');

  var dateFull = item.createdAt ? new Date(item.createdAt).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' }) : '—';
  var ctx = item.context || {};

  // Build Context Cards
  var metaCardsHtml = '';

  if (item.type === 'faculty_leave') {
    var subs = ctx.substitutions || [];
    var uncoveredList = subs.filter(function (s) {
      var st = String(s.status || 'none').toLowerCase();
      return st === 'none' || st === 'rejected' || st === 'declined' || st === 'expired' || s.isUnresolved;
    });
    // Asked, but no answer yet: nobody has said yes to these periods either
    var unanswered = subs.filter(function (s) {
      return uncoveredList.indexOf(s) < 0 && ['accepted', 'confirmed', 'released'].indexOf(String(s.status || 'none').toLowerCase()) < 0;
    });
    var declined = uncoveredList.filter(function (s) { return ['rejected', 'declined'].indexOf(String(s.status).toLowerCase()) >= 0; }).length;
    var noCover = [
      declined && declined + ' declined',
      unanswered.length && unanswered.length + ' not answered',
      uncoveredList.length - declined && (uncoveredList.length - declined) + ' without a substitute'
    ].filter(Boolean).join(', ');
    uncoveredList = subs.filter(function (s) { return uncoveredList.indexOf(s) >= 0 || unanswered.indexOf(s) >= 0; });
    var uncoveredBanner = uncoveredList.length > 0
      ? '<div style="padding:10px 12px;margin-bottom:12px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:12.5px;font-weight:700;">' +
          '<re-icon icon="alert-triangle" size="13"></re-icon> ' + uncoveredList.length + ' period' + (uncoveredList.length === 1 ? '' : 's') + ' without confirmed cover (' + noCover + '): ' +
          escapeHtml(uncoveredList.map(function (s) { return (s.date ? s.date + ' ' : '') + 'P' + (s.periodNumber || s.period || '?'); }).slice(0, 6).join(', ')) +
        '</div>'
      : '';
    var subsHtml = subs.length ? subs.map(function (s) {
      var st = String(s.status || 'none').toLowerCase();
      var badgeText = st === 'confirmed' ? 'Confirmed'
        : (st === 'accepted' ? 'Accepted'
          : (st === 'rejected' || st === 'declined' ? 'Declined'
            : (st === 'expired' ? 'Expired'
              : (st === 'none' ? 'No cover'
                : (st === 'released' ? 'Released' : 'Asked')))));
      var badgeStyle = st === 'confirmed' ? 'background:#dcfce7;color:#166534;'
        : (st === 'accepted' ? 'background:#dbeafe;color:#1d4ed8;'
          : (st === 'rejected' || st === 'declined' || st === 'none' || st === 'expired' ? 'background:#fef2f2;color:#dc2626;'
            : 'background:#fef3c7;color:#92400e;'));
      var subLabel = s.substituteTeacherName ? ('Sub: <b>' + escapeHtml(s.substituteTeacherName) + '</b>') : '<b style="color:#dc2626;">No cover assigned</b>';
      var reasonNote = s.rejectionReason ? ('<div style="font-size:11px;color:#b91c1c;margin-top:2px;">Reason: ' + escapeHtml(s.rejectionReason) + '</div>') : '';
      return '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;background:var(--bg2,#f8fafc);border-radius:6px;border:1px solid var(--br);font-size:12px;margin-bottom:6px;">' +
        '<div><strong>' + (s.date ? escapeHtml(s.date) + ' · ' : '') + 'Period ' + escapeHtml(String(s.periodNumber || s.period || '—')) + '</strong> · ' + escapeHtml(s.className || 'Class') + ' (' + escapeHtml(s.subjectName || s.subjectCode || 'Subject') + ')' + reasonNote + '</div>' +
        '<div style="display:flex;align-items:center;gap:6px;">' +
          '<span>' + subLabel + '</span>' +
          '<span class="badge" style="' + badgeStyle + 'font-weight:700;">' + badgeText + '</span>' +
        '</div>' +
      '</div>';
    }).join('') : '<div style="font-size:12.5px;color:var(--tmu);">No classroom periods affected by this leave.</div>';

    metaCardsHtml = uncoveredBanner +
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Faculty Applicant</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(item.requester || 'Faculty') + '</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(item.department || '') + '</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Duration &amp; Days</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + (typeof ctx.daysCount === 'number' ? ctx.daysCount : (ctx.daysCount || 1)) + ' Day(s) (' + escapeHtml(ctx.leaveType || 'Leave') + ')</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(ctx.fromDate || '') + ' → ' + escapeHtml(ctx.toDate || '') + '</div></div>' +
    '</div>' +
    '<div class="card" style="padding:14px;margin-bottom:14px;">' +
      '<div style="font-size:11.5px;color:var(--tmu);margin-bottom:4px;">Stated Reason</div>' +
      '<div style="font-size:13.5px;color:var(--td);line-height:1.45;">' + escapeHtml(ctx.reason || 'No detailed reason provided.') + '</div>' +
    '</div>' +
    '<div class="card" style="padding:14px;margin-bottom:14px;">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
        '<label style="font-size:12px;font-weight:700;color:var(--td);">Teaching Coverage &amp; Substitutions:</label>' +
        (ctx.unresolvedCount > 0 ? ('<button class="btn btn-sm btn-sec" onclick="openDirectAssignSubModal(\'' + escapeJsAttr(id) + '\', \'' + escapeJsAttr(ctx.slotId || '') + '\', { period: ' + (Number(ctx.period) || 1) + ', date: \'' + escapeJsAttr(ctx.fromDate || '') + '\', label: \'' + escapeJsAttr(item.title || '') + '\' })" style="font-size:11px;padding:3px 8px;"><re-icon icon="refresh" size="11"></re-icon> Direct Assign</button>') : '') +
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
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Coordinator &amp; Effective Date</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(coordLabel) + '</div><div style="font-size:12px;color:var(--tmu);">' + (effLabel ? ('Effective: ' + escapeHtml(effLabel) + ' · ') : '') + 'Submitted: ' + dateFull + '</div></div>' +
    '</div>' +
    '<div class="card" style="padding:14px;margin-bottom:14px;">' +
      '<div style="font-size:11.5px;color:var(--tmu);margin-bottom:4px;">Coordinator Message</div>' +
      '<div style="font-size:13.5px;color:var(--td);line-height:1.45;">' + escapeHtml(coordMsg) + '</div>' +
      extraNotes +
    '</div>';
  } else if (item.type === 'retro_claim') {
    var periodText = (ctx.periodNumbers || []).length ? 'Periods ' + ctx.periodNumbers.join(', ') : 'Every period';
    metaCardsHtml = '<div class="ix-facts">' +
      '<div class="ix-fact"><span>Dates</span><strong>' + escapeHtml(ctx.startDate || "") + (ctx.endDate && ctx.endDate !== ctx.startDate ? " to " + escapeHtml(ctx.endDate) : "") + '</strong><span>' + escapeHtml(periodText) + '</span></div>' +
      '<div class="ix-fact"><span>Sent by</span><strong>' + escapeHtml(item.requester || "Advisor") + '</strong><span>' + escapeHtml([ctx.className, item.department].filter(Boolean).join(", ")) + '</span></div>' +
    '</div>' +
    (ctx.organizer || ctx.remarks ? '<div class="ix-fact ix-fact-wide"><span>Details</span><p>' + escapeHtml([ctx.organizer, ctx.remarks].filter(Boolean).join('. ')) + '</p></div>' : '') +
    '<div class="ix-fact ix-fact-wide"><span>Students (' + Number(ctx.studentCount || 0) + ')</span><p>' +
      (ctx.students || []).map(function (s) { return escapeHtml(s.name + (s.registerNo ? ' (' + s.registerNo + ')' : '')); }).join('<br>') + '</p></div>' +
    '<div id="retro-impact-' + escapeHtml(id) + '" class="ix-fact ix-fact-wide" aria-live="polite"><span>What approving changes</span><p>Checking…</p></div>';
    loadRetroImpact(id);
  } else if (item.type === 'subject_set') {
    metaCardsHtml = '<div class="ix-facts">' +
      '<div class="ix-fact"><span>Batch</span><strong>' + escapeHtml(ctx.batch || "") + '</strong><span>' + "Year " + escapeHtml(ctx.year || "") + ", semester " + escapeHtml(ctx.semester || "") + '</span></div>' +
      '<div class="ix-fact"><span>Subjects</span><strong>' + Number(ctx.subjectCount || 0) + '</strong><span>' + Number(ctx.classCount || 0) + " class" + (ctx.classCount === 1 ? "" : "es") + '</span></div>' +
      '<div class="ix-fact"><span>Sent by</span><strong>' + escapeHtml(item.requester || "Coordinator") + '</strong><span>' + escapeHtml(item.department || "") + '</span></div>' +
    '</div>' +
    '<div class="ix-fact ix-fact-wide"><span>What happens next</span><p>Once you approve, the set can be locked and used to generate the timetable. To change a subject first, open it on the <a href="/manage">Manage page</a>.</p></div>';
  } else if (item.type === 'role_access') {
    metaCardsHtml = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Designated Teacher</div><div style="font-size:14.5px;font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(item.requester || 'Faculty') + '</div><div style="font-size:12px;color:var(--tmu);">' + escapeHtml(item.department || '') + '</div></div>' +
      '<div class="card" style="padding:14px;"><div style="font-size:11.5px;color:var(--tmu);">Requested Privilege</div><div style="font-size:14.5px;font-weight:700;color:#7c3aed;margin-top:2px;">Sub-Admin Delegation</div><div style="font-size:12px;color:var(--tmu);">Requires Sudo Admin confirmation</div></div>' +
    '</div>' +
    '<div class="card" style="padding:14px;margin-bottom:14px;">' +
      '<div style="font-size:11.5px;color:var(--tmu);margin-bottom:4px;">Permissions / Context</div>' +
      '<div style="font-size:13.5px;color:var(--td);line-height:1.45;">' + escapeHtml(item.desc || item.subtitle || 'Sub-admin departmental module access requested.') + '</div>' +
    '</div>';
  } else if (item.type === 'event') {
    metaCardsHtml = '<div class="card ev-inbox-card">' +
      '<div class="ev-inbox-title">Event approval preview required</div>' +
      '<div class="ev-inbox-desc">Open the preview to inspect OD periods, cancelled classes, substitutes, and warnings before deciding.</div>' +
      '<div id="ctrl-event-preview-box" class="ev-inbox-preview"></div>' +
    '</div>';
  } else if (item.type === 'unavailable_slots') {
    metaCardsHtml = '<div class="card ix-slot-list">' +
      '<div class="ix-slot-head">Slots to decide</div>' +
      (ctx.slots || []).map(function (s) {
        return '<div class="ix-slot-row"><b>' + escapeHtml(s.day) + ' period ' + escapeHtml(String(s.period)) + '</b>' +
          '<span>' + escapeHtml(s.time || 'No clock time saved') + (s.setCode ? ' · ' + escapeHtml(s.setCode.replace('_', ' ')) : '') + '</span>' +
          '<span class="ix-slot-why">' + escapeHtml(s.reason || 'No reason given') + '</span></div>';
      }).join('') +
      '<p class="ix-slot-note">Approved slots are left free by AutoGen, and the timetable asks for a replacement teacher when a class is placed there.</p>' +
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
    actionsHtml = '<div class="ix-acts"><a class="btn btn-sec" href="/timetable/approvals">See clashes and history</a>' +
      '<button type="button" class="btn btn-danger" onclick="executeInboxAction(\'reject\', \'' + escapeJsAttr(id) + '\')">Reject</button>' +
      '<button type="button" class="btn btn-pri" onclick="executeInboxAction(\'approve\', \'' + escapeJsAttr(id) + '\')">Approve timetable</button></div>';
  } else if (item.type === 'retro_claim') {
    actionsHtml = item.readOnly
      ? '<div class="ctrl-readonly-notice">You submitted this claim, so the Principal has to decide it.</div>'
      : '<div class="ix-acts"><button type="button" class="btn btn-danger" onclick="executeInboxAction(\'reject\', \'' + escapeJsAttr(id) + '\')">Reject</button>' +
        '<button type="button" class="btn btn-pri" onclick="executeInboxAction(\'approve\', \'' + escapeJsAttr(id) + '\')">Approve and give credit</button></div>';
  } else if (item.type === 'subject_set') {
    actionsHtml = '<div class="ix-acts"><button type="button" class="btn btn-pri" onclick="executeInboxAction(\'approve\', \'' + escapeJsAttr(id) + '\')">Approve subject set</button></div>';
  } else if (item.type === 'role_access') {
    actionsHtml = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
      '<button type="button" class="btn btn-danger" onclick="executeInboxAction(\'reject\', \'' + id + '\')"><re-icon icon="x" size="13"></re-icon> Deny Access</button>' +
      '<button type="button" class="btn btn-pri" style="font-weight:700;padding:8px 20px;" onclick="executeInboxAction(\'approve\', \'' + id + '\')"><re-icon icon="check" size="14"></re-icon> Endorse &amp; Forward</button>' +
    '</div>';
  } else if (item.type === 'event') {
    actionsHtml = '<div style="display:flex;align-items:center;justify-content:flex-end;gap:12px;flex-wrap:wrap;">' +
      '<button type="button" class="btn btn-pri" onclick="openEventPreviewInInbox(\'' + escapeJsAttr(id) + '\', ' + (Number(ctx.revision) || 1) + ')"><re-icon icon="search" size="13"></re-icon> Open Preview</button>' +
    '</div>';
  } else if (item.type === 'unavailable_slots') {
    actionsHtml = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
      '<button type="button" class="btn btn-danger" onclick="executeInboxAction(\'reject\', \'' + id + '\')"><re-icon icon="x" size="13"></re-icon> Decline</button>' +
      '<button type="button" class="btn btn-pri" style="font-weight:700;padding:8px 20px;" onclick="executeInboxAction(\'approve\', \'' + id + '\')"><re-icon icon="check" size="14"></re-icon> Approve</button>' +
    '</div>';
  } else if (item.type === 'unresolved_substitution') {
    actionsHtml = '<div style="display:flex;justify-content:flex-end;">' +
      '<button type="button" class="btn btn-pri" onclick="openDirectAssignSubModal(\'' + escapeJsAttr(id) + '\', \'' + escapeJsAttr(ctx.slotId || '') + '\', { period: ' + (Number(ctx.period) || 1) + ', date: \'' + escapeJsAttr(ctx.fromDate || '') + '\', label: \'' + escapeJsAttr(item.title || '') + '\' })"><re-icon icon="refresh" size="13"></re-icon> Assign Substitute Faculty</button>' +
    '</div>';
  } else if (item.type === 'evidence_overdue') {
    actionsHtml = '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
      '<button type="button" class="btn btn-sec" onclick="openODDetailModal(\'' + id + '\')">View Details</button>' +
      '<button type="button" class="btn btn-danger" onclick="openRejectODModal(\'' + id + '\')"><re-icon icon="alert-triangle" size="13"></re-icon> Revoke Attendance Credit</button>' +
    '</div>';
  }

  detailContent.innerHTML =
    '<div class="ix-detail-head">' +
      '<div class="ix-detail-meta-row">' +
        '<div class="ix-detail-badges">' +
          '<span class="ix-type-pill ' + toneCls + '">' + escapeHtml(item.badge || item.type) + '</span>' +
          (item.isEscalated ? '<span class="ix-flag-pill is-escalated"><re-icon icon="alert-circle" size="11"></re-icon> Escalated to Principal (&gt;48h)</span>' : '') +
          (item.isUrgent && !item.isEscalated ? '<span class="ix-flag-pill is-urgent"><re-icon icon="clock" size="11"></re-icon> Urgent</span>' : '') +
        '</div>' +
        '<span class="ix-detail-time">Submitted: ' + escapeHtml(dateFull) + '</span>' +
      '</div>' +
      '<h2 class="ix-detail-title">' + escapeHtml(item.title) + '</h2>' +
      '<p class="ix-detail-sub">' + escapeHtml(item.subtitle || '') + '</p>' +
    '</div>' +
    '<div class="ix-detail-body">' + metaCardsHtml + '</div>' +
    '<div class="ix-detail-foot">' +
      actionsHtml +
      '<div class="ix-detail-foot-meta">' +
        '<span>Shortcuts: <kbd>J</kbd> next &middot; <kbd>K</kbd> prev &middot; <kbd>Enter</kbd> approve &middot; <kbd>Esc</kbd> deselect</span>' +
        '<span class="ix-detail-id">Queue Item #' + escapeHtml(id) + '</span>' +
      '</div>' +
    '</div>';
}

async function executeInboxAction(actionType, id) {
  var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
    ? event.target.closest('button')
    : null;
  var item = _inboxItems.find(function (it) { return String(it.id || it._id) === String(id); });
  if (!item || item.readOnly) return;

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
        var reason = await showPrompt('Enter reason for rejecting student leave:', '', 'Reject Leave', { required: true, requiredMessage: 'Please enter a reason before rejecting.' });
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
    } else if (item.type === 'unavailable_slots') {
      await decideUnavailableSlots(actionType, item, btn);
    } else if (item.type === 'event') {
      await openEventPreviewInInbox(item.id, (item.context && item.context.revision) || 1);
    } else if (item.type === 'timetable_verification') {
      await decideTimetable(actionType, id, btn);
    } else if (item.type === 'retro_claim') {
      await decideRetroClaim(actionType, item, btn);
    } else if (item.type === 'subject_set' && actionType === 'approve') {
      if (!await showConfirm('Approve this subject set? It can then be locked for timetable generation.', 'Approve subject set')) return;
      controllerAction('/api/semester-sets/' + encodeURIComponent(id) + '/approve', { comment: 'Approved from the Inbox' },
        { busy: 'Approving…', done: 'Approved' }, 'Couldn’t approve the subject set. Try again.', btn);
    }
  } catch (err) {
    console.error('[executeInboxAction err]:', err);
    if (typeof dbToast === 'function') dbToast('Unable to update the request right now', 'error', err);
  }
}

async function decideUnavailableSlots(actionType, item, btn) {
  var approve = actionType === 'approve';
  if (!approve && actionType !== 'reject') return;
  var note = '';
  if (!approve) {
    note = await showPrompt('Tell the teacher why these slots can’t be kept free.', '', 'Decline unavailable slots', { required: true, requiredMessage: 'Please enter a reason before declining.' });
    if (note === null || note === undefined) return;
    if (!String(note).trim()) { dbToast('Write a short reason first.', 'warn'); return; }
  }
  var body = { decision: approve ? 'approve' : 'decline', slotIds: ((item.context || {}).slots || []).map(function (s) { return s.id; }) };
  if (note) body.note = String(note).trim().slice(0, 300);
  controllerAction('/api/controller/unavailable-slots/' + encodeURIComponent(item.id) + '/decide', body,
    { busy: approve ? 'Approving…' : 'Declining…', done: approve ? 'Approved' : 'Declined' },
    'Couldn’t save your decision. Try again.', btn);
}

function openEventPreviewInInbox(trackId, revision) {
  var box = document.getElementById('ctrl-event-preview-box');
  if (box) {
    box.innerHTML = (window.MusterEventsCore && window.MusterEventsCore.skel)
      ? window.MusterEventsCore.skel.preview()
      : '<div class="ev-inbox-preview" aria-busy="true"><div class="ev-kpi-row">'
        + '<div class="ev-kpi"><span class="ev-sk ev-sk-kpi-val"></span><span class="ev-sk ev-sk-kpi-lbl"></span></div>'
        + '<div class="ev-kpi"><span class="ev-sk ev-sk-kpi-val"></span><span class="ev-sk ev-sk-kpi-lbl"></span></div>'
        + '<div class="ev-kpi"><span class="ev-sk ev-sk-kpi-val"></span><span class="ev-sk ev-sk-kpi-lbl"></span></div>'
        + '<div class="ev-kpi"><span class="ev-sk ev-sk-kpi-val"></span><span class="ev-sk ev-sk-kpi-lbl"></span></div>'
        + '</div></div>';
  }
  return fetch('/api/events/' + encodeURIComponent(trackId) + '/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token') || '') }
  }).then(function (r) { return r.json(); }).then(function (res) {
    if (!res || !res.ok) throw new Error((res && res.error) || 'Failed to load preview');
    var p = res.data || {};
    var w = p.warnings || {};
    if (box) {
      box.innerHTML = '<div class="ev-kpi-row">' +
        '<div class="ev-kpi"><div class="ev-kpi-val">' + (p.students || []).length + '</div><div class="ev-kpi-lbl">Students OD</div></div>' +
        '<div class="ev-kpi"><div class="ev-kpi-val">' + (p.cancelledSlots || []).length + '</div><div class="ev-kpi-lbl">Cancelled slots</div></div>' +
        '<div class="ev-kpi"><div class="ev-kpi-val">' + (p.substituteSlots || []).length + '</div><div class="ev-kpi-lbl">Substitute slots</div></div>' +
        '<div class="ev-kpi"><div class="ev-kpi-val">' + (w.belowMinStudents || []).length + '</div><div class="ev-kpi-lbl">Below min att.</div></div>' +
      '</div>' +
      '<div class="ev-tabs">' +
        '<button type="button" class="btn btn-danger" onclick="decideEventFromInbox(\'' + escapeJsAttr(trackId) + '\', \'reject\', ' + (Number(revision) || 1) + ')">Reject</button>' +
        '<button type="button" class="btn btn-out" onclick="decideEventFromInbox(\'' + escapeJsAttr(trackId) + '\', \'return\', ' + (Number(revision) || 1) + ')">Return</button>' +
        '<button type="button" class="btn btn-pri" onclick="decideEventFromInbox(\'' + escapeJsAttr(trackId) + '\', \'approve\', ' + (Number(revision) || 1) + ')">Approve Event</button>' +
      '</div>';
    }
  }).catch(function (err) {
    if (typeof dbToast === 'function') dbToast(err.message || 'Unable to load preview', 'error');
  });
}

function decideEventFromInbox(trackId, decision, revision) {
  return controllerAction('/api/events/' + encodeURIComponent(trackId) + '/decide',
    { decision: decision, revision: Number(revision) || undefined },
    { busy: 'Saving…', done: 'Saved' },
    'Couldn’t save your event decision. Try again.');
}

function showActionUndoToast() {
  // Success is reflected in the UI
}

// Keyboard shortcuts for Inbox navigation (j/k/guarded Enter/Esc)
var _inboxEnterArmedId = null;
var _inboxEnterArmedTimer = null;
function disarmInboxEnter() {
  _inboxEnterArmedId = null;
  if (_inboxEnterArmedTimer) { clearTimeout(_inboxEnterArmedTimer); _inboxEnterArmedTimer = null; }
}
document.addEventListener('keydown', function (e) {
  var inboxPage = document.getElementById('pg-inbox');
  if (!inboxPage || !inboxPage.classList.contains('act')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  // Never intercept Inbox keys when a modal or live drawer is open
  if (document.querySelector('.modal-backdrop.open, .modal-bg.open')) return;

  var tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button' || tag === 'a' || (e.target && e.target.isContentEditable)) return;
  if (e.target && typeof e.target.closest === 'function' && e.target.closest('button, a[href], [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="option"], [role="checkbox"], [role="radio"]')) return;

  var items = getFilteredInboxItems();
  if (!items || items.length === 0) return;

  if (e.key === 'j' || e.key === 'ArrowDown') {
    e.preventDefault();
    disarmInboxEnter();
    var currIdx = items.findIndex(function (it) { return String(it.id || it._id) === String(_selectedInboxId); });
    var nextIdx = currIdx < items.length - 1 ? currIdx + 1 : 0;
    selectInboxItem(items[nextIdx].id || items[nextIdx]._id);
  } else if (e.key === 'k' || e.key === 'ArrowUp') {
    e.preventDefault();
    disarmInboxEnter();
    var currIdx = items.findIndex(function (it) { return String(it.id || it._id) === String(_selectedInboxId); });
    var prevIdx = currIdx > 0 ? currIdx - 1 : items.length - 1;
    selectInboxItem(items[prevIdx].id || items[prevIdx]._id);
  } else if (e.key === 'Enter') {
    if (_selectedInboxId && _inboxMode === 'pending') {
      e.preventDefault();
      if (String(_inboxEnterArmedId) === String(_selectedInboxId)) {
        disarmInboxEnter();
        executeInboxAction('approve', _selectedInboxId);
      } else {
        _inboxEnterArmedId = String(_selectedInboxId);
        if (_inboxEnterArmedTimer) clearTimeout(_inboxEnterArmedTimer);
        _inboxEnterArmedTimer = setTimeout(disarmInboxEnter, 3500);
        if (typeof dbToast === 'function') dbToast('Press Enter again within 3s to confirm approval, or Esc to cancel.', 'info');
      }
    }
  } else if (e.key === 'Escape') {
    if (_inboxEnterArmedId) {
      e.preventDefault();
      disarmInboxEnter();
      if (typeof dbToast === 'function') dbToast('Approval cancelled.', 'info');
    } else if (_selectedInboxId) {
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
  var reason = await showPrompt('Enter reason for rejecting unlock request:', '', 'Reject Unlock', { required: true, requiredMessage: 'Please enter a reason before rejecting.' });
  if (!reason || !reason.trim()) return;
  controllerAction('/api/controller/unlock-requests/' + encodeURIComponent(id) + '/reject', { reason: reason.trim() },
    { busy: 'Rejecting…', done: 'Rejected' },
    'The unlock request wasn’t rejected. Give it another try.', btn);
}

// Timetable commits and retroactive claims use the routes their own screens use; those check who may decide.
async function decideTimetable(actionType, trackId, btn) {
  var url = '/api/timetable/commits/' + encodeURIComponent(trackId) + '/' + (actionType === 'approve' ? 'approve' : 'reject');
  if (actionType === 'approve') {
    if (!await showConfirm('Approve timetable ' + trackId + '? The coordinator can then publish it.', 'Approve timetable')) return;
    return controllerAction(url, {}, { busy: 'Approving…', done: 'Approved' }, 'Couldn’t approve the timetable. Open Timetable Approvals on the Timetable page to see why.', btn);
  }
  var reason = await showPrompt('Tell the coordinator what to change:', '', 'Reject timetable', { required: true, requiredMessage: 'Please enter a reason before rejecting.' });
  if (!reason || !reason.trim()) return;
  return controllerAction(url, { reason: reason.trim() }, { busy: 'Rejecting…', done: 'Rejected' }, 'Couldn’t reject the timetable. Try again.', btn);
}

async function decideRetroClaim(actionType, item, btn) {
  var url = '/api/od/retro-claims/' + encodeURIComponent(item.id) + '/' + (actionType === 'approve' ? 'approve' : 'reject');
  if (actionType === 'approve') {
    if (!await showConfirm('Approve this claim? Absences on these dates change to credit for ' + Number(item.context.studentCount || 0) + ' student(s).', 'Approve credit')) return;
    return controllerAction(url, {}, { busy: 'Approving…', done: 'Approved' }, 'Couldn’t approve the claim. Try again.', btn);
  }
  var reason = await showPrompt('Reason for rejecting this claim:', '', 'Reject claim', { required: true, requiredMessage: 'Please enter a reason before rejecting.' });
  if (!reason || !reason.trim()) return;
  return controllerAction(url, { remarks: reason.trim() }, { busy: 'Rejecting…', done: 'Rejected' }, 'Couldn’t reject the claim. Try again.', btn);
}

function loadRetroImpact(claimId) {
  window.CtrlHttp.request('/api/od/retro-claims/' + encodeURIComponent(claimId) + '/preview').then(function (res) {
    var box = document.getElementById('retro-impact-' + claimId);
    var p = res.preview || {};
    if (box) box.lastElementChild.textContent = p.periodsToConvert
      ? p.periodsToConvert + ' absent period(s) become credit, for ' + p.studentsAffected + ' student(s).'
      : 'Nothing right now: none of these students was marked absent on these dates.';
  }).catch(function () {
    var box = document.getElementById('retro-impact-' + claimId);
    if (box) box.lastElementChild.textContent = 'Couldn’t check the effect. You can still decide.';
  });
}

async function hodApproveInboxSubAdmin(requestId, btnArg) {
  var btn = btnArg || ((typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest) ? event.target.closest('button') : null);
  var ok = await showConfirm('Endorse sub-admin access request ' + requestId + ' and forward for Sudo Administrator confirmation?', 'HOD Endorsement', null, null, { confirmText: 'Endorse' });
  if (!ok) return;
  controllerAction('/api/access-requests/' + encodeURIComponent(requestId) + '/hod-approve', null,
    { busy: 'Forwarding…', done: 'Forwarded' },
    'Couldn’t forward the request. Please try again.', btn);
}

async function hodDenyInboxSubAdmin(requestId, btnArg) {
  var btn = btnArg || ((typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest) ? event.target.closest('button') : null);
  var reason = await showPrompt('Enter reason for denying access request ' + requestId + ':', '', 'HOD Denial', { confirmText: 'Deny Request', required: true, requiredMessage: 'Please enter a reason before denying.' });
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
        '<button class="btn btn-sm btn-pri" onclick="openDirectAssignSubModal(\'' + item.leaveId + '\', \'' + (s._id || s.slotId || '') + '\', { period: ' + (Number(s.periodNumber || s.period) || 1) + ', date: \'' + escapeJsAttr(s.date || '') + '\', label: \'' + escapeJsAttr('Period ' + (s.periodNumber || s.period || '') + ', ' + (s.className || 'Class') + ', ' + formatDDMMYYYY(s.date)) + '\' })">' +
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
  if (body && window.CtrlSkeleton) window.CtrlSkeleton.modal(body, 4);

  var modal = document.getElementById('m-fl-review');
  if (modal) {
    openModal(modal);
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
    var reason = await showPrompt('Enter reason for rejecting leave request:', '', 'Reject Leave', { required: true, requiredMessage: 'Please enter a reason before rejecting.' });
    if (!reason || !reason.trim()) return;
    endpoint = '/api/leave/faculty/' + id + '/hod-reject';
    bodyData = { reason: reason.trim() };
  } else if (action === 'return') {
    var note = await showPrompt('Enter correction remarks to return to faculty:', '', 'Return Leave', { required: true, requiredMessage: 'Please write what to correct.' });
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
  openModal(modal);
  if (summary) summary.innerHTML = '';
  if (sub) sub.textContent = 'Scanning production timetable periods and ranking free faculty…';
  window.CtrlSkeleton.modal(body, 4);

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
    closeModal('m-auto-sub-drawer');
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
      if (typeof dbToast === 'function') dbToast('Could not send the substitution requests. Please try again.', 'error', err);
    });
}


function openDirectAssignSubModal(leaveId, slotId, details) {
  _pendingDirectAssign = { leaveId: leaveId, slotId: slotId };
  var info = document.getElementById('fl-assign-sub-info');
  if (info) info.textContent = details || 'Select substitute faculty for teaching coverage';

  var list = document.getElementById('fl-sub-candidates-list');
  if (list && window.CtrlSkeleton) window.CtrlSkeleton.list(list, 4);

  var modal = document.getElementById('m-fl-assign-sub');
  if (modal) {
    openModal(modal);
  }

  var token = getToken();
  var subPeriod = (details && typeof details === 'object' && details.period) ? Number(details.period) : 1;
  var subDate = (details && typeof details === 'object' && details.date) ? String(details.date) : todayIST();
  if (info && details && typeof details === 'object') {
    info.textContent = details.label || ('Period ' + subPeriod + ' · ' + subDate);
  }
  fetch('/api/substitution/free-teachers?period=' + encodeURIComponent(subPeriod) + '&date=' + encodeURIComponent(subDate), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    var candidates = data.candidates || [];
    if (list) {
      list.innerHTML = candidates.length
        ? window.MusterSubPicker.rows(candidates.map(subPickerRow))
        : window.MusterSubPicker.note('No teacher is free in this period.');
    }
  })
  .catch(function (err) {
        if (list) list.innerHTML = window.MusterSubPicker.note('The free teachers could not be loaded: ' + err.message, 'bad');
  });
}

function confirmDirectAssignSub(trackId) {
  if (!_pendingDirectAssign || !trackId) return;
  var reason = document.getElementById('fl-assign-reason')?.value || '';
  var token = getToken();
    var btn = document.querySelector('#fl-sub-candidates-list [data-sub="' + CSS.escape(trackId) + '"]');

  withBtn(btn, {
        busy: 'Assigning…',
    done: 'Assigned',
    doneMs: 700,
    onDone: function () { closeModal('m-fl-assign-sub'); }
  }, function () {
    return fetch('/api/substitution/direct-assign', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        leaveId: _pendingDirectAssign.leaveId,
        slotId: _pendingDirectAssign.slotId,
        substituteTrackId: trackId,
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
    openModal(modal);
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
    var al = p.allowances || {};
    var cl = document.getElementById('pol-cl');
    if (cl) cl.value = al.casualLeave != null ? al.casualLeave : 12;
    var ml = document.getElementById('pol-ml');
    if (ml) ml.value = al.medicalLeave != null ? al.medicalLeave : 10;
    var el = document.getElementById('pol-el');
    if (el) el.value = al.earnedLeave != null ? al.earnedLeave : 15;
    var thresh = document.getElementById('pol-threshold');
    if (thresh) thresh.value = p.medicalDocThresholdDays != null ? p.medicalDocThresholdDays : 3;
    var cf = document.getElementById('pol-carry-forward');
    if (cf) cf.checked = !!p.carryForwardEarned;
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
        allowances: { casualLeave: cl, medicalLeave: ml, earnedLeave: el },
        medicalDocThresholdDays: thresh,
        carryForwardEarned: cf,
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
  var picker = document.getElementById('global-dept-select');
  var dept = isCtrlPrincipal()
    ? (selectedDeptFilter && picker.selectedOptions[0] ? picker.selectedOptions[0].getAttribute('data-code') : '')
    : (controllerContext?.deptCode || '');
  document.getElementById('dept-policy-pick').style.display = dept ? 'none' : '';
  document.getElementById('dept-policy-body').style.display = dept ? '' : 'none';
  if (!dept) return;
  document.getElementById('dept-policy-scope-title').textContent = 'Leave policy for ' + dept;
  var editable = canCtrl('setDeptLeavePolicy');
  document.querySelectorAll('[data-policy-edit]').forEach(function (el) { el.style.display = editable ? '' : 'none'; });
  document.querySelectorAll('#dept-policy-body .cx-form-grid :is(input, textarea)').forEach(function (el) { el.disabled = !editable; });

  var policyBody = document.getElementById('dept-policy-body');
  policyBody.classList.add('is-loading');
  window.CtrlSkeleton.tableRows('dept-policy-history-tbody', 6, 3);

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
      document.getElementById('dept-policy-history-tbody').innerHTML = '<tr><td colspan="6" class="text-center">Couldn’t load the past changes.</td></tr>';
    })
    .finally(function () { policyBody.classList.remove('is-loading'); });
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

  fetch(url, { headers: { 'Authorization': 'Bearer ' + token } })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var summary = data.kpis || {};
      _cachedParticipationRecords = data.records || [];

      var animateVal = function (id, raw) {
        var el = document.getElementById(id);
        if (!el) return;
        var target = Number(raw) || 0;
        var card = el.closest('.pt-kpi');
        if (card) card.classList.toggle('has-data', target > 0);
        var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduced || target === 0) { el.textContent = target; return; }
        var from = Number(String(el.textContent).replace(/\D/g, '')) || 0;
        if (from === target) { el.textContent = target; return; }
        var t0 = performance.now(), dur = 420;
        function tick(now) {
          var p = Math.min(1, (now - t0) / dur);
          var ease = 1 - Math.pow(1 - p, 3);
          el.textContent = Math.round(from + (target - from) * ease);
          if (p < 1) requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      };
      animateVal('part-kpi-total', summary.total);
      animateVal('part-kpi-pending', summary.pending);
      animateVal('part-kpi-approved', summary.approved);
      animateVal('part-kpi-principal', summary.awaitingPrincipal);
      animateVal('part-kpi-completed', summary.completed);
      animateVal('part-kpi-verified', summary.verified);
      animateVal('part-kpi-certificates', summary.certificates);
      animateVal('part-kpi-winners', summary.winners);

      var queueCount = _cachedParticipationRecords.filter(function (r) {
        return r.status === 'pending' || r.status === 'evidence_overdue' || r.status === 'awaiting_outcome';
      }).length;
      var qBadge = document.getElementById('part-queue-badge');
      if (qBadge) {
        qBadge.textContent = queueCount;
        qBadge.hidden = queueCount <= 0;
      }
      updatePartClearBtn();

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

var OD_STATUS_WORDS = {
  pending: 'Pending', approved: 'Approved', completed: 'Completed', rejected: 'Rejected', cancelled: 'Cancelled', revoked: 'Revoked',
  awaiting_outcome: 'Waiting for proof', evidence_overdue: 'Proof overdue'
};

var PT_AVATAR_TONES = [
  ['#e8f5e9', '#1b5e20'], ['#e0f2fe', '#0369a1'], ['#ede9fe', '#5b21b6'],
  ['#fef3c7', '#92400e'], ['#fce7f3', '#9d174d'], ['#ccfbf1', '#115e59']
];

function ptAvatarHtml(name) {
  var clean = String(name || 'S').trim();
  var parts = clean.split(/\s+/).filter(Boolean);
  var initials = (parts[0] ? parts[0][0] : 'S') + (parts.length > 1 ? parts[parts.length - 1][0] : (parts[0] && parts[0][1] ? parts[0][1] : ''));
  var hash = 0;
  for (var i = 0; i < clean.length; i++) hash = (hash * 31 + clean.charCodeAt(i)) | 0;
  var tone = PT_AVATAR_TONES[Math.abs(hash) % PT_AVATAR_TONES.length];
  return '<span class="pt-avatar" aria-hidden="true" style="background:' + tone[0] + ';color:' + tone[1] + ';">' + escapeHtml(initials.toUpperCase()) + '</span>';
}

function ptStatusPill(status) {
  var st = String(status || 'pending').toLowerCase();
  var cls = st === 'approved' ? 'is-approved' : st === 'completed' ? 'is-completed' : st === 'awaiting_outcome' ? 'is-wait' : st === 'pending' ? 'is-pending' : 'is-bad';
  var label = OD_STATUS_WORDS[st] || st.replace(/_/g, ' ');
  return '<span class="pt-status-pill ' + cls + '"><i aria-hidden="true"></i>' + escapeHtml(label) + '</span>';
}

function ptDateChips(r) {
  var evt = r.eventDetails || {};
  var list = (Array.isArray(r.dates) && r.dates.length) ? r.dates.map(formatDDMMYYYY) : [];
  if (!list.length && evt.startDate) {
    list.push(formatDDMMYYYY(evt.startDate));
    if (evt.endDate && evt.endDate !== evt.startDate) list.push('→ ' + formatDDMMYYYY(evt.endDate));
  }
  return list.slice(0, 3).map(function (d) { return '<span class="pt-date-chip">' + escapeHtml(d) + '</span>'; }).join('') +
    (list.length > 3 ? '<span class="pt-date-chip">+' + (list.length - 3) + ' more</span>' : '');
}

function updatePartClearBtn() {
  var btn = document.getElementById('part-clear-filters');
  if (!btn) return;
  var any = Boolean(
    (document.getElementById('part-filter-search')?.value || '').trim() ||
    document.getElementById('part-filter-type')?.value ||
    document.getElementById('part-filter-level')?.value ||
    document.getElementById('part-filter-status')?.value
  );
  btn.hidden = !any;
}

function filterPartByKpi(status, btn) {
  var sel = document.getElementById('part-filter-status');
  if (sel) sel.value = status || '';
  document.querySelectorAll('#pg-participation .pt-kpi').forEach(function (el) { el.classList.remove('is-active'); });
  if (btn && status) btn.classList.add('is-active');
  switchParticipationTab('roster');
  updatePartClearBtn();
  loadParticipationTracker();
}

function clearParticipationFilters() {
  ['part-filter-search', 'part-filter-type', 'part-filter-level', 'part-filter-status'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = '';
  });
  document.querySelectorAll('#pg-participation .pt-kpi').forEach(function (el) { el.classList.remove('is-active'); });
  updatePartClearBtn();
  loadParticipationTracker();
}

function renderParticipationRosterTable(records) {
  var tbody = document.getElementById('part-roster-tbody');
  if (!tbody) return;

  if (!records.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="text-center" style="padding:36px 16px;color:var(--tdi);">No academic participation or OD records found.</td></tr>';
    return;
  }

  tbody.innerHTML = records.map(function (r) {
    var id = r._id || r.requestId;
    var evt = r.eventDetails || {};
    var outcome = r.outcome?.primaryOutcome || 'Pending Verification';
    var isWin = /winner|runner|finalist|first|second|third|prize/i.test(outcome);

    var actionsHtml = '<button type="button" class="btn btn-sm btn-sec" onclick="openODDetailModal(\'' + escapeJsAttr(id) + '\')"><re-icon icon="search" size="12"></re-icon> View</button>';
    if (r.status === 'pending') {
      actionsHtml += '<button type="button" class="btn btn-sm btn-pri btn-icon-only" title="Approve OD" aria-label="Approve OD" onclick="approveOD(\'' + escapeJsAttr(id) + '\')"><re-icon icon="check" size="13"></re-icon></button>';
      actionsHtml += '<button type="button" class="btn btn-sm btn-danger btn-icon-only" title="Reject OD" aria-label="Reject OD" onclick="rejectOD(\'' + escapeJsAttr(id) + '\')"><re-icon icon="x" size="13"></re-icon></button>';
    } else if (r.status === 'approved') {
      actionsHtml += '<button type="button" class="btn btn-sm btn-danger" onclick="openRejectODModal(\'' + escapeJsAttr(id) + '\')" title="Revoke Approved OD"><re-icon icon="alert-triangle" size="12"></re-icon> Revoke</button>';
    }

    var scorePill = r.odVerificationScore != null
      ? '<span class="pt-score-pill">' + Number(r.odVerificationScore) + ' pts</span>'
      : '<span style="color:#94a3b8;">—</span>';

    return '<tr data-student="' + escapeHtml(r.studentTrackId || r.studentRegNo || '') + '" tabindex="0">' +
      '<td><span class="pt-req-id">' + escapeHtml(r.requestId || id) + '</span></td>' +
      '<td><div class="pt-person">' + ptAvatarHtml(r.studentName) + '<div class="pt-person-txt"><strong>' + escapeHtml(r.studentName || 'Student') + '</strong><small>' + escapeHtml(r.studentRegNo || '—') + '</small></div></div></td>' +
      '<td><div class="pt-cls-cell"><span>' + escapeHtml(r.className || '—') + '</span>' + (r.deptCode ? '<span class="pt-dept-chip">' + escapeHtml(r.deptCode) + '</span>' : '') + '</div></td>' +
      '<td><div class="pt-event-cell"><strong>' + escapeHtml(evt.name || 'Event') + '</strong><small>' + escapeHtml(evt.organizer || '—') + '</small></div></td>' +
      '<td><div class="pt-type-cell"><span class="pt-type-pill">' + escapeHtml(evt.type || 'Technical') + '</span><span class="pt-level-pill">' + escapeHtml(evt.level || 'College') + '</span></div></td>' +
      '<td><div class="pt-dates-cell">' + ptDateChips(r) + '</div></td>' +
      '<td>' + ptStatusPill(r.status) + '</td>' +
      '<td><span class="pt-outcome-pill' + (isWin ? ' is-win' : '') + '">' + escapeHtml(outcome) + '</span></td>' +
      '<td class="pt-col-num">' + scorePill + '</td>' +
      '<td class="pt-sticky-act"><div class="pt-acts">' + actionsHtml + '</div></td>' +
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
        dates: (e.startDate ? formatDDMMYYYY(e.startDate) : '') + (e.endDate && e.endDate !== e.startDate ? (' → ' + formatDDMMYYYY(e.endDate)) : ''),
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
    tbody.innerHTML = '<tr><td colspan="9" class="text-center" style="padding:36px 16px;color:var(--tdi);">No academic events tracked.</td></tr>';
    return;
  }

  tbody.innerHTML = list.map(function (ev) {
    return '<tr>' +
      '<td><strong>' + escapeHtml(ev.name) + '</strong></td>' +
      '<td>' + escapeHtml(ev.organizer) + '</td>' +
      '<td><div class="pt-type-cell"><span class="pt-type-pill">' + escapeHtml(ev.type) + '</span><span class="pt-level-pill">' + escapeHtml(ev.level) + '</span></div></td>' +
      '<td><span class="pt-date-chip">' + escapeHtml(ev.dates || '—') + '</span></td>' +
      '<td class="pt-col-num"><strong>' + ev.participants + '</strong></td>' +
      '<td class="pt-col-num"><span style="color:#047857;font-weight:700;">' + ev.approved + '</span></td>' +
      '<td class="pt-col-num"><span style="color:#0d9488;font-weight:700;">' + ev.verified + '</span></td>' +
      '<td class="pt-col-num">' + ev.certificates + '</td>' +
      '<td class="pt-sticky-act"><div class="pt-acts"><button type="button" class="btn btn-sm btn-sec" onclick="filterByEventName(\'' + escapeJsAttr(ev.name) + '\')"><re-icon icon="search" size="12"></re-icon> View Students</button></div></td>' +
    '</tr>';
  }).join('');
}

function filterByEventName(name) {
  var searchInput = document.getElementById('part-filter-search');
  if (searchInput) searchInput.value = name;
  switchParticipationTab('roster');
  updatePartClearBtn();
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
        trackId: r.studentTrackId || r.studentRegNo || '',
        regNo: r.studentRegNo || '—',
        className: r.className || '—',
        deptCode: r.deptCode || '',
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
    tbody.innerHTML = '<tr><td colspan="9" class="text-center" style="padding:36px 16px;color:var(--tdi);">No student participation profiles found.</td></tr>';
    return;
  }

  tbody.innerHTML = list.map(function (s) {
    return '<tr data-student="' + escapeHtml(s.trackId) + '" tabindex="0">' +
      '<td><div class="pt-person">' + ptAvatarHtml(s.name) + '<div class="pt-person-txt"><strong>' + escapeHtml(s.name) + '</strong></div></div></td>' +
      '<td><span class="pt-req-id">' + escapeHtml(s.regNo) + '</span></td>' +
      '<td><div class="pt-cls-cell"><span>' + escapeHtml(s.className) + '</span>' + (s.deptCode ? '<span class="pt-dept-chip">' + escapeHtml(s.deptCode) + '</span>' : '') + '</div></td>' +
      '<td class="pt-col-num"><strong>' + s.total + '</strong></td>' +
      '<td class="pt-col-num"><span style="color:#0d9488;font-weight:700;">' + s.verified + '</span></td>' +
      '<td class="pt-col-num">' + s.certificates + '</td>' +
      '<td class="pt-col-num"><span style="color:#ca8a04;font-weight:700;">' + s.wins + '</span></td>' +
      '<td class="pt-col-num"><span class="pt-score-pill">' + s.score + ' pts</span></td>' +
      '<td class="pt-sticky-act"><div class="pt-acts"><button type="button" class="btn btn-sm btn-sec" onclick="filterByEventName(\'' + escapeJsAttr(s.name) + '\')"><re-icon icon="search" size="12"></re-icon> Activities</button></div></td>' +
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
    tbody.innerHTML = '<tr><td colspan="7" class="text-center" style="padding:36px 16px;color:var(--tdi);">No pending authorizations or overdue evidence in queue. <re-icon icon="check-circle"></re-icon></td></tr>';
    return;
  }

  tbody.innerHTML = queue.map(function (r) {
    var id = r._id || r.requestId;
    var evt = r.eventDetails || {};

    var stageBadge = r.currentStage === 'principal'
      ? '<span class="pt-status-pill is-wait"><i aria-hidden="true"></i>Awaiting Principal</span>'
      : r.status === 'evidence_overdue'
        ? '<span class="pt-status-pill is-bad"><i aria-hidden="true"></i>Evidence Overdue</span>'
        : r.status === 'awaiting_outcome'
          ? '<span class="pt-status-pill is-wait"><i aria-hidden="true"></i>Waiting for proof</span>'
          : '<span class="pt-status-pill is-pending"><i aria-hidden="true"></i>HOD review</span>';

    return '<tr data-student="' + escapeHtml(r.studentTrackId || r.studentRegNo || '') + '" tabindex="0">' +
      '<td><span class="pt-req-id">' + escapeHtml(r.requestId || id) + '</span></td>' +
      '<td><div class="pt-person">' + ptAvatarHtml(r.studentName) + '<div class="pt-person-txt"><strong>' + escapeHtml(r.studentName) + '</strong><small>' + escapeHtml(r.studentRegNo || '—') + '</small></div></div></td>' +
      '<td><div class="pt-event-cell"><strong>' + escapeHtml(evt.name || 'Event') + '</strong><small>' + escapeHtml(evt.organizer || '—') + '</small></div></td>' +
      '<td><div class="pt-dates-cell">' + ptDateChips(r) + '</div></td>' +
      '<td>' + stageBadge + '</td>' +
      '<td class="pt-col-num">' + (r.odVerificationScore == null ? '<span style="color:#94a3b8;">—</span>' : '<span class="pt-score-pill">' + Number(r.odVerificationScore) + ' pts</span>') + '</td>' +
      '<td class="pt-sticky-act"><div class="pt-acts">' +
        '<button type="button" class="btn btn-sm btn-sec" onclick="openODDetailModal(\'' + escapeJsAttr(id) + '\')">Details</button>' +
        (r.status === 'pending' ? '<button type="button" class="btn btn-sm btn-pri" onclick="approveOD(\'' + escapeJsAttr(id) + '\')"><re-icon icon="check" size="12"></re-icon> Approve</button>' : '') +
        (r.status === 'evidence_overdue' ? '<button type="button" class="btn btn-sm btn-danger" onclick="openRejectODModal(\'' + escapeJsAttr(id) + '\')"><re-icon icon="alert-triangle" size="12"></re-icon> Revoke</button>' : '') +
      '</div></td>' +
    '</tr>';
  }).join('');
}

function renderParticipationCharts(charts) {
  function renderSvgBarChart(containerId, dataMap, barColor) {
    var el = document.getElementById(containerId);
    if (!el) return;
    var entries = Object.entries(dataMap || {});
    if (!entries.length) {
      el.innerHTML = '<div style="padding:40px;text-align:center;color:var(--tdi);font-size:12.5px;">No distribution data available yet.</div>';
      return;
    }
    var maxVal = Math.max.apply(null, entries.map(function (e) { return e[1]; })) || 1;
    var total = entries.reduce(function (sum, e) { return sum + (Number(e[1]) || 0); }, 0) || 1;
    var barsHtml = entries.map(function (e, i) {
      var label = e[0];
      var count = Number(e[1]) || 0;
      var pct = Math.max(6, Math.round((count / maxVal) * 100));
      var share = Math.round((count / total) * 100);
      return '<div class="pt-bar-row">' +
        '<div class="pt-bar-meta"><span>' + escapeHtml(label) + '</span><strong>' + count + ' <span style="font-weight:500;color:var(--tdi);">(' + share + '%)</span></strong></div>' +
        '<div class="pt-bar-track"><div class="pt-bar-fill" style="background:' + barColor + ';width:' + pct + '%;animation-delay:' + (i * 55) + 'ms;"></div></div>' +
      '</div>';
    }).join('');

    el.innerHTML = '<div style="padding:8px 0 2px;">' + barsHtml + '</div>';
  }

  renderSvgBarChart('chart-part-by-type', charts.byType, 'linear-gradient(90deg, #1b5e20, #43a047)');
  renderSvgBarChart('chart-part-by-level', charts.byLevel, 'linear-gradient(90deg, #0369a1, #38bdf8)');
  renderSvgBarChart('chart-part-by-outcome', charts.byOutcome, 'linear-gradient(90deg, #047857, #34d399)');
  renderSvgBarChart('chart-part-by-month', charts.byMonth, 'linear-gradient(90deg, #b45309, #fbbf24)');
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
      var active = t === tab;
      view.style.display = active ? 'block' : 'none';
      view.classList.toggle('is-active', active);
    }
  });
}

function onParticipationFilterChange() {
  updatePartClearBtn();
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
  if (sub) sub.textContent = '';
  if (body && window.CtrlSkeleton) window.CtrlSkeleton.modal(body, 4);

  var modal = document.getElementById('m-part-detail');
  if (modal) {
    openModal(modal);
  }

  var token = getToken();
  fetch('/api/od/' + id, {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    var od = data.odRequest || data.request || data;
    if (sub && od.requestId) sub.textContent = 'Request ID: ' + od.requestId;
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
    .then(function (r) { return r.json().then(function (res) { return { ok: r.ok, status: r.status, res: res }; }); })
    .then(function (out) {
      var res = out.res || {};
      if (!out.ok || res.error) {
        if (/already\s+approved/i.test(String(res.error || ''))) {
          _inboxItems = (_inboxItems || []).filter(function (it) { return String(it.id || it._id) !== String(id); });
          if (String(_selectedInboxId) === String(id)) clearInboxDetail();
          renderInboxItems();
          loadInboxData();
          if (typeof dbToast === 'function') dbToast('This OD request is already approved.', 'info');
          return res;
        }
        throw new Error(res.error || 'Approve failed');
      }
      // BUG-060: Remove approved OD immediately from the pending list
      _inboxItems = (_inboxItems || []).filter(function (it) { return String(it.id || it._id) !== String(id); });
      if (String(_selectedInboxId) === String(id)) clearInboxDetail();
      renderInboxItems();
      loadParticipationTracker();
      loadInboxData();
      return res;
    });
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t approve the request', 'error', _dbErr);
  });
}

async function rejectOD(id) {
  var reason = await showPrompt('Enter reason for rejecting OD request:', '', 'Reject OD', { required: true, requiredMessage: 'Please enter a reason before rejecting.' });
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
  var comments = await showPrompt('Enter correction comments to return to student:', '', 'Return OD', { required: true, requiredMessage: 'Please write what to correct.' });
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
    openModal(modal);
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
  var tbody = document.getElementById('audit-log-tbody');
  if (!tbody) return;
  if (window.CtrlSkeleton) window.CtrlSkeleton.tableRows('audit-log-tbody', 7, 8);

  var p = (typeof page === 'number') ? page : _auditCurrentPage;
  _auditCurrentPage = p;

  var token = getToken();
  var search = document.getElementById('audit-search-input')?.value || '';
  var severity = document.getElementById('audit-severity-select')?.value || '';
  var moduleFilter = document.getElementById('audit-module-select')?.value || '';
  var actorFilter = document.getElementById('audit-actor-input')?.value || '';
  var fromFilter = document.getElementById('audit-from-input')?.value || '';
  var toFilter = document.getElementById('audit-to-input')?.value || '';

  var url = '/api/controller/audit?page=' + encodeURIComponent(_auditCurrentPage) + '&limit=25&_t=' + Date.now();
  if (search) url += '&search=' + encodeURIComponent(search);
  if (severity) url += '&severity=' + encodeURIComponent(severity);
  if (moduleFilter) url += '&module=' + encodeURIComponent(moduleFilter);
  if (actorFilter) url += '&actor=' + encodeURIComponent(actorFilter);
  if (fromFilter) url += '&from=' + encodeURIComponent(fromFilter);
  if (toFilter) url += '&to=' + encodeURIComponent(toFilter);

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
        var sevClass = l.severity === 'critical' || l.severity === 'error' ? 'chip-red' : l.severity === 'warning' || l.severity === 'warn' ? 'chip-yellow' : 'chip-green';
        var formattedDate = l.createdAt ? new Date(l.createdAt).toLocaleString('en-US', {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit'
        }) : '—';

        var detailsText = '';
        if (l.details && typeof l.details === 'object') {
          // The address has its own column, and empty or device fields say nothing to a reader
          var skip = ['details', 'text', 'raw', 'ip', 'location', 'deviceId', 'deviceName', 'deviceInstallId', 'deviceInfo'];
          var main = l.details.details || l.details.text || '';
          detailsText = [main ? escapeHtml(typeof main === 'object' ? JSON.stringify(main) : String(main)) : ''].concat(Object.entries(l.details).filter(function (e) {
            return skip.indexOf(e[0]) === -1 && e[1] !== null && e[1] !== '' && e[1] !== undefined;
          }).map(function (e) {
            return escapeHtml(e[0].charAt(0).toUpperCase() + e[0].slice(1)) + ': ' + escapeHtml(typeof e[1] === 'object' ? JSON.stringify(e[1]) : String(e[1]));
          })).filter(Boolean).join('<br>');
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
var _drawerReqSeq = 0;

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
  var panel = document.getElementById('drawer-panel');
  var drawerBody = drawer.querySelector('.drawer-body');
  var reqId = ++_drawerReqSeq;
  _currentDrawerData = null;
  drawer.classList.remove('is-error');
    drawer.classList.add('is-loading');
  openModal(drawer);
  if (panel) panel.setAttribute('aria-busy', 'true');
  if (drawerBody) drawerBody.scrollTop = 0;

  var classId = classIdOrSessionId;
  if (typeof classIdOrSessionId === 'object' && classIdOrSessionId !== null) {
    classId = classIdOrSessionId.classId || classIdOrSessionId._id;
  }
  _currentDrawerClassId = classId;

  var titleEl = document.getElementById('drawer-class-title');
  if (titleEl) titleEl.textContent = 'Loading Class…';
  var subEl = document.getElementById('drawer-class-sub');
  if (subEl) subEl.textContent = 'Fetching live attendance telemetry…';
  var rosterPending = document.getElementById('drawer-roster-pending');
  if (rosterPending) rosterPending.style.display = 'none';
  var rosterList = document.getElementById('drawer-roster-list');
  if (rosterList) {
    rosterList.style.display = '';
    rosterList.textContent = '';
  }

  var token = getToken();
  var dateStr = (typeof _liveDateOverride !== 'undefined' && _liveDateOverride)
    ? _liveDateOverride
    : (_timeMachineActive && _tmDate ? _tmDate : getTodayStr());
  fetch('/api/controller/class/' + encodeURIComponent(classId) + '/live?date=' + encodeURIComponent(dateStr) + '&_t=' + Date.now(), {
    headers: { 'Authorization': 'Bearer ' + token }
  })
  .then(function (r) { return r.json(); })
  .then(function (data) {
    if (reqId !== _drawerReqSeq || !drawer.classList.contains('open')) return;
    if (data.error) throw new Error(data.error);
    _currentDrawerData = data;
    drawer.classList.remove('is-loading', 'is-error');
    if (panel) panel.removeAttribute('aria-busy');
    renderClassDrawer(data);
  })
  .catch(function (err) {
    if (reqId !== _drawerReqSeq || !drawer.classList.contains('open')) return;
    console.error('[Class Live Drawer Error]:', err);
    drawer.classList.remove('is-loading');
    drawer.classList.add('is-error');
    if (panel) panel.removeAttribute('aria-busy');
    if (titleEl) titleEl.textContent = 'Class Live View';
    if (subEl) subEl.textContent = 'Failed to load telemetry';
    if (rosterPending) rosterPending.style.display = 'none';
    if (rosterList) {
      rosterList.style.display = '';
      rosterList.innerHTML = '<div role="alert" style="padding:24px;text-align:center;color:#dc2626;font-size:13px;">Error: ' + escapeHtml(err.message) + '</div>';
    }
  });
}

function closeClassDrawer() {
  _drawerReqSeq++;
  var drawer = document.getElementById('class-live-drawer');
    if (drawer) {
    closeModal(drawer);
    drawer.classList.remove('is-loading', 'is-error');
  }
  var panel = document.getElementById('drawer-panel');
  if (panel) panel.removeAttribute('aria-busy');
  _currentDrawerClassId = null;
  _currentDrawerData = null;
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
      var clock = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
      geo.textContent = now.end && now.end < clock ? 'Period over' : 'Not started';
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
  var hasAttendance = Boolean((now.attendance && now.attendance.savedAt) || (pCount + odCount + lvCount + abCount > 0));
  var statStrip = document.getElementById('drawer-stat-strip');
  var notTakenBanner = document.getElementById('drawer-not-taken-banner');
  if (statStrip) statStrip.style.display = hasAttendance ? '' : 'none';
  if (notTakenBanner) {
    if (hasAttendance) {
      notTakenBanner.style.display = 'none';
    } else {
      var facName = (now.actualTeacher && now.actualTeacher.name) || (now.scheduledTeacher && now.scheduledTeacher.name) || now.teacherName || 'the faculty';
      var isCancelled = now.status === 'cancelled';
      var noSession = !now.periodNumber;
      notTakenBanner.className = 'drawer-not-taken' + ((isCancelled || noSession) ? ' is-muted' : '');
      notTakenBanner.style.display = 'flex';
      var ntTitle = noSession ? 'No active class right now' : (isCancelled ? 'This period is cancelled' : 'Attendance not taken yet');
      var ntSub = noSession
        ? 'Select a scheduled period below once classes begin.'
        : (isCancelled
          ? 'No attendance register is expected for a cancelled period.'
          : ('Live Present, On OD, On Leave, and Unexcused counts appear once ' + facName + ' submits the register.'));
      var ntBadge = noSession ? 'No session' : (isCancelled ? 'Cancelled' : 'Waiting for register');
      notTakenBanner.innerHTML =
        '<div class="drawer-not-taken-copy"><strong>' + escapeHtml(ntTitle) + '</strong><span>' + escapeHtml(ntSub) + '</span></div>' +
        '<span class="drawer-not-taken-badge">' + escapeHtml(ntBadge) + '</span>';
    }
  }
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

  // Periods Strip (combines consecutive lab & double periods into a single chip)
  var strip = document.getElementById('drawer-periods-strip');
  if (strip) {
    var matrix = data.matrix || [];
    if (!matrix.length) {
      strip.innerHTML = '<div style="font-size:12px;color:var(--tmu);">No schedule for today.</div>';
    } else {
      var pGroups = [];
      matrix.forEach(function (m) {
        var pct = m.totalMarked > 0 ? Math.round((m.present / m.totalMarked) * 100) + '%' : (m.hasSession ? 'Pending' : 'Free');
        var prev = pGroups[pGroups.length - 1];
        var sameSlot = prev && prev.hasSession && m.hasSession
          && prev.to + 1 === Number(m.periodNumber)
          && String(prev.subjectName || '').trim().toLowerCase() === String(m.subjectName || '').trim().toLowerCase()
          && String(prev.teacherName || '').trim().toLowerCase() === String(m.teacherName || '').trim().toLowerCase()
          && String(prev.room || '').trim().toLowerCase() === String(m.room || '').trim().toLowerCase()
          && String(prev.slotType || '').toLowerCase() === String(m.slotType || '').toLowerCase()
          && prev.pct === pct;
        var prevEnd = prev ? hmToMins(prev.end) : null;
        var curStart = hmToMins(m.start);
        var gapOk = (prevEnd === null || curStart === null) ? true : (curStart - prevEnd <= 25);
        if (sameSlot && gapOk) {
          prev.to = Number(m.periodNumber);
          prev.end = m.end || prev.end;
          prev.count++;
          prev.isLab = prev.isLab || Boolean(m.isLab) || isLabSubject(m.subjectName, m.slotType);
        } else {
          pGroups.push({
            from: Number(m.periodNumber),
            to: Number(m.periodNumber),
            count: 1,
            hasSession: Boolean(m.hasSession),
            subjectName: m.subjectName || '',
            teacherName: m.teacherName || '',
            room: m.room || '',
            start: m.start || '',
            end: m.end || '',
            slotType: m.slotType || '',
            isLab: Boolean(m.isLab) || isLabSubject(m.subjectName, m.slotType),
            pct: pct
          });
        }
      });

      var nowGroup = pGroups.find(function (g) {
        var np = Number(now.periodNumber || 0);
        return np >= g.from && np <= g.to;
      });
      if (pChip && nowGroup) {
        pChip.textContent = nowGroup.count > 1 ? ('P' + nowGroup.from + '–P' + nowGroup.to) : ('P' + nowGroup.from);
      }

      strip.innerHTML = pGroups.map(function (g) {
        var nowP = Number(now.periodNumber || 0);
        var isCurrent = nowP >= g.from && nowP <= g.to;
        var isMulti = g.count > 1;
        var pLbl = isMulti ? ('P' + g.from + '–P' + g.to) : ('P' + g.from);
        var pClass = isCurrent ? 'period-chip active' : (g.hasSession ? 'period-chip has-session' : 'period-chip');
        var bg = isCurrent ? '#ecfdf5' : (g.isLab && g.hasSession ? '#ebeafe' : '#f8fafc');
        var bd = isCurrent ? '#6ee7b7' : (g.isLab && g.hasSession ? '#aba7e5' : '#e2e8f0');
        var numCol = isCurrent ? '#047857' : (g.isLab && g.hasSession ? '#27235e' : '#334155');
        var pctCol = isCurrent ? '#059669' : (g.isLab && g.hasSession ? '#433f7a' : '#64748b');
        var minW = isMulti ? Math.min(180, 68 + (g.count - 1) * 28) + 'px' : '68px';
        var tip = [pLbl, g.subjectName, g.teacherName, g.room, (g.start && g.end ? g.start + '–' + g.end : ''), g.pct].filter(Boolean).join(' · ');
        return '<div class="' + pClass + '" title="' + escapeHtml(tip) + '" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;padding:6px 10px;border-radius:8px;border:1px solid ' + bd + ';border-left-width:' + (g.isLab && g.hasSession ? '3px' : '1px') + ';background:' + bg + ';text-align:center;min-width:' + minW + ';flex:' + (isMulti ? Math.min(g.count, 3) : '0 0 auto') + ';">' +
          '<div style="font-size:11px;font-weight:700;color:' + numCol + ';white-space:nowrap;">' + escapeHtml(pLbl) + '</div>' +
          '<div style="font-size:10px;color:var(--tmu);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;margin:0 auto;">' + escapeHtml(g.subjectName || '—') + '</div>' +
          '<div style="font-size:10.5px;font-weight:600;color:' + pctCol + ';">' + escapeHtml(g.pct) + '</div>' +
        '</div>';
      }).join('');
    }
  }

  // Trend Bars (hide blank box when there is no prior attendance data)
  var trendBox = document.getElementById('drawer-trend-box');
  var trendBars = document.getElementById('drawer-trend-bars');
  var trendAvg = document.getElementById('drawer-trend-avg');
  if (trendBox) trendBox.style.display = trend.length ? '' : 'none';
  if (trendBars) {
    if (!trend.length) {
      trendBars.innerHTML = '';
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

  // Roster (collapsed calm view before attendance is taken; full absentees-first view after)
  var rosterTitle = document.getElementById('drawer-roster-title');
  var rosterSummary = document.getElementById('drawer-roster-summary');
  var rosterPending = document.getElementById('drawer-roster-pending');
  var rosterList = document.getElementById('drawer-roster-list');
  if (rosterTitle) rosterTitle.textContent = hasAttendance ? 'Student Attendance Status' : 'Class Roster';
  if (rosterSummary) {
    rosterSummary.textContent = hasAttendance
      ? (roster.length + ' students · Absentees prioritized')
      : (roster.length + ' enrolled · Register pending');
  }
  if (rosterPending && rosterList) {
    if (!hasAttendance && roster.length) {
      rosterPending.style.display = 'flex';
      rosterPending.innerHTML =
        '<div class="drawer-roster-empty-copy"><strong>Register hasn’t been submitted yet</strong><span>Individual Present, OD, Leave, and Absent details will show automatically once marked.</span></div>' +
        '<button type="button" class="btn btn-sec btn-sm" id="drawer-toggle-roster-btn">View roster (' + roster.length + ')</button>';
      rosterList.style.display = 'none';
      var toggleBtn = document.getElementById('drawer-toggle-roster-btn');
      if (toggleBtn) {
        toggleBtn.onclick = function () {
          var hidden = rosterList.style.display === 'none';
          rosterList.style.display = hidden ? '' : 'none';
          toggleBtn.textContent = hidden ? 'Hide roster' : ('View roster (' + roster.length + ')');
        };
      }
    } else {
      rosterPending.style.display = 'none';
      rosterList.style.display = '';
    }
  }
  if (rosterList) {
    if (!roster.length) {
      rosterList.innerHTML = '<div style="padding:16px;text-align:center;color:var(--tmu);font-size:12px;">No enrolled students found.</div>';
    } else {
      rosterList.innerHTML = roster.map(function (s) {
        var badgeBg = s.status === 'Present' ? '#ecfdf5' : s.status === 'OD' ? '#eff6ff' : s.status === 'Leave' ? '#fffbeb' : (s.status === 'Absent' ? '#fef2f2' : '#f1f5f9');
        var badgeColor = s.status === 'Present' ? '#065f46' : s.status === 'OD' ? '#1e40af' : s.status === 'Leave' ? '#92400e' : (s.status === 'Absent' ? '#991b1b' : '#475569');
        return '<div data-student="' + escapeHtml(s.trackId || '') + '" tabindex="0" style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:12px;">' +
          '<div style="display:flex;align-items:center;gap:10px;min-width:0;">' +
            '<div style="width:28px;height:28px;border-radius:50%;background:#e2e8f0;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:11px;color:#334155;flex-shrink:0;">' +
              escapeHtml((s.name || '?').charAt(0).toUpperCase()) +
            '</div>' +
            '<div style="min-width:0;">' +
              '<div style="font-weight:600;color:var(--td);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(s.name) + '</div>' +
              '<div style="font-size:10.5px;color:var(--tmu);">' + escapeHtml(s.registerNo || s.trackId || '') + ' · Total: ' + (s.overallPct != null ? s.overallPct + '%' : 'No classes yet') + '</div>' +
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
window.openDeclareHoliday = openDeclareHoliday;
window.confirmExtendAttendanceLock = confirmExtendAttendanceLock;
window.loadLiveAlerts = loadLiveAlerts;

window.loadLiveAlertsRail = loadLiveAlerts;
window.ackAlert = ackAlert;
window.resolveAlert = resolveAlert;
window.nudgeTeacherSession = nudgeTeacherSession;
window.openSubstituteModal = openSubstituteModal;
window.closeSubstituteModal = closeSubstituteModal;
window.filterSubstituteCandidates = filterSubstituteCandidates;
window.confirmAssignSubstitute = confirmAssignSubstitute;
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

// Student Leaves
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

// Broadcast, Profile, Audit
window.sendControllerBroadcast = handleSendBroadcast;
window.handleSendBroadcast = handleSendBroadcast;
window.loadBroadcastHistory = loadBroadcastHistory;
window.loadWorkloadSection = loadWorkloadSection;
window.loadAuditLogData = loadAuditLogData;
window.changeAuditPage = changeAuditPage;
window.handleAuditSearch = handleAuditSearch;




// Attendance Overview exports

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
    openModal(modal);
  }
  if (input) {
    input.value = '';
    input.focus();
  }
  var clearBtn = document.getElementById('global-search-clear');
  if (clearBtn) clearBtn.style.display = 'none';
  _globalSearchResults = [];
  _globalSearchActiveIndex = -1;
  if (typeof window.renderCommandPaletteDefaults === 'function') {
    window.renderCommandPaletteDefaults();
  } else if (results) {
    results.innerHTML = '<div class="ctrl-search-hint">Type at least 2 characters to search across your institutional directory, or &gt; for commands.</div>';
  }
}

function closeGlobalSearch() {
  var modal = document.getElementById('m-global-search');
  if (modal) {
    closeModal(modal);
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
  var clearBtn = document.getElementById('global-search-clear');
  if (clearBtn) clearBtn.style.display = val ? 'inline-flex' : 'none';

  if (!query) {
    _globalSearchResults = [];
    _globalSearchActiveIndex = -1;
    if (typeof window.renderCommandPaletteDefaults === 'function') {
      window.renderCommandPaletteDefaults();
    }
    return;
  }

  // Phase 5 (5.10): Command Palette v2 (prefix '>' for capability-filtered commands)
  if (query.charAt(0) === '>') {
    var cmdQuery = query.slice(1).trim().toLowerCase();
    var allCommands = [
      { label: 'Live Classes', sub: 'Monitor running periods and attendance', icon: 'radio', tag: 'Today', action: function () { nav('live'); } },
      { label: 'Overview', sub: 'Department snapshot and today’s summary', icon: 'home', tag: 'Today', action: function () { nav('overview'); } },
      { label: 'Management', sub: 'Advisors, class reps, tools and rights', icon: 'check-square', tag: 'Today', action: function () { nav('management'); } },
      { label: 'Inbox', sub: 'Pending approvals and requests', icon: 'inbox', tag: 'Inbox', action: function () { nav('inbox'); } },
      { label: 'Notifications', sub: 'Alerts and circulars', icon: 'bell', tag: 'Alerts', action: function () { nav('notifications'); } },
      { label: 'Attendance Shortage', sub: 'Students below the required threshold', icon: 'alert-triangle', tag: 'Attendance', action: function () { nav('attendance', 'shortage'); } },
      { label: 'Sync Today Timetable Sessions', sub: 'Refresh today’s class slots', icon: 'refresh', tag: 'Action', tone: 'action', can: 'liveBoard', action: function () { generateTodaySessions(); } },
      { label: 'Declare Holiday / Half-Day', sub: 'Update the academic calendar', icon: 'sun', tag: 'Action', tone: 'action', can: 'declareHoliday', action: function () { openDeclareHoliday(); } }
    ].filter(function (c) {
      if (c.can && window.CtrlAccess && !window.CtrlAccess.can(c.can)) return false;
      return !cmdQuery || c.label.toLowerCase().indexOf(cmdQuery) !== -1 || c.sub.toLowerCase().indexOf(cmdQuery) !== -1;
    });

    if (container) {
      if (!allCommands.length) {
        container.innerHTML = '<div class="ctrl-search-empty"><span class="ctrl-search-empty-ico"><re-icon icon="search" size="18"></re-icon></span><b>No matching commands</b><span>Try a different keyword or clear &gt; to search the directory.</span></div>';
      } else {
        container.innerHTML = '<div class="ctrl-cmd-section">Commands</div>' + allCommands.map(function (c, idx) {
          return '<div class="ctrl-search-item' + (idx === 0 ? ' act' : '') + '" role="option" aria-selected="' + (idx === 0 ? 'true' : 'false') + '" data-cmd-idx="' + idx + '">' +
            '<div class="ctrl-search-item-main">' +
              '<span class="ctrl-search-ico' + (c.tone ? ' is-' + c.tone : '') + '"><re-icon icon="' + escapeHtml(c.icon) + '" size="16"></re-icon></span>' +
              '<span class="ctrl-search-text">' +
                '<span class="ctrl-search-title">' + escapeHtml(c.label) + '</span>' +
                '<span class="ctrl-search-sub">' + escapeHtml(c.sub) + '</span>' +
              '</span>' +
            '</div>' +
            '<span class="ctrl-search-end"><span class="ctrl-cp-tag">' + escapeHtml(c.tag) + '</span><span class="ctrl-search-enter" aria-hidden="true">&crarr;</span></span>' +
          '</div>';
        }).join('');
        var cmdEls = container.querySelectorAll('[data-cmd-idx]');
        for (var ci = 0; ci < cmdEls.length; ci++) {
          (function (cmd, el) {
            el.addEventListener('click', function () {
              closeGlobalSearch();
              cmd.action();
            });
            el.addEventListener('mouseenter', function () {
              container.querySelectorAll('.ctrl-search-item.act').forEach(function (x) {
                x.classList.remove('act');
                x.setAttribute('aria-selected', 'false');
              });
              el.classList.add('act');
              el.setAttribute('aria-selected', 'true');
            });
          })(allCommands[ci], cmdEls[ci]);
        }
      }
    }
    return;
  }

  if (query.length < 2) {
    if (container) {
      container.innerHTML = '<div class="ctrl-search-hint">Keep typing to search directory, or enter <code>&gt;</code> for commands.</div>';
    }
    _globalSearchResults = [];
    _globalSearchActiveIndex = -1;
    return;
  }

  if (container) {
    if (window.CtrlSkeleton) window.CtrlSkeleton.list(container, 4);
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
      if (container) container.innerHTML = '<div class="ctrl-search-empty"><b>Search failed</b><span>' + escapeHtml(err.message) + '</span></div>';
    });
  }, 250);
}

function renderGlobalSearchResults() {
  var container = document.getElementById('global-search-results');
  if (!container) return;

  if (!_globalSearchResults.length) {
    container.innerHTML = '<div class="ctrl-search-empty"><span class="ctrl-search-empty-ico"><re-icon icon="search" size="18"></re-icon></span><b>No matches found</b><span>Try another name, register number, or press &gt; for commands.</span></div>';
    return;
  }

  var countLabel = _globalSearchResults.length + (_globalSearchResults.length === 1 ? ' result' : ' results');
  container.innerHTML = '<div class="ctrl-cmd-section"><span>Directory Matches</span><span>' + countLabel + '</span></div>' +
    _globalSearchResults.map(function (item, idx) {
      var isAct = idx === _globalSearchActiveIndex;
      var kind = item.type === 'student' ? 'student' : (item.type === 'faculty' ? 'faculty' : 'class');
      var typeLabel = kind === 'student' ? 'Student' : (kind === 'faculty' ? 'Faculty' : 'Class');
      var defaultIcon = kind === 'student' ? 'graduation-cap' : (kind === 'faculty' ? 'users' : 'calendar-days');

      return '<div class="ctrl-search-item' + (isAct ? ' act' : '') + '" ' +
        'id="search-item-' + idx + '" role="option" aria-selected="' + (isAct ? 'true' : 'false') + '" ' +
        'onclick="selectGlobalSearchResult(' + idx + ')">' +
        '<div class="ctrl-search-item-main">' +
          '<span class="ctrl-search-ico is-' + kind + '"><re-icon icon="' + escapeHtml(item.icon || defaultIcon) + '" size="16"></re-icon></span>' +
          '<span class="ctrl-search-text">' +
            '<span class="ctrl-search-title">' + escapeHtml(item.title) + '</span>' +
            '<span class="ctrl-search-sub">' + escapeHtml(item.sub || '') + '</span>' +
          '</span>' +
        '</div>' +
        '<span class="ctrl-search-end">' +
          '<span class="ctrl-cp-tag is-' + kind + '">' + typeLabel + '</span>' +
          '<span class="ctrl-search-enter" aria-hidden="true">&crarr;</span>' +
        '</span>' +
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
    window.CtrlScreens.openTeacher(item.trackId || item.id);
  } else if (item.type === 'class') {
    openClassDrawer(item.classId || item.id || item.trackId);
  }
}


// Global Keyboard Listeners for Ctrl+K & Search Navigation
document.addEventListener('keydown', function (e) {
  // Ctrl+K or Cmd+K — Command Palette & Global Search
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
    e.preventDefault();
    openGlobalSearch();
    return;
  }
  // Alt+S — Sidebar Collapse Toggle (ignored while typing in inputs)
  if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 's' || e.key === 'S')) {
    var kTag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    if (kTag !== 'input' && kTag !== 'textarea' && kTag !== 'select' && !(e.target && e.target.isContentEditable)) {
      e.preventDefault();
      if (window.MusterSidebar && typeof window.MusterSidebar.toggle === 'function') {
        window.MusterSidebar.toggle();
      } else if (typeof toggleSidebar === 'function') {
        toggleSidebar();
      }
      return;
    }
  }

  var modal = document.getElementById('m-global-search');
  if (!modal || modal.style.display === 'none' || !modal.classList.contains('open')) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    closeGlobalSearch();
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    var items = Array.from(modal.querySelectorAll('#global-search-results .ctrl-search-item'));
    if (!items.length) return;
    e.preventDefault();
    var cur = items.findIndex(function (el) { return el.classList.contains('act'); });
    var delta = e.key === 'ArrowDown' ? 1 : -1;
    var next = cur === -1 ? (delta > 0 ? 0 : items.length - 1) : (cur + delta + items.length) % items.length;
    items.forEach(function (el, i) {
      el.classList.toggle('act', i === next);
      el.setAttribute('aria-selected', i === next ? 'true' : 'false');
    });
    if (_globalSearchResults.length > 0 && items[next].id.indexOf('search-item-') === 0) {
      _globalSearchActiveIndex = next;
    }
    if (typeof items[next].scrollIntoView === 'function') {
      items[next].scrollIntoView({ block: 'nearest' });
    }
  } else if (e.key === 'Enter') {
    var actEl = modal.querySelector('#global-search-results .ctrl-search-item.act');
    if (actEl) {
      e.preventDefault();
      actEl.click();
    } else if (_globalSearchActiveIndex >= 0 && _globalSearchActiveIndex < _globalSearchResults.length) {
      e.preventDefault();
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
  var sClear = document.getElementById('global-search-clear');
  if (sClear && sInput) {
    sClear.addEventListener('click', function () {
      sInput.value = '';
      sInput.focus();
      onGlobalSearchInput('');
    });
  }
});

window.openGlobalSearch = openGlobalSearch;
window.closeGlobalSearch = closeGlobalSearch;
window.onGlobalSearchInput = onGlobalSearchInput;
window.selectGlobalSearchResult = selectGlobalSearchResult;


// ─── LIVE CAMPUS PULSE WIDGET ───────────────────────────────────────────────
function loadCampusPulse() {
  var staffList = document.getElementById('pulse-free-fac-list');
  var roomList = document.getElementById('pulse-free-rooms-list');
  if (!staffList || !roomList) return;
  var url = '/api/controller/campus-pulse?_t=' + Date.now();
  if (selectedDeptFilter) url += '&deptId=' + encodeURIComponent(selectedDeptFilter);

  fetch(url, { headers: { 'Authorization': 'Bearer ' + getToken() } })
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (d) {
      var off = d.periodStatus === 'off_hours' || !d.currentPeriod;
      document.getElementById('pulse-period-tag').textContent = off ? 'Outside class hours' : 'Period ' + d.currentPeriod;
      document.getElementById('pulse-free-fac-count').textContent = d.freeTeachersCount || 0;
      document.getElementById('pulse-free-rooms-count').textContent = d.freeRoomsCount || 0;
      var chips = function (names, total, none) {
        if (!names.length) return '<span class="cx-note">' + none + '</span>';
        return names.map(function (n) { return '<span class="lv-chip">' + escapeHtml(n) + '</span>'; }).join('') +
          (total > names.length ? '<span class="cx-note">and ' + (total - names.length) + ' more</span>' : '');
      };
      staffList.innerHTML = chips((d.freeTeachers || []).slice(0, 12).map(function (t) { return t.name; }), d.freeTeachersCount, 'Everyone has a class.');
      roomList.innerHTML = chips((d.freeRooms || []).slice(0, 12).map(function (r) { return r.hallNo; }), d.freeRoomsCount, off ? 'Shown during class hours.' : 'Every room is in use.');
    })
    .catch(function () {
      staffList.innerHTML = '<span class="cx-note">Couldn’t load who is free.</span>';
      roomList.innerHTML = '';
    });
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

  var token = getToken();
  var runReq = function () {
    return fetch('/api/controller/defaulters/warn-batch', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentTrackIds: ids, customNote: note, sendEmail: true })
    })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); })
    .then(function (res) {
      if (typeof dbToast === 'function') dbToast(res.message || ('Warnings sent to ' + ids.length + ' students.'), 'success');
      return res;
    });
  };
  (typeof withBtn === 'function' ? withBtn(btnArg, { busy: 'Sending…', done: 'Sent' }, runReq) : runReq())
    .catch(function (err) {
      if (typeof dbToast === 'function') dbToast('Could not send the defaulter warning batch. Please try again.', 'error', err);
    });
}

window.loadCampusPulse = loadCampusPulse;
window.sendDefaulterWarningBatch = sendDefaulterWarningBatch;
window.updateDefaulterSelectionUI = updateDefaulterSelectionUI;
window.clearDefaulterSelection = clearDefaulterSelection;
window.setDefAdjustMode = setDefAdjustMode;
window.openDefAdjustModal = openDefAdjustModal;
window.closeDefAdjustModal = closeDefAdjustModal;
window.confirmDefAdjust = confirmDefAdjust;
window.revertSelectedAdjustments = revertSelectedAdjustments;
window.notifySelectedAdvisors = notifySelectedAdvisors;
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(function () { if (_activePage !== 'inbox' && _activePage !== 'overview') loadInboxData(); }, 600);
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
  var isNew = tab === 'submit';
  qPane.style.display = isNew ? 'none' : 'block';
  sPane.style.display = isNew ? 'block' : 'none';
  [[qBtn, !isNew], [sBtn, isNew]].forEach(function (b) {
    if (!b[0]) return;
    b[0].classList.toggle('act', b[1]);
    b[0].setAttribute('aria-pressed', String(b[1]));
  });
  document.querySelectorAll('#m-retro-claim .retro-new').forEach(function (b) { b.hidden = !isNew; });
  var refresh = document.getElementById('retro-refresh');
  if (refresh) refresh.hidden = isNew;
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
  window.CtrlSkeleton.list(el, 3);
  var tok = _retroToken();
  fetch('/api/od/retro-claims?_t=' + Date.now(), { headers: tok ? { Authorization: 'Bearer ' + tok } : {} })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Failed'); return j; }); })
    .then(function (res) {
      var claims = res.claims || [];
      if (!claims.length) {
        el.innerHTML = '<div style="padding:20px;text-align:center;color:var(--tmu);border:1px dashed var(--br,#d4e5d9);border-radius:10px;">No on-duty or medical claims yet. Use <strong>New claim</strong> to send one.</div>';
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
      if (typeof dbToast === 'function') dbToast('Could not approve this retroactive claim. Please try again.', 'error', err);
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
      if (typeof dbToast === 'function') dbToast('Could not reject this retroactive claim. Please try again.', 'error', err);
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
      if (typeof dbToast === 'function') dbToast('Could not submit the bulk claim. Please review the fields and try again.', 'error', err);
    });
}

window.openRetroClaimDrawer = openRetroClaimDrawer;
window.switchRetroTab = switchRetroTab;
window.loadRetroClaims = loadRetroClaims;
window.previewRetroClaimImpact = previewRetroClaimImpact;
window.approveRetroClaim = approveRetroClaim;
window.rejectRetroClaim = rejectRetroClaim;
window.submitRetroClaimFromController = submitRetroClaimFromController;
