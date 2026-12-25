var TOKEN = sessionStorage.getItem('eams_token');
var currentUser = null;
var currentSection = 'overview';
var currentSubType = 'all';
var currentSeverity = 'all';
var currentSearch = '';
var fromDate = '';
var toDate = '';

var logsList = [];
var currentCursor = null;
var hasMoreLogs = false;
var isLoading = false;
var searchDebounceTimer = null;
var serverStats = {};
// "Open in Logs" from an account popup: show one person until the filter is taken off.
var logsPerson = (function () {
  try {
    var p = JSON.parse(sessionStorage.getItem('muster_logs_person') || 'null');
    sessionStorage.removeItem('muster_logs_person');
    return p && p.trackId ? p : null;
  } catch (e) { return null; }
})();

function drawLogsPerson() {
  var box = document.getElementById('logs-person');
  if (!box) return;
  box.hidden = !logsPerson;
  box.textContent = '';
  if (!logsPerson) return;
  var text = document.createElement('span');
  text.textContent = 'Only ' + logsPerson.name + ': what they did and what was done to their account.';
  var off = document.createElement('button');
  off.type = 'button';
  off.textContent = 'Show everyone';
  off.addEventListener('click', function () {
    logsPerson = null;
    drawLogsPerson();
    if (currentSection === 'security' && window.LogsSecurity) window.LogsSecurity.show(); else fetchLogs(true);
  });
  box.append(text, off);
}

// Sub-filter configuration per section
var SECTION_CHIPS = {
  overview: [
    { id: 'all', label: '<re-icon icon="folder"></re-icon> All Activities' },
    { id: 'session', label: '<re-icon icon="key"></re-icon> Logins & Sessions' },
    { id: 'entry-create', label: '<re-icon icon="plus"></re-icon> Creations' },
    { id: 'field-edit', label: '<re-icon icon="edit"></re-icon> Field Edits' },
    { id: 'entry-delete', label: '<re-icon icon="trash2"></re-icon> Deletions' },
    { id: 'attendance', label: '<re-icon icon="calendar"></re-icon> Attendance' },
    { id: 'security', label: '<re-icon icon="siren"></re-icon> Security Events' }
  ],
  admin: [
    { id: 'all', label: '<re-icon icon="folder"></re-icon> All Admin Logs' },
    { id: 'session', label: '<re-icon icon="key"></re-icon> Admin Sessions' },
    { id: 'entry-create', label: '<re-icon icon="plus"></re-icon> Records Added' },
    { id: 'field-edit', label: '<re-icon icon="edit"></re-icon> Updates & Diffs' },
    { id: 'entry-delete', label: '<re-icon icon="trash2"></re-icon> Removed Records' },
    { id: 'bulk-action', label: '<re-icon icon="package"></re-icon> Bulk Operations' },
    { id: 'action', label: '<re-icon icon="bolt"></re-icon> Administrative Actions' }
  ],
  teacher: [
    { id: 'all', label: '<re-icon icon="folder"></re-icon> All Teacher Logs' },
    { id: 'session', label: '<re-icon icon="key"></re-icon> Faculty Sessions' },
    { id: 'attendance', label: '<re-icon icon="calendar"></re-icon> Attendance Marked' },
    { id: 'leave', label: '<re-icon icon="file-text"></re-icon> Leaves Reviewed' },
    { id: 'entry-create', label: '<re-icon icon="clipboard-list"></re-icon> Grievances / Submissions' }
  ],
  student: [
    { id: 'all', label: '<re-icon icon="folder"></re-icon> All Student Logs' },
    { id: 'session', label: '<re-icon icon="key"></re-icon> Student Logins' },
    { id: 'attendance', label: '<re-icon icon="grid"></re-icon> Daily Attendance' },
    { id: 'leave', label: '<re-icon icon="tree"></re-icon> Leave Queries' }
  ],
  system: [
    { id: 'all', label: '<re-icon icon="folder"></re-icon> All System Logs' },
    { id: 'backup', label: '<re-icon icon="archive"></re-icon> Database Backups' },
    { id: 'export', label: '<re-icon icon="download"></re-icon> Data Exports' },
    { id: 'broadcast', label: '<re-icon icon="bullhorn"></re-icon> System Broadcasts' },
    { id: 'danger', label: '<re-icon icon="alert-triangle"></re-icon> Bulk Clears / Purges' },
    { id: 'security', label: '<re-icon icon="lock"></re-icon> Lockouts & Resets' }
  ]
};

var SECTION_META = {
  overview: {
    title: 'System Audit Overview',
    desc: 'Real-time audit trail of every session, edit, deletion, and security event.'
  },
  admin: {
    title: 'Administrator Audit Logs',
    desc: 'Management actions, department/class edits, faculty rights, and structural changes.'
  },
  teacher: {
    title: 'Faculty & Teacher Logs',
    desc: 'Attendance submissions, exam attendance logs, leave approvals, and grievances.'
  },
  student: {
    title: 'Student Activity Logs',
    desc: 'Student authentication sessions, daily attendance summaries, and leave queries.'
  },
  system: {
    title: 'System & Control Logs',
    desc: 'Automated background tasks, database backups, exports, broadcasts, and security alerts.'
  },
  security: {
    title: 'Sign-in security',
    desc: 'Every sign-in, refused sign-in, password change and unknown login report. Open a row to see who else used that device or address.'
  }
};

// INITIALIZATION
document.addEventListener('DOMContentLoaded', function () {
  checkAuthentication();
  setupEventListeners();
  drawLogsPerson();
  loadStats();
  if (window.PageRoutes) window.PageRoutes.start(); // URL plan 7f: /logs/system
  else switchSection('overview');
});

function checkAuthentication() {
  try {
    currentUser = JSON.parse(sessionStorage.getItem('eams_user'));
  } catch (e) {
    currentUser = null;
  }
  if (!currentUser) return;

  // Hydrate User Profile
  var name = currentUser.name || currentUser.fullName || currentUser.username || 'User';
  var role = currentUser.role || 'admin';
  document.getElementById('sb-user-name').textContent = name;
  document.getElementById('sb-user-role').textContent = role.toUpperCase();
  document.getElementById('sb-user-avatar').textContent = name.charAt(0).toUpperCase();

  // Sub-admin / Admin validation
  var isSudo = typeof isSudoAdmin === 'function' ? isSudoAdmin(currentUser) : Boolean(currentUser.isSudoAdmin || ['admin', 'sudo'].includes(role));
  if (isSudo) {
    document.querySelector('.sb-item[data-section="security"]').hidden = false;
    var clearBtn = document.getElementById('btn-clear-all');
    if (clearBtn) clearBtn.style.display = 'inline-flex';
  }

}

function goBackHub() {
  if (window.MusterSidebar) window.MusterSidebar.goHome();
}

// Uses core/session.js freezeUIOnLogout() and doLogout() directly without shadowing.

function toggleSidebar() {
  if (window.MusterSidebar) window.MusterSidebar.toggle();
}

// STATS LOADING & RENDERING
function loadStats() {
  fetch('/api/logs/stats', {
    headers: { 'Authorization': 'Bearer ' + TOKEN }
  })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      if (data && !data.error) {
        serverStats = data;
        updateSidebarBadges(data);
        renderStatusCards();
      }
    })
    .catch(function () { });
}

function updateSidebarBadges(stats) {
  document.getElementById('badge-overview-count').textContent = stats.totalLogs || 0;
  document.getElementById('badge-admin-count').textContent = stats.adminLogs || 0;
  document.getElementById('badge-teacher-count').textContent = stats.teacherLogs || 0;
  document.getElementById('badge-student-count').textContent = stats.studentLogs || 0;
  document.getElementById('badge-system-count').textContent = stats.systemLogs || 0;
}

function renderStatusCards() {
  var container = document.getElementById('status-cards-container');
  if (!container) return;

  var cards = [];
  if (currentSection === 'overview') {
    cards = [
      { ic: '<re-icon icon="clipboard-list"></re-icon>', cls: 'blue', val: serverStats.totalLogs || 0, lbl: 'Total Audit Logs' },
      { ic: '<re-icon icon="bolt"></re-icon>', cls: 'green', val: serverStats.todayLogs || 0, lbl: 'Actions Logged Today' },
      { ic: '<re-icon icon="users"></re-icon>', cls: 'purple', val: serverStats.activeSessions || 0, lbl: 'Active Online Sessions' },
      { ic: '<re-icon icon="siren"></re-icon>', cls: 'red', val: serverStats.criticalEvents || 0, lbl: 'Critical Security Events' }
    ];
  } else if (currentSection === 'admin') {
    cards = [
      { ic: '<re-icon icon="crown"></re-icon>', cls: 'red', val: serverStats.adminLogs || 0, lbl: 'Total Admin Logs' },
      { ic: '<re-icon icon="lock"></re-icon>', cls: 'amber', val: serverStats.lockedCount || 0, lbl: 'Locked Accounts' },
      { ic: '<re-icon icon="bolt"></re-icon>', cls: 'blue', val: serverStats.todayLogs || 0, lbl: 'Today Activities' },
      { ic: '<re-icon icon="shield"></re-icon>', cls: 'green', val: 'Active', lbl: 'Audit Guard Status' }
    ];
  } else if (currentSection === 'teacher') {
    cards = [
      { ic: '<re-icon icon="teacher"></re-icon>', cls: 'blue', val: serverStats.teacherLogs || 0, lbl: 'Faculty Action Logs' },
      { ic: '<re-icon icon="calendar"></re-icon>', cls: 'green', val: 'Realtime', lbl: 'Attendance Logging' },
      { ic: '<re-icon icon="file-text"></re-icon>', cls: 'purple', val: 'Audited', lbl: 'Exam Submissions' },
      { ic: '<re-icon icon="bolt"></re-icon>', cls: 'amber', val: serverStats.activeSessions || 0, lbl: 'Active Faculty' }
    ];
  } else if (currentSection === 'student') {
    cards = [
      { ic: '<re-icon icon="graduation-cap"></re-icon>', cls: 'green', val: serverStats.studentLogs || 0, lbl: 'Student Logs' },
      { ic: '<re-icon icon="grid"></re-icon>', cls: 'blue', val: 'Aggregated', lbl: 'Daily Attendance' },
      { ic: '<re-icon icon="tree"></re-icon>', cls: 'purple', val: 'Captured', lbl: 'Leave Queries' },
      { ic: '<re-icon icon="users"></re-icon>', cls: 'amber', val: serverStats.activeSessions || 0, lbl: 'Active Students' }
    ];
  } else if (currentSection === 'system') {
    cards = [
      { ic: '<re-icon icon="microchip"></re-icon>', cls: 'purple', val: serverStats.systemLogs || 0, lbl: 'System & Control Logs' },
      { ic: '<re-icon icon="archive"></re-icon>', cls: 'blue', val: 'Encrypted', lbl: 'Log AES-256 Storage' },
      { ic: '<re-icon icon="bullhorn"></re-icon>', cls: 'amber', val: 'Audited', lbl: 'Broadcast History' },
      { ic: '<re-icon icon="siren"></re-icon>', cls: 'red', val: serverStats.criticalEvents || 0, lbl: 'Critical Alerts' }
    ];
  }

  container.innerHTML = cards.map(function (c) {
    return '<div class="stat-card">' +
      '<div class="stat-ic ' + c.cls + '">' + c.ic + '</div>' +
      '<div>' +
        '<div class="stat-val">' + c.val + '</div>' +
        '<div class="stat-lbl">' + c.lbl + '</div>' +
      '</div>' +
    '</div>';
  }).join('');
}

// SECTION SWITCHING
function switchSection(sectionKey) {
  var btn = (typeof event !== 'undefined' && event && event.target && typeof event.target.closest === 'function') ? event.target.closest('button') : document.querySelector('.sb-item[data-section="' + sectionKey + '"]');
  currentSection = sectionKey;
  currentSubType = 'all';

  // Update Sidebar Active state
  document.querySelectorAll('.sb-item').forEach(function (b) {
    b.classList.toggle('act', b.getAttribute('data-section') === sectionKey);
  });

  // Update Topbar metadata
  var meta = SECTION_META[sectionKey] || SECTION_META.overview;
  document.getElementById('page-section-title').innerHTML = meta.title;
  document.getElementById('page-section-desc').textContent = meta.desc;

  // The sign-in security tab has its own list and filters (logs.security.js).
  var onSecurity = sectionKey === 'security';
  document.querySelector('.scroll-wrap').setAttribute('data-view', onSecurity ? 'security' : 'logs');
  document.getElementById('security-pane').hidden = !onSecurity;
  if (onSecurity) {
    window.LogsSecurity.show();
    return;
  }

  // Render Section Status Cards
  renderStatusCards();

  // Render Sub-filter chips
  renderSubfilterChips();

  var errMap = {
    overview: 'Couldn’t load the activity logs. Try again, or reload the page if it keeps happening.',
    admin: 'We couldn’t load the activity logs just now. Check your connection and try again.',
    teacher: 'Loading the activity logs didn’t work. Please try again.',
    student: 'The activity logs weren’t loaded. Please try again in a moment.',
    system: 'Something went wrong while loading the activity logs. Give it another try.'
  };
  var runFetch = function () { return fetchLogs(true, { silentError: true }); };
  (btn && typeof withBtn === 'function' ? withBtn(btn, { busy: 'Loading…', done: 'Loaded' }, runFetch) : runFetch())
    .catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast(errMap[sectionKey] || errMap.overview, 'error', _dbErr);
    });
}

function renderSubfilterChips() {
  var container = document.getElementById('subfilter-chips-container');
  if (!container) return;

  var chips = SECTION_CHIPS[currentSection] || SECTION_CHIPS.overview;
  var _escChip = typeof escapeHtml === 'function' ? escapeHtml : function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); };
  function _renderChipLabel(raw) {
    var m = String(raw || '').match(/^\s*<re-icon icon="([a-z0-9-]+)"><\/re-icon>\s*([\s\S]*)$/i);
    if (m) return '<re-icon icon="' + _escChip(m[1]) + '"></re-icon> ' + _escChip(m[2]);
    return _escChip(raw);
  }
  container.innerHTML = chips.map(function (chip) {
    var isAct = chip.id === currentSubType ? 'act' : '';
    return '<button type="button" class="chip-btn ' + isAct + '" data-subtype="' + _escChip(chip.id) + '">' + _renderChipLabel(chip.label) + '</button>';
  }).join('');
  if (!container.dataset.chipDelegated) {
    container.dataset.chipDelegated = '1';
    container.addEventListener('click', function (ev) {
      var chipBtn = ev.target && ev.target.closest ? ev.target.closest('button[data-subtype]') : null;
      if (chipBtn) setSubType(chipBtn.dataset.subtype, chipBtn);
    });
  }
}

function setSubType(subType, triggerBtn) {
  var btn = triggerBtn || ((typeof event !== 'undefined' && event && event.target && typeof event.target.closest === 'function') ? event.target.closest('button') : null);
  currentSubType = subType;
  renderSubfilterChips();
  var runFetch = function () { return fetchLogs(true, { silentError: true }); };
  (btn && typeof withBtn === 'function' ? withBtn(btn, { busy: 'Filtering…', done: 'Filtered' }, runFetch) : runFetch())
    .catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Something went wrong while loading the activity logs', 'error', _dbErr);
    });
}

// EVENT LISTENERS & FILTERING
function setupEventListeners() {
  // Real-time debounce search
  var searchInput = document.getElementById('filter-search');
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(function () {
        currentSearch = searchInput.value.trim();
        fetchLogs(true);
      }, 350);
    });
  }
}

function onSearchInput() {
  // Handled by event listener debounce
}

function onFilterChange() {
  fromDate = document.getElementById('filter-from-date').value;
  toDate = document.getElementById('filter-to-date').value;
  currentSeverity = document.getElementById('filter-severity').value;
  fetchLogs(true);
}

function refreshCurrentLogs() {
  var btn = (typeof event !== 'undefined' && event && event.target && typeof event.target.closest === 'function') ? event.target.closest('button') : document.querySelector('[onclick*="refreshCurrentLogs"]');
  loadStats();
  var runFetch = function () { return fetchLogs(true, { silentError: true }); };
  (btn && typeof withBtn === 'function' ? withBtn(btn, { busy: 'Refreshing…', done: 'Refreshed' }, runFetch) : runFetch())
    .catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Unable to load the activity logs right now', 'error', _dbErr);
    });
}

// LOG FETCHING & RENDERING
function fetchLogs(reset, opts) {
  if (isLoading) return Promise.resolve();
  isLoading = true;
  var silentError = opts && opts.silentError;

  if (reset) {
    currentCursor = null;
    logsList = [];
    var container = document.getElementById('log-feed-container');
    if (container) {
      container.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.list(6) : '<div style="text-align:center;padding:40px;color:var(--text-muted);">Loading audit trail…</div>';
    }
  }

  var params = new URLSearchParams();
  params.set('limit', '40');

  if (currentSection !== 'overview') {
    params.set('module', currentSection);
  }
  if (currentSubType !== 'all') {
    params.set('subType', currentSubType);
  }
  if (currentSeverity !== 'all') {
    params.set('severity', currentSeverity);
  }
  if (currentSearch) {
    params.set('search', currentSearch);
  }
  if (logsPerson) params.set('person', logsPerson.trackId);
  if (fromDate) params.set('from', fromDate);
  if (toDate) params.set('to', toDate);
  if (currentCursor) params.set('before', currentCursor);

  return fetch('/api/logs?' + params.toString(), {
    headers: { 'Authorization': 'Bearer ' + TOKEN }
  })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      isLoading = false;
      if (data.error) {
        throw new Error(data.error);
      }

      var incoming = data.logs || [];
      if (reset) {
        logsList = incoming;
      } else {
        logsList = logsList.concat(incoming);
      }

      hasMoreLogs = data.hasMore;
      if (incoming.length > 0) {
        currentCursor = incoming[incoming.length - 1].createdAt || incoming[incoming.length - 1].time;
      }

      renderLogsList();

      var loadMoreWrap = document.getElementById('load-more-wrap');
      if (loadMoreWrap) {
        loadMoreWrap.style.display = hasMoreLogs ? 'block' : 'none';
      }
      return data;
    })
    .catch(function (err) {
      isLoading = false;
      if (silentError) throw err;
      if (typeof dbToast === 'function') dbToast('Unable to load the activity logs right now', 'error', err);
    });
}

function loadMoreLogs() {
  if (hasMoreLogs && !isLoading) {
    var btn = document.getElementById('btn-load-more');
    var runFetch = function () { return fetchLogs(false, { silentError: true }); };
    (btn && typeof withBtn === 'function' ? withBtn(btn, { busy: 'Loading…', done: 'Loaded' }, runFetch) : runFetch())
      .catch(function (_dbErr) {
        if (typeof dbToast === 'function') dbToast('We couldn’t load the activity logs just now', 'error', _dbErr);
      });
  }
}

// LOG RENDERING & GROUPING
function renderLogsList() {
  var container = document.getElementById('log-feed-container');
  if (!container) return;

  if (logsList.length === 0) {
    container.innerHTML = '<div class="empty-state">' +
      '<div class="empty-icon"><re-icon icon="inbox"></re-icon></div>' +
      '<div class="empty-title">No Audit Logs Found</div>' +
      '<div style="font-size:12.5px;">No activity records match your active section or filters.</div>' +
    '</div>';
    return;
  }

  // Group logs by Calendar Date
  var groups = {};
  var groupOrder = [];

  logsList.forEach(function (log) {
    var ts = log.time || log.createdAt || new Date().toISOString();
    var dateKey = new Date(ts).toDateString();
    if (!groups[dateKey]) {
      groups[dateKey] = {
        label: formatDateLabel(ts),
        entries: []
      };
      groupOrder.push(dateKey);
    }
    groups[dateKey].entries.push(log);
  });

  var html = '';
  groupOrder.forEach(function (dateKey) {
    var group = groups[dateKey];
    html += '<div class="date-divider">' +
      '<span class="date-badge">' + group.label + '</span>' +
      '<span class="date-line"></span>' +
      '<span class="date-count">' + group.entries.length + ' ' + (group.entries.length === 1 ? 'activity' : 'activities') + '</span>' +
    '</div>';

    html += '<div class="log-list-card">';
    group.entries.forEach(function (log) {
      html += renderLogRow(log);
    });
    html += '</div>';
  });

  container.innerHTML = html;
}

function renderLogRow(log) {
  var role = (log.role || 'system').toLowerCase();
  var subType = log.subType || 'action';
  var severity = log.severity || 'info';
  var userName = log.userName || 'System';
  var userInitial = userName.charAt(0).toUpperCase();

  var avatarBg = ['admin', 'sudo'].includes(role) 
    ? 'linear-gradient(135deg, #dc2626, #b91c1c)' 
    : (role === 'teacher' 
      ? 'linear-gradient(135deg, #1b5e20, #388e3c)' 
      : (role === 'student' 
        ? 'linear-gradient(135deg, #2e7d32, #66bb6a)' 
        : 'linear-gradient(135deg, #7c3aed, #4f46e5)'));
  var timeStr = formatRelativeTime(log.time || log.createdAt);
  var exactTime = new Date(log.time || log.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // Session ID badge
  var sessId = log.sessionId || (log.sessionInfo && log.sessionInfo.sessionId) || '';
  var sessBadge = sessId
    ? '<span class="log-sess-badge" title="User Session ID: ' + escapeHtml(sessId) + '"><re-icon icon="key"></re-icon> ' + escapeHtml(sessId.length > 8 ? sessId.slice(0, 8) + '…' : sessId) + '</span>'
    : '';

  // GPS Location badge
  var loc = log.location || (log.sessionInfo && log.sessionInfo.location) || {};
  var locText = '';
  if (loc.address) {
    locText = loc.address;
  } else if (loc.latitude !== null && loc.latitude !== undefined) {
    locText = Number(loc.latitude).toFixed(4) + ', ' + Number(loc.longitude).toFixed(4);
  }
  var gpsBadge = locText
    ? '<span class="log-gps-badge" title="GPS Location: ' + escapeHtml(locText) + '"><re-icon icon="pin"></re-icon> ' + escapeHtml(locText.length > 28 ? locText.slice(0, 28) + '…' : locText) + '</span>'
    : '';

  // Format rich Page View description
  var pageViewDesc = getPageViewDescription(log);

  var safeLogId = escapeHtml(String(log._id || log.logTrackId || '')).replace(/'/g, '&#39;');
  var safeTrackAttr = escapeHtml(String(log.logTrackId || '')).replace(/'/g, '&#39;');
  var safeRoleClass = String(role || '').replace(/[^a-zA-Z0-9_-]/g, '');
  var safeSevClass = String(severity || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return '<div class="log-row" data-log-id="' + safeLogId + '" onclick="openLogDetail(this.dataset.logId)">' +
    '<div class="log-avatar" style="background:' + avatarBg + ';">' + escapeHtml(userInitial) + '</div>' +
    '<div class="log-content">' +
      '<div class="log-meta-line">' +
        (log.logTrackId ? '<span class="log-track-id" data-track-id="' + safeTrackAttr + '" onclick="copyTrackId(event, this.dataset.trackId)" title="Click to copy tracking ID">' + escapeHtml(log.logTrackId) + '</span>' : '') +
        '<span class="log-username">' + escapeHtml(userName) + '</span>' +
        '<span class="badge-role ' + safeRoleClass + '">' + escapeHtml(String(role || '').toUpperCase()) + '</span>' +
        '<span class="badge-subtype">' + formatSubTypeLabel(subType) + '</span>' +
        '<span class="badge-severity ' + safeSevClass + '">' + escapeHtml(String(severity || '').toUpperCase()) + '</span>' +
        (log.actingWithAdminRights ? '<span style="font-size:10px;font-weight:700;color:#d97706;background:#fef3c7;padding:1px 6px;border-radius:10px;">ADMIN RIGHT</span>' : '') +
        sessBadge +
        gpsBadge +
      '</div>' +
      '<div class="log-action-title">' + escapeHtml(log.action || 'Activity Action') + '</div>' +
      '<div class="log-page-view-desc">' + pageViewDesc + '</div>' +
    '</div>' +
    '<div class="log-right-col">' +
      '<div class="log-time" title="' + escapeHtml(exactTime) + '">' + escapeHtml(timeStr) + '</div>' +
      (log.ip ? '<div class="log-ip-badge">' + escapeHtml(formatDisplayIp(log.ip)) + '</div>' : '') +
    '</div>' +
  '</div>';
}

function formatDisplayIp(rawIp) {
  if (!rawIp) return '';
  var ip = String(rawIp).trim();
  if (ip.startsWith('::ffff:')) ip = ip.substring(7);
  if (ip === '::1' || ip === '0:0:0:0:0:0:0:1' || ip === 'localhost') return '127.0.0.1';
  return ip;
}

// FORMATTING HELPERS
function getPageViewDescription(log) {
  var action = log.action || '';
  var subType = log.subType || '';
  var details = log.details || '';

  // Attendance Class Daily Summary Log (Item 18.1)
  if (log.attendanceClassDaily && Array.isArray(log.attendanceClassDaily.periods) && log.attendanceClassDaily.periods.length > 0) {
    var acd = log.attendanceClassDaily;
    var periodCount = acd.periods.length;
    var latestPeriod = acd.periods[acd.periods.length - 1];
    var pStats = latestPeriod.stats || {};
    var methodStr = latestPeriod.method ? ' via ' + escapeHtml(latestPeriod.method) : '';
    return '<re-icon icon="calendar"></re-icon> Class Attendance for <b>' + escapeHtml(acd.className || acd.classId) + '</b> on ' + escapeHtml(acd.date || '') +
      ': <b>' + Number(periodCount || 0) + ' Period' + (periodCount !== 1 ? 's' : '') + ' Recorded</b>' +
      ' · Last: Period ' + escapeHtml(latestPeriod.periodNumber) + ' (' + Number(pStats.present || 0) + '/' + Number(pStats.total || 0) + ' Present' + methodStr + ')';
  }

  // Session / Login Log Rule:
  // If active: "<user> Logged In at <time> (Active)"
  // If ended: "<user> Logged In at <time> · Logged Out at <time> (<manual/auto>)"
  if (subType === 'session' && log.sessionInfo) {
    var sess = log.sessionInfo;
    var loginTimeStr = sess.loginTime ? new Date(sess.loginTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '';
    if (sess.active) {
      return '<span class="status-dot green"></span> <b>' + escapeHtml(log.userName) + '</b> Logged in at ' + loginTimeStr + ' <span style="color:#16a34a;font-weight:700;">(Currently Active)</span>' + (sess.location?.address ? ' from ' + escapeHtml(sess.location.address) : '');
    } else {
      var logoutTimeStr = sess.logoutTime ? new Date(sess.logoutTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : 'Session Ended';
      var methodStr = sess.logoutMethod ? ' (' + escapeHtml(sess.logoutMethod) + ')' : '';
      return '<span class="status-dot gray"></span> <b>' + escapeHtml(log.userName) + '</b> Logged in at ' + escapeHtml(loginTimeStr) + ' · Logged out at ' + escapeHtml(logoutTimeStr) + methodStr;
    }
  }

  // Legacy Attendance Summary Log
  if (subType === 'attendance' && log.attendanceSummary) {
    var att = log.attendanceSummary;
    var presentCount = (att.periods || []).filter(function (p) { return p.status === 'P'; }).length;
    var totalPeriods = (att.periods || []).length;
    return '<re-icon icon="calendar"></re-icon> Attendance for <b>' + escapeHtml(att.studentName || log.userName) + '</b> on ' + escapeHtml(att.date || '') + ': <b>' + Number(presentCount || 0) + '/' + Number(totalPeriods || 0) + ' Periods Present</b>';
  }

  // Field Edits / Diff Log
  if (subType === 'field-edit' && log.changes) {
    return '<re-icon icon="edit"></re-icon> ' + escapeHtml(details || 'Modified attributes updated with before/after audit tracking');
  }

  // Default fallback
  return escapeHtml(details || action);
}

function formatSubTypeLabel(subType) {
  var map = {
    'session': '<re-icon icon="key"></re-icon> Session',
    'field-edit': '<re-icon icon="edit"></re-icon> Edit',
    'entry-create': '<re-icon icon="plus"></re-icon> Created',
    'entry-delete': '<re-icon icon="trash2"></re-icon> Deleted',
    'attendance': '<re-icon icon="calendar"></re-icon> Attendance',
    'leave': '<re-icon icon="file-text"></re-icon> Leave',
    'bulk-action': '<re-icon icon="package"></re-icon> Bulk',
    'backup': '<re-icon icon="archive"></re-icon> Backup',
    'export': '<re-icon icon="download"></re-icon> Export',
    'broadcast': '<re-icon icon="bullhorn"></re-icon> Broadcast',
    'danger': '<re-icon icon="alert-triangle"></re-icon> Danger',
    'security': '<re-icon icon="lock"></re-icon> Security',
    'action': '<re-icon icon="bolt"></re-icon> Action',
    'page-access': '<re-icon icon="globe"></re-icon> Page View'
  };
  return map[subType] || escapeHtml(subType);
}

function formatDateLabel(isoString) {
  var dStr = todayIST(isoString);
  var curToday = todayIST();
  if (dStr === curToday) return 'Today';
  var parts = curToday.split('-').map(Number);
  var yest = new Date(parts[0], parts[1] - 1, parts[2] - 1);
  var yestStr = todayIST(yest);
  if (dStr === yestStr) return 'Yesterday';
  var d = new Date(isoString);
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
}

function formatRelativeTime(isoString) {
  if (!isoString) return 'Just now';
  var d = new Date(isoString);
  var ts = d.getTime();
  if (isNaN(ts)) return 'Just now';
  var ms = Date.now() - ts;
  var sec = Math.floor(ms / 1000);
  if (sec < 0 || sec < 60) return 'Just now';
  var min = Math.floor(sec / 60);
  if (min < 60) return min + 'm ago';
  var hr = Math.floor(min / 60);
  if (hr < 24) return hr + 'h ago';
  var days = Math.floor(hr / 24);
  return days + 'd ago';
}

function copyTrackId(event, trackId) {
  event.stopPropagation();
  navigator.clipboard.writeText(trackId).then(function () {
    dbToast('Copied ' + trackId + '.', 'info');
  });
}

// LOG DETAIL MODAL
function openLogDetail(idOrTrackId) {
  var modal = document.getElementById('m-log-detail');
  var body = document.getElementById('modal-body-content');
  if (!modal || !body) return;

  body.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.modal(4) : '<div style="text-align:center;padding:40px;color:var(--text-muted);">Loading audit details…</div>';
  modal.style.display = 'flex';
  modal.classList.add('open');

  fetch('/api/logs/detail/' + encodeURIComponent(idOrTrackId), {
    headers: { 'Authorization': 'Bearer ' + TOKEN }
  })
    .then(function (r) { return r.json(); })
    .then(function (log) {
      if (log.error) {
        if (typeof dbToast === 'function') dbToast('The log details weren’t loaded. Give it another try.', 'error');
        body.innerHTML = '<div style="color:var(--danger);padding:20px;">The log details weren’t loaded. Give it another try.</div>';
        return;
      }
      renderModalDetailContent(log);
    })
    .catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Couldn’t load the log details', 'error', _dbErr);
      body.innerHTML = '<div style="color:var(--danger);padding:20px;">The log details weren’t loaded. Give it another try.</div>';
    });
}

function closeDetailModal() {
  var modal = document.getElementById('m-log-detail');
  if (!modal) return;
  modal.classList.remove('open');
  modal.style.display = 'none';
}

function renderModalDetailContent(log) {
  var body = document.getElementById('modal-body-content');
  if (!body) return;

  // Header updates
  document.getElementById('modal-action-title').textContent = log.action || 'Log Activity Detail';
  document.getElementById('modal-track-id').textContent = log.logTrackId || 'TR-LOG-000000';
  document.getElementById('modal-timestamp').textContent = new Date(log.time || log.createdAt).toLocaleString('en-IN', {
    dateStyle: 'full', timeStyle: 'medium'
  });

  var html = '';

  // Actor & Hardware Profile Card
  var modalSessId = log.sessionId || (log.sessionInfo && log.sessionInfo.sessionId) || '';
  html += '<div class="kv-grid">' +
    '<div class="kv-item"><span class="kv-lbl">Actor Name / User</span><span class="kv-val">' + escapeHtml(log.userName || 'System') + ' (' + escapeHtml(String(log.role || 'system').toUpperCase()) + ')</span></div>' +
    '<div class="kv-item"><span class="kv-lbl">Tracking ID</span><span class="kv-val" style="font-family:var(--font-mono);color:var(--gD);">' + escapeHtml(log.trackId || '—') + '</span></div>' +
    '<div class="kv-item"><span class="kv-lbl">IP Address</span><span class="kv-val" style="font-family:var(--font-mono);">' + escapeHtml(formatDisplayIp(log.ip) || '—') + '</span></div>' +
    '<div class="kv-item"><span class="kv-lbl">Severity / Module</span><span class="kv-val">' + escapeHtml(String(log.severity || 'info').toUpperCase()) + ' · ' + escapeHtml(String(log.module || 'general').toUpperCase()) + '</span></div>' +
    '<div class="kv-item" style="grid-column:1/-1;"><span class="kv-lbl">User Session ID</span><span class="kv-val" style="font-family:var(--font-mono);display:inline-flex;align-items:center;gap:8px;">' +
      (modalSessId ? escapeHtml(modalSessId) + ' <button class="copy-pill-btn" data-sess-id="' + escapeHtml(modalSessId) + '" onclick="copySessionId(event, this.dataset.sessId)"><re-icon icon="clipboard-list"></re-icon> Copy</button>' : '—') +
    '</span></div>' +
  '</div>';

  // Session / Geolocation Information
  var modalLoc = log.location || (log.sessionInfo && log.sessionInfo.location) || {};
  var hasLocOrSession = modalSessId || modalLoc.latitude || modalLoc.address || log.sessionInfo;

  if (hasLocOrSession) {
    var sess = log.sessionInfo || {};
    html += '<div style="background:var(--gLt);border:1px solid var(--gLr);border-radius:12px;padding:16px;">' +
      '<div style="font-weight:800;font-size:13.5px;color:var(--gD);margin-bottom:10px;display:flex;align-items:center;gap:6px;">' +
        '<span><re-icon icon="pin"></re-icon></span> Session Geolocation &amp; Security Metrics' +
      '</div>' +
      '<div class="kv-grid" style="background:#ffffff;margin-bottom:10px;">' +
        '<div class="kv-item"><span class="kv-lbl">Device &amp; OS</span><span class="kv-val">' + escapeHtml(sess.deviceType || 'Desktop') + ' · ' + escapeHtml(sess.os || 'Windows') + '</span></div>' +
        '<div class="kv-item"><span class="kv-lbl">Browser &amp; IP</span><span class="kv-val">' + escapeHtml(sess.browser || 'Chrome') + ' · ' + escapeHtml(formatDisplayIp(sess.ip || log.ip) || '127.0.0.1') + '</span></div>' +
        '<div class="kv-item"><span class="kv-lbl">Login Status</span><span class="kv-val">' + (sess.active ? '<span style="color:#16a34a;font-weight:700;"><span class="status-dot green"></span> Active Session</span>' : (sess.logoutTime ? 'Session Ended (' + escapeHtml(sess.logoutMethod || 'manual') + ')' : 'Captured via Gateway')) + '</span></div>' +
        '<div class="kv-item"><span class="kv-lbl">Session ID</span><span class="kv-val" style="font-family:var(--font-mono);font-size:11px;">' + (modalSessId ? escapeHtml(modalSessId.slice(0, 16) + '…') : '—') + '</span></div>' +
      '</div>' +
      (modalLoc.latitude ? (
        '<div style="font-size:12px;color:#0284c7;line-height:1.5;">' +
          '<b>GPS Coordinates:</b> <span style="font-family:var(--font-mono);font-weight:700;">' + Number(modalLoc.latitude).toFixed(6) + ', ' + Number(modalLoc.longitude).toFixed(6) + '</span>' +
          (modalLoc.accuracy ? ' (Accuracy: ±' + Math.round(modalLoc.accuracy) + 'm)' : '') + '<br>' +
          '<b>Resolved Address:</b> ' + escapeHtml(modalLoc.address || 'Address reverse-geocoded successfully') +
        '</div>'
      ) : '<div style="font-size:12px;color:#64748b;">GPS Coordinates: Device location captured via authenticated session.</div>') +
    '</div>';
  }

  // Before/After Field Diff Table (If Field Edit)
  if (log.changes && (log.changes.before || log.changes.after)) {
    html += '<div>' +
      '<div style="font-weight:800;font-size:13.5px;color:var(--text-main);margin-bottom:6px;"><re-icon icon="edit"></re-icon> Modified Attribute Diffs (Before vs After)</div>' +
      renderDiffTable(log.changes.before, log.changes.after) +
    '</div>';
  }

  // Class Daily Attendance Sheet (Item 18.1)
  if (log.attendanceClassDaily && Array.isArray(log.attendanceClassDaily.periods) && log.attendanceClassDaily.periods.length > 0) {
    var acd = log.attendanceClassDaily;
    html += '<div>' +
      '<div style="font-weight:800;font-size:14px;color:var(--text-main);margin-bottom:10px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">' +
        '<div style="display:flex;align-items:center;gap:6px;"><span><re-icon icon="calendar"></re-icon></span> Class Daily Attendance Sheet — <b>' + escapeHtml(acd.className || acd.classId) + '</b> (' + escapeHtml(acd.date || '') + ')</div>' +
        '<span style="background:var(--gLt);color:var(--gD);padding:2px 10px;border-radius:12px;font-size:11.5px;font-weight:700;">' + acd.periods.length + ' Period' + (acd.periods.length !== 1 ? 's' : '') + ' Recorded</span>' +
      '</div>' +
      '<div class="att-daily-container">' +
        acd.periods.map(function (p) {
          var pStats = p.stats || {};
          var records = Array.isArray(p.records) ? p.records : [];
          var history = Array.isArray(p.history) ? p.history : [];
          var pTime = p.markedAt ? new Date(p.markedAt).toLocaleTimeString('en-IN') : '';

          return '<div class="att-period-card">' +
            '<div class="att-period-header">' +
              '<div class="att-period-title">' +
                '<span>Period ' + p.periodNumber + '</span>' +
                '<span style="font-weight:600;font-size:12px;color:var(--tmu);">' + escapeHtml(p.subjectName || p.subjectTrackId || '') + '</span>' +
                '<span class="att-method-badge">' + escapeHtml(p.method || 'Manual') + '</span>' +
              '</div>' +
              '<div class="att-stats-summary">' +
                '<span style="color:#16a34a;"><re-icon icon="check-circle"></re-icon> ' + (pStats.present || 0) + ' Present</span> · ' +
                '<span style="color:#dc2626;"><re-icon icon="x-circle"></re-icon> ' + (pStats.absent || 0) + ' Absent</span>' +
                (pStats.od ? ' · <span style="color:#d97706;"><re-icon icon="bolt"></re-icon> ' + pStats.od + ' OD</span>' : '') +
              '</div>' +
            '</div>' +
            '<div class="att-meta-grid">' +
              '<div><strong>Staff:</strong> ' + escapeHtml(p.teacherName || 'Teacher') + '</div>' +
              '<div><strong>Staff Session ID:</strong> <span style="font-family:var(--font-mono);font-size:11px;">' + (p.teacherSessionId ? escapeHtml(p.teacherSessionId.slice(0, 10) + '…') : '—') + '</span> ' +
                (p.teacherSessionId ? '<button class="copy-pill-btn" data-sess-id="' + escapeHtml(p.teacherSessionId) + '" onclick="copySessionId(event, this.dataset.sessId)"><re-icon icon="clipboard-list"></re-icon></button>' : '') + '</div>' +
              '<div><strong>Marked At:</strong> ' + (pTime || '—') + '</div>' +
              (p.topic ? '<div><strong>Topic:</strong> ' + escapeHtml(p.topic) + '</div>' : '') +
            '</div>' +
            '<div style="font-size:11.5px;font-weight:700;color:var(--td);margin-bottom:6px;">Student Register Numbers &amp; Status (' + records.length + ' Students):</div>' +
            '<div class="stu-reg-chips-wrap">' +
              records.map(function (r) {
                var st = (r.status || 'P').toUpperCase();
                var cls = (st === 'P' || st === 'PRESENT') ? 'present' : ((st === 'OD' || st === 'ON DUTY') ? 'od' : 'absent');
                return '<div class="stu-reg-chip ' + cls + '" title="' + escapeHtml(r.name || '') + ' (' + escapeHtml(st) + ')">' +
                  '<span>' + escapeHtml(r.regNo || r.studentTrackId) + '</span>' +
                  '<span style="opacity:0.8;font-size:9.5px;">[' + escapeHtml(st) + ']</span>' +
                '</div>';
              }).join('') +
            '</div>' +
            (history.length > 0 ? (
              '<div class="att-history-box">' +
                '<b>Audit Trail:</b> ' + history.map(function (h) {
                  var hTime = h.changedAt ? new Date(h.changedAt).toLocaleTimeString('en-IN') : '';
                  return escapeHtml(h.summary || h.action) + ' (' + hTime + ')';
                }).join(' · ') +
              '</div>'
            ) : '') +
          '</div>';
        }).join('') +
      '</div>' +
    '</div>';
  }

  // Legacy Student Daily Attendance Summary View
  var hasMarkedAttendance = false;
  var markedPeriods = [];
  if (!log.attendanceClassDaily && log.attendanceSummary && Array.isArray(log.attendanceSummary.periods) && log.attendanceSummary.periods.length > 0) {
    markedPeriods = log.attendanceSummary.periods.filter(function (p) {
      return p && p.status && p.status !== '—' && p.status !== '-' && String(p.status).trim() !== '';
    });
    hasMarkedAttendance = markedPeriods.length > 0;
  }

  if (hasMarkedAttendance) {
    var att = log.attendanceSummary;
    html += '<div>' +
      '<div style="font-weight:800;font-size:13.5px;color:var(--text-main);margin-bottom:8px;display:flex;align-items:center;gap:6px;">' +
        '<span><re-icon icon="calendar"></re-icon></span> Student Daily Attendance Periods Sheet' +
        (att.date ? ' <span style="font-size:12px;color:var(--text-muted);font-weight:500;">(' + escapeHtml(att.date) + ')</span>' : '') +
      '</div>' +
      '<div class="periods-badge-wrap" style="display:flex;flex-wrap:wrap;gap:8px;">' +
        markedPeriods.map(function (p) {
          var pNum = p.periodNumber !== undefined ? p.periodNumber : (p.period !== undefined ? p.period : 1);
          var status = (p.status || 'P').toUpperCase();
          var subj = p.subjectName || p.subjectCode || '';
          var isPresent = status === 'P' || status === 'PRESENT';
          var isAbsent = status === 'A' || status === 'ABSENT';
          var isOD = status === 'OD' || status === 'ON DUTY';
          
          var badgeBg = isPresent ? '#e8f5e9' : (isAbsent ? '#fee2e2' : (isOD ? '#fef3c7' : '#f1f5f9'));
          var badgeBorder = isPresent ? '#a5d6a7' : (isAbsent ? '#fca5a5' : (isOD ? '#fde68a' : '#cbd5e1'));
          var badgeColor = isPresent ? '#1b5e20' : (isAbsent ? '#b91c1c' : (isOD ? '#b45309' : '#475569'));

          return '<div class="period-pill" style="background:' + badgeBg + ';border:1px solid ' + badgeBorder + ';color:' + badgeColor + ';padding:6px 12px;border-radius:8px;font-size:12px;display:inline-flex;align-items:center;gap:6px;">' +
            '<span style="font-weight:600;">Period ' + pNum + ':</span>' +
            '<b style="font-weight:800;">' + escapeHtml(status) + '</b>' +
            (subj ? '<span style="opacity:0.8;font-size:11px;">(' + escapeHtml(subj) + ')</span>' : '') +
          '</div>';
        }).join('') +
      '</div>' +
    '</div>';
  }

  // Raw Event Details
  if (log.details) {
    html += '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px;">' +
      '<div style="font-size:11px;font-weight:700;color:var(--text-muted);text-transform:uppercase;margin-bottom:4px;">Log Details Message</div>' +
      '<div style="font-size:13px;color:var(--text-main);line-height:1.4;">' + escapeHtml(log.details) + '</div>' +
    '</div>';
  }

  body.innerHTML = html;
}

function renderDiffTable(before, after) {
  before = before || {};
  after = after || {};

  var allKeys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  var ignoredKeys = ['_id', '__v', 'password', 'passwordHistory', 'createdAt', 'updatedAt', 'history'];
  var diffKeys = allKeys.filter(function (k) {
    return !ignoredKeys.includes(k) && JSON.stringify(before[k]) !== JSON.stringify(after[k]);
  });

  if (diffKeys.length === 0) {
    return '<div style="font-size:12.5px;color:var(--text-muted);padding:8px;">No field-level differences recorded for this entry.</div>';
  }

  var html = '<table class="diff-table">' +
    '<thead>' +
      '<tr><th style="width:25%;">Field Attribute</th><th style="width:37.5%;">Previous Value</th><th style="width:37.5%;">Updated Value</th></tr>' +
    '</thead>' +
    '<tbody>';

  diffKeys.forEach(function (k) {
    var oldVal = before[k] !== undefined ? JSON.stringify(before[k]) : '—';
    var newVal = after[k] !== undefined ? JSON.stringify(after[k]) : '—';
    html += '<tr>' +
      '<td><b style="font-family:var(--font-mono);color:#475569;">' + escapeHtml(k) + '</b></td>' +
      '<td class="diff-old">' + escapeHtml(oldVal) + '</td>' +
      '<td class="diff-new">' + escapeHtml(newVal) + '</td>' +
    '</tr>';
  });

  html += '</tbody></table>';
  return html;
}

// CSV EXPORT
function exportFilteredCSV() {
  var btn = (typeof event !== 'undefined' && event && event.target && typeof event.target.closest === 'function') ? event.target.closest('button') : document.querySelector('[onclick*="exportFilteredCSV"]');
  if (!window.MusterExport || typeof window.MusterExport.trigger !== 'function') {
    if (typeof dbToast === 'function') dbToast('Export authorization service is unavailable.', 'error');
    return;
  }
  window.MusterExport.trigger({
    button: btn,
    reportType: 'audit-logs',
    format: 'xlsx',
    sourcePortal: 'logs',
    sourcePage: window.location.pathname,
    title: 'Audit Logs (' + currentSection + ')',
    filters: { module: currentSection, subType: currentSubType, severity: currentSeverity, search: currentSearch },
    dateRange: { start: fromDate, end: toDate },
    options: { module: currentSection, subType: currentSubType, severity: currentSeverity, search: currentSearch, from: fromDate, to: toDate }
  }).catch(function (_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t export the logs', 'error', _dbErr);
  });
}

// CLEAR LOGS (ADMIN ONLY MODAL FLOW)
function openClearLogsModal() {
  var modal = document.getElementById('m-clear-logs');
  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('open');
  }
}

function closeClearLogsModal() {
  var modal = document.getElementById('m-clear-logs');
  if (modal) {
    modal.classList.remove('open');
    modal.style.display = 'none';
  }
}

document.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape') return;
  var clearModal = document.getElementById('m-clear-logs');
  if (clearModal && clearModal.classList.contains('open')) {
    closeClearLogsModal();
    return;
  }
  var detailModal = document.getElementById('m-log-detail');
  if (detailModal && detailModal.classList.contains('open')) {
    closeDetailModal();
  }
});

function confirmClearLogs() {
  var btn = document.getElementById('btn-confirm-clear-logs');
  withBtn(btn, {
    busy: 'Deleting…',
    done: 'Deleted',
    doneMs: 700,
    onDone: function () { closeClearLogsModal(); }
  }, function () {
    return fetch('/api/logs/all', {
      method: 'DELETE',
      headers: { 'Authorization': 'Bearer ' + TOKEN }
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data.deleted) {
          loadStats();
          fetchLogs(true);
        }
        return data;
      });
  }).catch(function (_dbErr) {
    closeClearLogsModal();
    if (typeof dbToast === 'function') dbToast('Couldn’t clear the logs', 'error', _dbErr);
  });
}

// Unified toast helper: always routes to dbToast
function showToast(msg, type) {
  if (typeof window.dbToast === 'function') window.dbToast(msg, type || 'info');
}

function copySessionId(e, sessId) {
  if (e) e.stopPropagation();
  if (!sessId) return;
  if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(sessId).then(function () {
      dbToast('Session ID copied to clipboard.', 'success');
    }).catch(function () {
      if (typeof showPrompt === 'function') {
        showPrompt('Press Ctrl+C to copy Session ID:', sessId, 'Copy Session ID');
      }
    });
  } else {
    if (typeof showPrompt === 'function') {
      showPrompt('Press Ctrl+C to copy Session ID:', sessId, 'Copy Session ID');
    }
  }
}

/* Global escapeHtml is provided by js/core/session.js (loaded before logs.page.js). */
