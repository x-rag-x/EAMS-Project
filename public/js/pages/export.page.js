// ══ EXPORT CENTER PAGE ══════════════════════════════════════════════════

// ─── STATE ───
var currentUser = null;
var currentFilters = {
  search: '',
  reportType: '',
  department: '',
  year: '',
  section: '',
  subject: '',
  dateFrom: '',
  dateTo: ''
};
var savedTemplates = [];
var exportHistory = [];
var historyPage = 1;
var historyTotal = 0;
var historyLimit = 15;
var filterOptions = { departments: [], years: [], sections: [], subjects: [], students: [] };
var activeConfig = null;

// ─── INIT
document.addEventListener('DOMContentLoaded', async function () {
  currentUser = getUser();
  if (!currentUser) return;

  setupUserProfile();
  updateTopDate();
  setInterval(updateTopDate, 30000);

  attachEventListeners();
  setupDateRangeButtons();

  var urlParams = window.MusterRoute.legacyParams();
  var exportType = urlParams.get('type');
  var initialTab = urlParams.get('tab') || 'dash';
  if (exportType === 'timetable') {
    applyTimetableExportLock();
  } else if (window.PageRoutes) {
    window.PageRoutes.start(); // URL plan 7f: /export/timetable
  } else {
    nav(initialTab);
  }

  if (window._currentPage !== 'authorize') {
    await Promise.allSettled([
      buildFilterOptions(),
      loadDashboard(),
      loadTemplates(),
      loadHistory(1)
    ]);
  }
});

function applyTimetableExportLock() {
  document.title = 'Muster – Timetable Export Center';
  window.isTimetableScoped = true;

  // Hide non-TT sidebar items
  var nonTTTabs = ['student', 'subject', 'dept', 'bulk'];
  document.querySelectorAll('.sb .sb-item').forEach(function (btn) {
    var page = btn.getAttribute('data-page');
    if (nonTTTabs.indexOf(page) !== -1) {
      btn.style.display = 'none';
    }
  });

  // Add restricted mode banner above main content
  var mainContent = document.querySelector('.main-content');
  if (mainContent && !document.getElementById('tt-export-restricted-banner')) {
    var banner = document.createElement('div');
    banner.id = 'tt-export-restricted-banner';
    banner.style.cssText = 'background:rgba(37,99,235,0.08);border:1.5px solid rgba(37,99,235,0.3);border-radius:12px;padding:12px 18px;margin-bottom:18px;display:flex;align-items:center;gap:12px;color:var(--td);';
    banner.innerHTML = '<span style="font-size:20px;"><re-icon icon="info-circle"></re-icon></span><div><div style="font-weight:700;font-size:13px;color:#1e40af;">Showing Timetable Export Tools (Restricted Mode)</div><div style="font-size:11.5px;color:var(--tmu);margin-top:2px;">Navigation is locked to Class and Faculty timetable schedules and term archiving.</div></div>';
    mainContent.insertBefore(banner, mainContent.firstChild);
  }

  // Set page to class reports
  nav('class');
}

// ─── USER PROFILE (SIDEBAR & TOPBAR) ─
function setupUserProfile() {
  if (!currentUser) return;
  var name = currentUser.fullName || currentUser.userName || currentUser.name || 'User';
  var role = (currentUser.role || 'user').toUpperCase();
  var avLetter = name.charAt(0).toUpperCase();

  // Sidebar User Profile
  var sbName = document.getElementById('sb-name');
  var sbRole = document.getElementById('sb-role');
  var sbAv = document.getElementById('sb-av');
  if (sbName) sbName.textContent = name;
  if (sbRole) sbRole.textContent = role;
  if (sbAv) sbAv.textContent = avLetter;

  // Topbar Profile
  var topName = document.getElementById('topbar-name');
  var topRole = document.getElementById('topbar-role');
  var topAv = document.getElementById('topbar-av');
  if (topName) topName.textContent = name;
  if (topRole) topRole.textContent = role + ' Portal';
  if (topAv) topAv.textContent = avLetter;
}

// ─── SIDEBAR TOGGLE & TREE NAVIGATION
function toggleExportSidebar() {
  if (window.MusterSidebar) window.MusterSidebar.toggle();
}
window.toggleExportSidebar = toggleExportSidebar;
window.toggleAdminSidebar = toggleExportSidebar;

// ─── TAB NAVIGATION (Matching admin.html) ──
var PAGE_NAMES = ['dash', 'student', 'class', 'subject', 'teacher', 'dept', 'bulk', 'tt', 'scheduled', 'templates', 'history', 'authorize'];

function nav(pageName) {
  if (window.isTimetableScoped) {
    var allowedTabs = ['class', 'teacher', 'tt', 'scheduled', 'templates', 'history', 'authorize'];
    if (allowedTabs.indexOf(pageName) === -1) {
      pageName = 'tt';
    }
  }
  if (PAGE_NAMES.indexOf(pageName) === -1) pageName = 'dash';
  window._currentPage = pageName;

  if (pageName !== 'authorize' && window.history && window.history.replaceState) {
    var url = window.MusterRoute.legacyUrl();
    url.searchParams.set('tab', pageName);
    window.MusterRouter.legacy(url); // URL plan 7e-7f: a tab change is a new history entry
  }

  // Switch active page
  document.querySelectorAll('.main-content .pg').forEach(function (el) {
    el.classList.remove('act');
  });
  var targetPage = document.getElementById('pg-' + pageName);
  if (targetPage) targetPage.classList.add('act');

  // Trigger timetable initialization if navigating to tt tab
  if (pageName === 'tt' && typeof initTTExportTab === 'function') {
    initTTExportTab();
  }

  // Switch active sidebar item
  document.querySelectorAll('.sb .sb-item').forEach(function (item) {
    item.classList.remove('act');
  });
  var activeItem = document.querySelector('.sb .sb-item[data-page="' + pageName + '"]');
  if (activeItem) activeItem.classList.add('act');

  // Scroll to top of main content
  var mc = document.querySelector('.mc') || window;
  if (mc.scrollTo) {
    mc.scrollTo({ top: 0, behavior: 'smooth' });
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // On mobile, close sidebar after clicking
  if (window.innerWidth <= 768 && window.MusterSidebar) window.MusterSidebar.closeDrawer();

  // Tab specific initializers
  if (pageName === 'dash') {
    loadDashboard();
  } else if (pageName === 'templates') {
    loadTemplates();
  } else if (pageName === 'history') {
    loadHistory(1);
  } else if (pageName === 'authorize') {
    runExportAuthorizeFlow();
  }
}
window.nav = nav;

var _authzInFlight = false;
async function runExportAuthorizeFlow() {
  if (_authzInFlight) return;
  _authzInFlight = true;

  var params = new URLSearchParams(window.location.search || '');
  var trackId = (params.get('trackId') || '').trim();
  var code = (params.get('code') || '').trim().toUpperCase();

  var cardEl = document.getElementById('authz-card');
  var badgeEl = document.getElementById('authz-status-badge');
  var statusTextEl = document.getElementById('authz-status-text');
  var trackEl = document.getElementById('authz-track-id');
  var titleEl = document.getElementById('authz-title');
  var subEl = document.getElementById('authz-subtitle');
  var detailsEl = document.getElementById('authz-details');
  var dlBtn = document.getElementById('authz-download-btn');
  var orbEl = document.getElementById('authz-orb');
  var orbGlyphEl = document.getElementById('authz-orb-glyph');
  var barEl = document.getElementById('authz-progress-bar');
  var pctEl = document.getElementById('authz-progress-pct');
  var progLabelEl = document.getElementById('authz-progress-label');

  function setAuthzBadge(state, label) {
    if (badgeEl) {
      badgeEl.classList.remove('is-verifying', 'is-done', 'is-err');
      badgeEl.classList.add('is-' + state);
    }
    if (statusTextEl) statusTextEl.textContent = label;
    else if (badgeEl) badgeEl.textContent = label;
  }

  function setAuthzStep(stepNum, state) {
    var el = document.querySelector('#authz-steps [data-authz-step="' + stepNum + '"]');
    if (!el) return;
    el.classList.remove('is-active', 'is-done', 'is-err');
    if (state) el.classList.add('is-' + state);
    var dot = el.querySelector('.authz-step-dot');
    if (dot) dot.textContent = state === 'done' ? '✓' : (state === 'err' ? '✕' : '');
  }

  function setAuthzProgress(pct, label) {
    if (barEl) barEl.style.width = pct + '%';
    if (pctEl) pctEl.textContent = pct + '%';
    if (progLabelEl && label) progLabelEl.textContent = label;
  }

  if (trackEl) trackEl.textContent = trackId || 'MISSING-TRACK-ID';

  if (!trackId || !code || code.length !== 8) {
    if (cardEl) cardEl.classList.add('is-err');
    if (orbEl) orbEl.classList.add('is-err');
    if (orbGlyphEl) orbGlyphEl.textContent = '✕';
    setAuthzStep(1, 'err');
    setAuthzProgress(100, 'Invalid Token');
    setAuthzBadge('err', 'Invalid Token');
    if (titleEl) titleEl.textContent = 'Authorization Failed';
    if (subEl) subEl.textContent = 'Missing or malformed Track ID / 8-character access code.';
    if (detailsEl) detailsEl.textContent = 'No export was generated. Please initiate exports from an authorized button.';
    _authzInFlight = false;
    return;
  }

  try {
    var authToken = (typeof getToken === 'function' ? getToken() : null) || localStorage.getItem('eams_token') || localStorage.getItem('token');
    var fetchPromise = fetch('/api/export/authorize-download', {
      method: 'POST',
      credentials: 'include',
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        authToken ? { 'Authorization': 'Bearer ' + authToken } : {}
      ),
      body: JSON.stringify({ trackId: trackId, code: code })
    }).then(async function (rawRes) {
      var json = await rawRes.json().catch(function () { return {}; });
      return { ok: rawRes.ok, json: json };
    });

    // Smooth staged verification animation
    var stageTimers = [
      setTimeout(function () { setAuthzStep(1, 'done'); setAuthzStep(2, 'active'); setAuthzProgress(34, 'Checking Role & Scope…'); }, 750),
      setTimeout(function () { setAuthzStep(2, 'done'); setAuthzStep(3, 'active'); setAuthzProgress(62, 'Stamping Track ID & Building File…'); }, 1700)
    ];
    var minDelayPromise = new Promise(function (resolve) { setTimeout(resolve, 2100); });
    var settled = await Promise.all([fetchPromise, minDelayPromise]);
    stageTimers.forEach(clearTimeout);

    var rawResult = settled[0];
    var res = rawResult.json;

    if (rawResult.ok && res && res.ok && res.data && res.data.allowed) {
      var info = res.data;
      var resolvedTrackId = info.trackId || trackId;
      if (trackEl) trackEl.textContent = resolvedTrackId;
      setAuthzStep(1, 'done');
      setAuthzStep(2, 'done');

      var clientBlob = null;
      var finalFileName = info.fileName || (resolvedTrackId + '.' + (info.format || 'pdf'));
      var emailedFlag = Boolean(info.emailed);

      if (info.clientRender && info.renderPayload && window.TimetableExport) {
        setAuthzStep(3, 'active');
        setAuthzProgress(74, 'Building Document (' + resolvedTrackId + ')…');
        if (detailsEl) detailsEl.textContent = 'Generating ' + String(info.format || 'xlsx').toUpperCase() + ' stamped with Track ID ' + resolvedTrackId + '…';

        var rp = info.renderPayload;
        var rendered = null;
        if (info.clientRender === 'timetable') {
          rendered = await window.TimetableExport.exportTimetable({
            skipAuthPipeline: true,
            renderOnly: true,
            trackId: resolvedTrackId,
            copy: rp.copy,
            format: rp.format,
            filename: rp.filename || '',
            showCombined: rp.showCombined !== false,
            data: rp.data || {},
            settings: rp.settings || {}
          });
        } else if (info.clientRender === 'timetable-bulk') {
          rendered = await window.TimetableExport.exportBulkTimetable({
            skipAuthPipeline: true,
            renderOnly: true,
            trackId: resolvedTrackId,
            bulkType: rp.bulkType,
            copy: rp.copy,
            format: rp.format,
            title: rp.title || '',
            department: rp.department || '',
            sheetName: rp.sheetName || '',
            filename: rp.filename || '',
            items: rp.items || [],
            classItems: rp.classItems || [],
            facultyItems: rp.facultyItems || [],
            sharedMeta: rp.sharedMeta || null,
            settings: rp.settings || {}
          });
        }

        if (!rendered || !rendered.blob) {
          throw new Error('Could not build timetable document on the export page.');
        }
        clientBlob = rendered.blob;
        finalFileName = rendered.fileName || finalFileName;
        setAuthzStep(3, 'done');
        setAuthzStep(4, 'active');
        setAuthzProgress(90, 'Archiving & Emailing Tracked Copy…');

        // Cache and email the final stamped artifact so History & Email have the real Track ID
        try {
          if (window.MusterExport && typeof window.MusterExport.blobToBase64 === 'function') {
            var b64 = await window.MusterExport.blobToBase64(clientBlob);
            var cacheRes = await fetch('/api/export/cache/' + encodeURIComponent(resolvedTrackId), {
              method: 'POST',
              credentials: 'include',
              headers: Object.assign(
                { 'Content-Type': 'application/json' },
                authToken ? { 'Authorization': 'Bearer ' + authToken } : {}
              ),
              body: JSON.stringify({
                base64: b64,
                fileName: finalFileName,
                mimeType: rendered.mimeType || '',
                recordCount: rp.recordCount || 0
              })
            });
            var cacheJson = await cacheRes.json().catch(function () { return {}; });
            if (cacheRes.ok && cacheJson && cacheJson.data) {
              emailedFlag = Boolean(cacheJson.data.emailed);
            }
          }
        } catch (_) {}
      }

      if (cardEl) cardEl.classList.add('is-done');
      if (orbEl) orbEl.classList.add('is-done');
      if (orbGlyphEl) orbGlyphEl.textContent = '✓';
      setAuthzStep(1, 'done'); setAuthzStep(2, 'done'); setAuthzStep(3, 'done'); setAuthzStep(4, 'done');
      setAuthzProgress(100, 'Completed');
      setAuthzBadge('done', 'Authorized & Prepared');

      if (titleEl) titleEl.textContent = 'Export Ready: ' + finalFileName;
      if (subEl) {
        subEl.textContent = emailedFlag
          ? 'Your document has been stamped with ' + resolvedTrackId + ', downloaded, and emailed to your verified address.'
          : 'Your document has been stamped with ' + resolvedTrackId + ' and downloaded.';
      }
      if (detailsEl) {
        detailsEl.textContent = '';
        var rows = [
          ['Track ID: ', resolvedTrackId],
          ['File Name: ', finalFileName],
          ['Format: ', String(info.format || '').toUpperCase()],
          ['Email Status: ', emailedFlag ? 'Sent with attachment' : 'Not emailed']
        ];
        rows.forEach(function (pair) {
          var rowDiv = document.createElement('div');
          var strong = document.createElement('strong');
          strong.textContent = pair[0];
          rowDiv.appendChild(strong);
          rowDiv.appendChild(document.createTextNode(pair[1]));
          detailsEl.appendChild(rowDiv);
        });
      }

      var downloadUrl = info.downloadUrl || ('/api/export/download/' + encodeURIComponent(resolvedTrackId));
      var downloadedOk = false;
      try {
        var blob = clientBlob;
        if (!blob) {
          var fileRes = await fetch(downloadUrl, {
            credentials: 'include',
            headers: authToken ? { 'Authorization': 'Bearer ' + authToken } : {}
          });
          if (fileRes.ok) blob = await fileRes.blob();
        }
        if (blob) {
          var blobUrl = URL.createObjectURL(blob);
          if (dlBtn) {
            dlBtn.href = blobUrl;
            dlBtn.download = finalFileName;
            dlBtn.style.display = 'inline-flex';
          }
          var a = document.createElement('a');
          a.href = blobUrl;
          a.download = finalFileName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          downloadedOk = true;
        }
      } catch (_dlErr) { /* fallback link remains visible */ }

      if (downloadedOk) {
        var okMsg = 'Downloaded ' + finalFileName + (emailedFlag ? ' & emailed!' : '');
        if (typeof window.dbToast === 'function') {
          window.dbToast(okMsg, 'success');
        } else if (typeof showToast === 'function') {
          showToast(okMsg, 'success');
        }
      }

      if (typeof loadHistory === 'function') loadHistory(1);
    } else {
      var denyErr = new Error((res && res.error) || 'Authorization denied');
      denyErr.details = (res && res.details) || {};
      throw denyErr;
    }
  } catch (err) {
    var details = (err && err.details) || (err && err.data && err.data.details) || {};
    var forceLogout = !!(details && details.forceLogout);
    if (cardEl) cardEl.classList.add('is-err');
    if (orbEl) orbEl.classList.add('is-err');
    if (orbGlyphEl) orbGlyphEl.textContent = '✕';
    setAuthzStep(2, 'err');
    setAuthzProgress(100, forceLogout ? 'Account Restricted' : 'Access Denied');
    setAuthzBadge('err', forceLogout ? 'Account Restricted' : 'Access Denied');
    if (titleEl) titleEl.textContent = forceLogout ? 'Unauthorized Export — Account Restricted' : 'Export Authorization Denied';
    if (subEl) subEl.textContent = (err && err.message) || 'You do not have permission to export or download this document.';
    if (detailsEl) {
      detailsEl.textContent = forceLogout
        ? 'Your account has been restricted for security review and your session is being signed out.'
        : 'This 8-character token is invalid, expired, or already used.';
    }

    if (forceLogout) {
      try {
        localStorage.removeItem('eams_token');
        localStorage.removeItem('token');
        localStorage.removeItem('eams_user');
        localStorage.removeItem('user');
        sessionStorage.clear();
      } catch (_e) {}
      setTimeout(function () {
        window.location.replace('/login?reason=restricted');
      }, 1500);
    }
  } finally {
    _authzInFlight = false;
  }
}

function updateTopDate() {
  var el = document.getElementById('tdt-label');
  if (!el) return;
  var now = new Date();
  var opts = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' };
  el.textContent = now.toLocaleString('en-IN', opts);
}

// ─── NAVIGATION ──
function goHome() {
  if (window.MusterSidebar) window.MusterSidebar.goHome();
}
window.goHome = goHome;

function openUserProfile() {
  if (window.MusterSidebar) window.MusterSidebar.openProfile();
}
window.openUserProfile = openUserProfile;

// ─── EVENT LISTENERS ─
function attachEventListeners() {
  // Search input with instant card filtering
  var searchInput = document.getElementById('export-search');
  if (searchInput) {
    searchInput.addEventListener('input', function (e) {
      clearTimeout(this._debounce);
      this._debounce = setTimeout(function () {
        currentFilters.search = e.target.value.trim();
        filterReportCards();
      }, 200);
    });
  }

  // Report type filter
  var typeFilter = document.getElementById('filter-type');
  if (typeFilter) {
    typeFilter.addEventListener('change', function () {
      currentFilters.reportType = this.value;
      filterReportCards();
      historyPage = 1;
      loadHistory(1);
    });
  }

  // Date range filters
  var dateFrom = document.getElementById('filter-date-from');
  var dateTo = document.getElementById('filter-date-to');
  if (dateFrom) {
    dateFrom.addEventListener('change', function () {
      currentFilters.dateFrom = this.value;
      historyPage = 1;
      loadHistory(1);
    });
  }
  if (dateTo) {
    dateTo.addEventListener('change', function () {
      currentFilters.dateTo = this.value;
      historyPage = 1;
      loadHistory(1);
    });
  }

  // Scope filters
  var deptSelect = document.getElementById('filter-department');
  if (deptSelect) {
    deptSelect.addEventListener('change', function () {
      currentFilters.department = this.value;
      historyPage = 1;
      loadHistory(1);
    });
  }

  var yearSelect = document.getElementById('filter-year');
  if (yearSelect) {
    yearSelect.addEventListener('change', function () {
      currentFilters.year = this.value;
      historyPage = 1;
      loadHistory(1);
    });
  }

  var sectionSelect = document.getElementById('filter-section');
  if (sectionSelect) {
    sectionSelect.addEventListener('change', function () {
      currentFilters.section = this.value;
      historyPage = 1;
      loadHistory(1);
    });
  }

  var subjectSelect = document.getElementById('filter-subject');
  if (subjectSelect) {
    subjectSelect.addEventListener('change', function () {
      currentFilters.subject = this.value;
      historyPage = 1;
      loadHistory(1);
    });
  }

  // Clear filters button
  var clearBtn = document.getElementById('btn-clear-filters');
  if (clearBtn) {
    clearBtn.addEventListener('click', clearFilters);
  }

  // History Pagination
  var prevBtn = document.getElementById('btn-history-prev');
  var nextBtn = document.getElementById('btn-history-next');
  if (prevBtn) {
    prevBtn.addEventListener('click', function () {
      if (historyPage > 1) loadHistory(historyPage - 1);
    });
  }
  if (nextBtn) {
    nextBtn.addEventListener('click', function () {
      var totalPages = Math.ceil(historyTotal / historyLimit);
      if (historyPage < totalPages) loadHistory(historyPage + 1);
    });
  }
}

// ─── FILTER REPORT CARDS ON PAGE ─
function filterReportCards() {
  var searchTerm = (currentFilters.search || '').toLowerCase().trim();

  // If on dashboard and search term is provided, populate search-results-grid
  var searchResultsSection = document.getElementById('dashboard-search-results');
  var searchResultsGrid = document.getElementById('search-results-grid');
  var searchCountEl = document.getElementById('search-results-count');

  if (searchResultsSection && searchResultsGrid) {
    if (searchTerm) {
      // Find all report cards across all module pages
      var allCards = document.querySelectorAll('.main-content .pg:not(#pg-dash) .ec-report-card[data-report]');
      var matches = [];
      allCards.forEach(function (card) {
        var reportType = (card.getAttribute('data-report') || '').toLowerCase();
        var title = (card.querySelector('.report-name')?.textContent || '').toLowerCase();
        var desc = (card.querySelector('.report-desc')?.textContent || '').toLowerCase();

        if (reportType.includes(searchTerm) || title.includes(searchTerm) || desc.includes(searchTerm)) {
          matches.push(card.cloneNode(true));
        }
      });

      searchResultsGrid.innerHTML = '';
      if (matches.length > 0) {
        matches.forEach(function (clone) {
          var report = clone.getAttribute('data-report');
          clone.onclick = function () { openReportConfig(report); };
          var genBtn = clone.querySelector('.btn-generate');
          if (genBtn) {
            genBtn.onclick = function (e) {
              e.stopPropagation();
              openReportConfig(report);
            };
          }
          searchResultsGrid.appendChild(clone);
        });
        if (searchCountEl) searchCountEl.textContent = matches.length + ' matching report' + (matches.length > 1 ? 's' : '') + ' found';
      } else {
        searchResultsGrid.innerHTML = '<div class="ec-empty-state" style="grid-column:1/-1;">No reports found matching "' + escHtml(searchTerm) + '". Try searching "defaulter", "student", "class", "register", or "teacher".</div>';
        if (searchCountEl) searchCountEl.textContent = '0 matching reports';
      }
      searchResultsSection.style.display = 'block';
    } else {
      searchResultsSection.style.display = 'none';
      searchResultsGrid.innerHTML = '';
    }
  }

  // Also filter cards within all module pages
  var cards = document.querySelectorAll('.ec-report-card[data-report]');
  cards.forEach(function (card) {
    var reportType = (card.getAttribute('data-report') || '').toLowerCase();
    var title = (card.querySelector('.report-name')?.textContent || '').toLowerCase();
    var desc = (card.querySelector('.report-desc')?.textContent || '').toLowerCase();

    var matchSearch = !searchTerm ||
      reportType.includes(searchTerm) ||
      title.includes(searchTerm) ||
      desc.includes(searchTerm);

    card.style.display = matchSearch ? '' : 'none';
  });
}

// ─── DASHBOARD METRICS ───
async function loadDashboard() {
  try {
    var res = await apiCall('GET', '/export/dashboard');
    var data = res.data || res;
    var stats = data.stats || {};

    var totalEl = document.getElementById('stat-total-exports');
    var monthEl = document.getElementById('stat-exports-month');
    var templEl = document.getElementById('stat-templates');
    var popEl = document.getElementById('stat-popular-type');

    if (totalEl) totalEl.textContent = stats.totalExports || 0;
    if (monthEl) monthEl.textContent = stats.exportsThisMonth || 0;
    if (templEl) templEl.textContent = stats.templatesCount || 0;
    if (popEl) popEl.textContent = stats.popularReportType ? formatReportName(stats.popularReportType) : '—';

    renderRecentExports(data.recentExports || []);
  } catch (e) {
    console.error('Failed to load dashboard:', e);
  }
}

function renderRecentExports(exports) {
  var container = document.getElementById('recent-exports-list');
  if (!container) return;

  if (!exports || exports.length === 0) {
    container.innerHTML = '<div class="ec-empty-state">No recent exports.</div>';
    return;
  }

  container.innerHTML = exports.slice(0, 8).map(function (exp) {
    var trackId = exp.exportTrackId || exp._id;
    var name = formatReportName(exp.reportType || 'Export');
    var format = (exp.format || 'pdf').toUpperCase();
    var dateStr = exp.generatedAt || exp.createdAt ? formatDate(exp.generatedAt || exp.createdAt) : '';

    return '<div class="export-card">' +
      '<div class="export-card-header">' +
        '<span class="export-type">' + escHtml(name) + '</span>' +
        '<span class="export-date">' + dateStr + '</span>' +
      '</div>' +
      '<div class="export-card-body">' +
        '<span class="export-format">' + escHtml(format) + '</span>' +
        '<span class="export-records">' + (exp.recordCount || 0) + ' records</span>' +
      '</div>' +
      '<div class="export-card-footer" style="margin-top:8px;">' +
        '<button class="btn-download" style="width:100%;justify-content:center;" onclick="downloadExport(\'' + trackId + '\')"><re-icon icon="download"></re-icon> Re-Download</button>' +
      '</div>' +
    '</div>';
  }).join('');
}

// ─── FILTER OPTIONS ──
async function buildFilterOptions() {
  try {
    var res = await apiCall('GET', '/export/filter-options');
    var data = res.data || res;

    if (data.departments) filterOptions.departments = data.departments;
    if (data.years) filterOptions.years = data.years;
    if (data.sections) filterOptions.sections = data.sections;
    if (data.subjects) filterOptions.subjects = data.subjects;
    if (data.students) filterOptions.students = data.students;

    // Populate search bar selects
    populateSelect('filter-department', filterOptions.departments, currentFilters.department, 'All Departments');
    populateSelect('filter-year', filterOptions.years, currentFilters.year, 'All Years');
    populateSelect('filter-section', filterOptions.sections, currentFilters.section, 'All Sections');
    populateSelect('filter-subject', filterOptions.subjects, currentFilters.subject, 'All Subjects');

    // Populate modal selects
    populateSelect('config-department', filterOptions.departments, '', 'All Departments');
    populateSelect('config-year', filterOptions.years, '', 'All Years');
    populateSelect('config-section', filterOptions.sections, '', 'All Sections');
    populateSelect('config-subject', filterOptions.subjects, '', 'All Subjects');
    populateSelect('config-student', filterOptions.students, '', '— Select Student —');

    if (typeof window.SearchableDropdown !== 'undefined') {
      [
        { id: 'filter-department', kind: 'dept', placeholder: 'All Departments' },
        { id: 'filter-year', kind: 'year', placeholder: 'All Years' },
        { id: 'filter-section', kind: 'sec', placeholder: 'All Sections' },
        { id: 'filter-subject', kind: 'subject', placeholder: 'All Subjects' },
        { id: 'config-department', kind: 'dept', placeholder: 'All Departments' },
        { id: 'config-year', kind: 'year', placeholder: 'All Years' },
        { id: 'config-section', kind: 'sec', placeholder: 'All Sections' },
        { id: 'config-subject', kind: 'subject', placeholder: 'All Subjects' },
        { id: 'config-student', kind: 'student', placeholder: '— Select Student —' },
      ].forEach(function (cfg) {
        var el = document.getElementById(cfg.id);
        if (!el) return;
        if (window.SearchableDropdown.get(el)) window.SearchableDropdown.sync(el);
        else window.SearchableDropdown.attach(el, cfg);
      });
    }
  } catch (e) {
    console.error('Failed to load filter options:', e);
  }
}

function populateSelect(elementId, options, selectedValue, defaultLabel) {
  var el = document.getElementById(elementId);
  if (!el) return;

  var html = '<option value="">' + (defaultLabel || 'All') + '</option>';
  if (Array.isArray(options)) {
    html += options.map(function (opt) {
      var val = opt._id || opt.code || opt.value || opt.name || opt;
      var label = opt.label || opt.name || opt.code || opt;
      var isSel = String(val) === String(selectedValue);
      return '<option value="' + escHtml(val) + '"' + (isSel ? ' selected' : '') + '>' + escHtml(label) + '</option>';
    }).join('');
  }
  el.innerHTML = html;
  if (selectedValue) el.value = selectedValue;
}

// ─── DATE RANGE PRESET BUTTONS ───
function setupDateRangeButtons() {
  var buttons = document.querySelectorAll('.btn-daterange');
  buttons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      buttons.forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active');

      var range = btn.getAttribute('data-range');
      applyDatePreset(range);
    });
  });
}

function applyDatePreset(range) {
  var endStr = todayIST();
  var todayParts = endStr.split('-').map(Number);
  var today = new Date(todayParts[0], todayParts[1] - 1, todayParts[2]);
  var startStr = '';
  // endStr initialized above

  if (range === 'today') {
    startStr = endStr;
  } else if (range === 'week') {
    var d = new Date(today);
    var day = d.getDay() || 7;
    d.setDate(d.getDate() - day + 1);
    startStr = todayIST(d);
  } else if (range === 'month') {
    var start = new Date(today.getFullYear(), today.getMonth(), 1);
    startStr = todayIST(start);
  } else if (range === 'semester') {
    var semMonth = today.getMonth() >= 6 ? 6 : 0;
    var start = new Date(today.getFullYear(), semMonth, 1);
    startStr = todayIST(start);
  } else if (range === 'year') {
    var start = new Date(today.getFullYear(), 0, 1);
    startStr = todayIST(start);
  } else if (range === 'custom') {
    var fromEl = document.getElementById('config-date-from');
    if (fromEl) fromEl.focus();
    return;
  }

  var fromInput = document.getElementById('config-date-from');
  var toInput = document.getElementById('config-date-to');
  if (fromInput && startStr) fromInput.value = startStr;
  if (toInput && endStr) toInput.value = endStr;
}

// ─── REPORT CONFIG MODAL ─
function openReportConfig(reportType) {
  var modal = document.getElementById('modal-report-config');
  if (!modal) return;

  var typeInput = document.getElementById('config-report-type');
  if (typeInput) typeInput.value = reportType;

  var titleEl = document.getElementById('config-report-title');
  if (titleEl) titleEl.textContent = formatReportName(reportType) + ' Configuration';

  var subEl = document.getElementById('config-report-subtitle');
  if (subEl) subEl.textContent = 'Configure parameters, scope, and output format.';

  // Show / hide contextual fields
  var studentGroup = document.getElementById('group-student-select');
  var subjectGroup = document.getElementById('group-subject-select');
  var thresholdGroup = document.getElementById('group-threshold');

  var isStudentReport = reportType.indexOf('student') !== -1;
  var isSubjectReport = reportType.indexOf('subject') !== -1;
  var isDefaulterReport = reportType.indexOf('defaulter') !== -1 || reportType.indexOf('shortage') !== -1;

  if (studentGroup) studentGroup.style.display = isStudentReport ? 'block' : 'none';
  if (subjectGroup) subjectGroup.style.display = (isSubjectReport || isDefaulterReport) ? 'block' : 'none';
  if (thresholdGroup) thresholdGroup.style.display = isDefaulterReport ? 'block' : 'none';

  // Apply default date preset if not set
  var fromInput = document.getElementById('config-date-from');
  var toInput = document.getElementById('config-date-to');
  if (fromInput && !fromInput.value) {
    applyDatePreset('month');
  }

  // Set default format to PDF
  var defaultFormat = document.querySelector('input[name="format"][value="pdf"]');
  if (defaultFormat) defaultFormat.checked = true;

  // Clear template name input
  var tmplName = document.getElementById('config-template-name');
  if (tmplName) tmplName.value = '';

  openModal('modal-report-config');
}
window.openReportConfig = openReportConfig;

function getActiveConfigFromModal() {
  var typeEl = document.getElementById('config-report-type');
  var reportType = typeEl ? typeEl.value : '';

  var formatEl = document.querySelector('input[name="format"]:checked');
  var format = formatEl ? formatEl.value : 'pdf';

  var dateFrom = document.getElementById('config-date-from')?.value || '';
  var dateTo = document.getElementById('config-date-to')?.value || '';
  var department = document.getElementById('config-department')?.value || '';
  var year = document.getElementById('config-year')?.value || '';
  var section = document.getElementById('config-section')?.value || '';
  var subject = document.getElementById('config-subject')?.value || '';
  var studentId = document.getElementById('config-student')?.value || '';
  var threshold = parseInt(document.getElementById('config-threshold')?.value || '75', 10);
  var templateName = document.getElementById('config-template-name')?.value.trim() || '';

  return {
    reportType: reportType,
    format: format,
    dateFrom: dateFrom,
    dateTo: dateTo,
    department: department,
    year: year,
    section: section,
    subject: subject,
    studentId: studentId,
    threshold: threshold,
    templateName: templateName
  };
}

// ─── PREVIEW FEATURE ─
async function handlePreviewClick() {
  var config = getActiveConfigFromModal();
  if (!config.reportType) {
    showToast('Please select a report type first', 'error');
    return;
  }

  var isStudentReport = config.reportType.indexOf('student') !== -1;
  if (isStudentReport && !config.studentId) {
    var studentSelect = document.getElementById('config-student');
    if (studentSelect && studentSelect.options.length > 1) {
      showToast('Please choose a student for this report', 'error');
      studentSelect.focus();
      return;
    }
  }

  var btn = document.getElementById('btn-preview');

  try {
    await withBtn(btn, {
      busy: 'Counting…',
      done: 'Counted',
      doneMs: 400,
      onDone: function () { openModal('modal-preview-counts'); }
    }, async function () {
      var res = await apiCall('POST', '/export/preview', {
        reportType: config.reportType,
        config: {
          dateRange: { start: config.dateFrom, end: config.dateTo },
          filters: {
            departmentId: config.department,
            year: config.year,
            section: config.section,
            subjectId: config.subject
          }
        }
      });

      var preview = res.data?.preview || res.preview || {};

      var previewTypeEl = document.getElementById('preview-type');
      var previewRecordsEl = document.getElementById('preview-records');
      var previewDaterangeEl = document.getElementById('preview-daterange');
      var previewSizeEl = document.getElementById('preview-size');

      if (previewTypeEl) previewTypeEl.textContent = formatReportName(config.reportType);
      if (previewRecordsEl) previewRecordsEl.textContent = (preview.estimatedRecords ?? '—') + ' records';
      if (previewDaterangeEl) previewDaterangeEl.textContent = (config.dateFrom || 'N/A') + ' to ' + (config.dateTo || 'N/A');
      if (previewSizeEl) previewSizeEl.textContent = preview.estimatedSize || '~25 KB';

      activeConfig = config;
      return res;
    });
  } catch (err) {
    if (typeof window.dbToast === 'function') window.dbToast('We couldn’t count the records for this report just now. Try again, or reload the page if it keeps happening.', 'error');
  }
}
window.handlePreviewClick = handlePreviewClick;

function executeGenerateFromModal() {
  if (!activeConfig) activeConfig = getActiveConfigFromModal();
  closeModal('modal-preview-counts');
  closeModal('modal-report-config');
  executeGenerate(activeConfig);
}
window.executeGenerateFromModal = executeGenerateFromModal;

// ─── GENERATE & DOWNLOAD ─
async function handleConfigFormSubmit(event) {
  if (event) event.preventDefault();

  var config = getActiveConfigFromModal();
  if (!config.reportType) {
    showToast('Please choose a report to export', 'error');
    return;
  }

  var isStudentReport = config.reportType.indexOf('student') !== -1;
  if (isStudentReport && !config.studentId) {
    var studentSelect = document.getElementById('config-student');
    if (studentSelect && studentSelect.options.length > 1) {
      showToast('Please select a student for this report', 'error');
      studentSelect.focus();
      return;
    }
  }

  // Save template if user specified a name
  if (config.templateName) {
    await saveTemplate({
      templateName: config.templateName,
      reportType: config.reportType,
      config: {
        filters: {
          departmentId: config.department,
          year: config.year,
          section: config.section,
          subjectId: config.subject
        },
        dateRange: { start: config.dateFrom, end: config.dateTo },
        format: config.format,
        options: { studentId: config.studentId, threshold: config.threshold }
      }
    });
  }

  closeModal('modal-report-config');
  await executeGenerate(config);
}
window.handleConfigFormSubmit = handleConfigFormSubmit;

async function executeGenerate(config) {
  var genBtn = document.getElementById('btn-generate');

  if (window.MusterExport && typeof window.MusterExport.trigger === 'function') {
    await withBtn(genBtn, {
      busy: 'Authorizing ' + config.format.toUpperCase() + '…',
      done: 'Redirecting…'
    }, async function () {
      return window.MusterExport.trigger({
        reportType: config.reportType,
        format: config.format,
        sourcePortal: 'export',
        sourcePage: window.location.pathname,
        dateRange: { start: config.dateFrom, end: config.dateTo },
        filters: {
          departmentId: config.department,
          year: config.year,
          section: config.section,
          subjectId: config.subject,
          studentId: config.studentId,
          threshold: config.threshold
        }
      });
    }).catch(function (err) {
      console.error('Authorization request failed:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Preparing the report didn’t work. Check your connection and try again.', 'error');
    });
    return;
  }

  await withBtn(genBtn, {
    busy: 'Generating ' + config.format.toUpperCase() + '…',
    done: 'Generated'
  }, async function() {
    var payload = {
      reportType: config.reportType,
      format: config.format,
      dateRange: { start: config.dateFrom, end: config.dateTo },
      filters: {
        departmentId: config.department,
        year: config.year,
        section: config.section,
        subjectId: config.subject
      },
      studentId: config.studentId,
      threshold: config.threshold
    };

    var res = await apiCall('POST', '/export/generate', payload);
    var data = res.data || res;

    var downloadUrl = data.downloadUrl || ('/api/export/download/' + data.exportTrackId);
    var ext = config.format === 'excel' ? 'xlsx' : (config.format === 'csv' ? 'csv' : 'pdf');
    var filename = 'Muster_' + config.reportType + '_' + (data.exportTrackId || 'doc') + '.' + ext;

    await triggerAuthenticatedDownload(downloadUrl, filename);

    // Refresh history and stats
    await loadHistory(1);
    await loadDashboard();

    return data;
  }).catch(function(err) {
    console.error('Generation failed:', err);
    if (typeof window.dbToast === 'function') window.dbToast('Preparing the report didn’t work. Check your connection and try again.', 'error');
  });
}

// ─── AUTHENTICATED FILE DOWNLOAD ─
async function triggerAuthenticatedDownload(url, defaultFilename) {
  try {
    var token = typeof getToken === 'function' ? getToken() : sessionStorage.getItem('eams_token');
    var headers = {};
    if (token) headers['Authorization'] = 'Bearer ' + token;

    var response = await fetch(url, { headers: headers });
    if (!response.ok) {
      var errText = await response.text();
      var parsedErrMsg = '';
      try {
        var errObj = JSON.parse(errText);
        parsedErrMsg = errObj.error || '';
      } catch (e) {}
      throw new Error(parsedErrMsg || errText || ('HTTP error ' + response.status));
    }

    var disposition = response.headers.get('content-disposition') || '';
    var filename = defaultFilename || 'report_export.dat';
    var match = disposition.match(/filename="?([^";]+)"?/i);
    if (match && match[1]) filename = match[1].trim();

    var blob = await response.blob();
    var blobUrl = window.URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      window.URL.revokeObjectURL(blobUrl);
    }, 400);
  } catch (err) {
    console.error('Download error:', err);
    if (typeof window.dbToast === 'function') dbToast('The file wasn’t downloaded. Wait a few seconds and try again.', 'error');
  }
}

async function downloadExport(idOrTrackId) {
  var url = '/api/export/download/' + idOrTrackId;
  await triggerAuthenticatedDownload(url, 'export_' + idOrTrackId + '.html');
}
window.downloadExport = downloadExport;

// ─── TEMPLATES ───
async function loadTemplates() {
  try {
    var res = await apiCall('GET', '/export/templates');
    var data = res.data || res;
    savedTemplates = data.templates || [];

    var badge = document.getElementById('templates-count-badge');
    if (badge) badge.textContent = savedTemplates.length + ' Saved';

    var statEl = document.getElementById('stat-templates');
    if (statEl) statEl.textContent = savedTemplates.length;

    var sbBadge = document.getElementById('sb-tmpl-count');
    if (sbBadge) sbBadge.textContent = savedTemplates.length;

    renderTemplates(savedTemplates);
  } catch (err) {
    console.error('Failed to load templates:', err);
  }
}

function renderTemplates(templates) {
  var container = document.getElementById('templates-list');
  if (!container) return;

  if (!templates || templates.length === 0) {
    container.innerHTML =
      '<div class="ec-empty-state">' +
        '<div class="empty-icon"><re-icon icon="sparkles"></re-icon></div>' +
        '<div class="empty-title">No saved templates yet</div>' +
        '<div class="empty-desc">Configure any report and provide a template name to quickly regenerate it anytime.</div>' +
      '</div>';
    return;
  }

  container.innerHTML = templates.map(function (tmpl) {
    var filterCount = tmpl.config && tmpl.config.filters ? Object.keys(tmpl.config.filters).length : 0;
    return '<div class="template-card" data-id="' + tmpl._id + '">' +
      '<div class="template-card-header">' +
        '<span class="template-name">' + escHtml(tmpl.templateName || tmpl.name || 'Unnamed Template') + '</span>' +
        '<span class="template-type">' + escHtml(formatReportName(tmpl.reportType || 'Custom')) + '</span>' +
      '</div>' +
      '<div class="template-card-body">' +
        '<span class="template-meta">' + filterCount + ' preset filters</span>' +
        '<span class="template-date">' + (tmpl.updatedAt || tmpl.createdAt ? formatDate(tmpl.updatedAt || tmpl.createdAt) : 'N/A') + '</span>' +
      '</div>' +
      '<div class="template-card-footer">' +
        '<button class="btn-sm btn-load-template" onclick="loadTemplate(\'' + tmpl._id + '\')"><re-icon icon="bolt"></re-icon> Load Preset</button>' +
        '<button class="btn-sm btn-delete-template" onclick="deleteTemplate(\'' + tmpl._id + '\')"><re-icon icon="trash2"></re-icon> Delete</button>' +
      '</div>' +
    '</div>';
  }).join('');
}

async function saveTemplate(payload) {
  var btn = document.getElementById('btn-generate');
  try {
    await withBtn(btn, { busy: 'Saving…', done: 'Saved' }, async function() {
      await apiCall('POST', '/export/templates', payload);
      await loadTemplates();
    });
  } catch (e) {
    if (typeof window.dbToast === 'function') dbToast('Unable to save the template right now. Give it another try.', 'error');
  }
}

async function loadTemplate(id) {
  var tmpl = savedTemplates.find(function (t) { return t._id === id; });
  if (!tmpl) {
    showToast('Template not found', 'error');
    return;
  }

  openReportConfig(tmpl.reportType);

  var cfg = tmpl.config || {};
  if (cfg.dateRange) {
    var fromInput = document.getElementById('config-date-from');
    var toInput = document.getElementById('config-date-to');
    if (fromInput && cfg.dateRange.start) fromInput.value = cfg.dateRange.start.split('T')[0];
    if (toInput && cfg.dateRange.end) toInput.value = cfg.dateRange.end.split('T')[0];
  }
  if (cfg.filters) {
    if (cfg.filters.departmentId) {
      var deptSel = document.getElementById('config-department');
      if (deptSel) deptSel.value = cfg.filters.departmentId;
    }
    if (cfg.filters.year) {
      var yrSel = document.getElementById('config-year');
      if (yrSel) yrSel.value = cfg.filters.year;
    }
    if (cfg.filters.section) {
      var secSel = document.getElementById('config-section');
      if (secSel) secSel.value = cfg.filters.section;
    }
    if (cfg.filters.subjectId) {
      var subjSel = document.getElementById('config-subject');
      if (subjSel) subjSel.value = cfg.filters.subjectId;
    }
  }
  if (cfg.format) {
    var radio = document.querySelector('input[name="format"][value="' + cfg.format + '"]');
    if (radio) radio.checked = true;
  }
  if (cfg.options) {
    if (cfg.options.studentId) {
      var stSel = document.getElementById('config-student');
      if (stSel) stSel.value = cfg.options.studentId;
    }
    if (cfg.options.threshold) {
      var thEl = document.getElementById('config-threshold');
      if (thEl) thEl.value = cfg.options.threshold;
    }
  }

  if (typeof window.SearchableDropdown !== 'undefined') {
    ['config-department', 'config-year', 'config-section', 'config-subject', 'config-student'].forEach(function (sid) {
      window.SearchableDropdown.sync(sid);
    });
  }

  showToast('Loaded preset: ' + (tmpl.templateName || 'Template'), 'info');
}
window.loadTemplate = loadTemplate;

var pendingDeleteTemplateId = null;

function deleteTemplate(id) {
  pendingDeleteTemplateId = id;
  var tmpl = savedTemplates.find(function (t) { return t._id === id; });
  var nameEl = document.getElementById('delete-template-name');
  if (nameEl) {
    nameEl.textContent = tmpl ? '"' + (tmpl.templateName || tmpl.name || 'Template') + '"' : 'this template';
  }
  openModal('modal-delete-template');
}
window.deleteTemplate = deleteTemplate;

async function confirmDeleteTemplateAction() {
  if (!pendingDeleteTemplateId) return;
  var id = pendingDeleteTemplateId;
  pendingDeleteTemplateId = null;

  var confirmBtn = document.getElementById('btn-confirm-delete-template');

  await withBtn(confirmBtn, {
    busy: 'Deleting Template…',
    done: 'Template Deleted',
    doneMs: 700,
    onDone: function() { closeModal('modal-delete-template'); }
  }, async function() {
    await apiCall('DELETE', '/export/templates/' + id);
    savedTemplates = savedTemplates.filter(function (t) { return t._id !== id; });
    await loadTemplates();
    return { id: id };
  }).catch(function() {
    if (typeof window.dbToast === 'function') dbToast('The template wasn’t deleted. Please try again.', 'error');
  });
}
window.confirmDeleteTemplateAction = confirmDeleteTemplateAction;

// ─── EXPORT HISTORY ──
async function loadHistory(page) {
  page = page || 1;
  historyPage = page;

  var tbody = document.getElementById('history-list');
  if (tbody) {
    tbody.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.tableRows(7, 4) : '<tr><td colspan="7" class="ec-empty-state">Loading history…</td></tr>';
  }

  try {
    var queryParts = ['page=' + page, 'limit=' + historyLimit];
    if (currentFilters.reportType) queryParts.push('reportType=' + encodeURIComponent(currentFilters.reportType));
    if (currentFilters.format) queryParts.push('format=' + encodeURIComponent(currentFilters.format));

    var res = await apiCall('GET', '/export/history?' + queryParts.join('&'));
    var data = res.data || res;

    exportHistory = data.history || [];
    var pagination = data.pagination || {};
    historyTotal = pagination.total || exportHistory.length;

    var sbHistBadge = document.getElementById('sb-hist-count');
    if (sbHistBadge) sbHistBadge.textContent = historyTotal;

    renderHistory(exportHistory);
    updateHistoryPagination(pagination);
  } catch (err) {
    console.error('Failed to load history:', err);
    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="7" class="ec-empty-state" style="color:#dc2626;">Failed to load history: ' + escHtml(err.message) + '</td></tr>';
    }
  }
}

function renderHistory(items) {
  var tbody = document.getElementById('history-list');
  if (!tbody) return;

  if (!items || items.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="ec-empty-state">No export history records found.</td></tr>';
    return;
  }

  tbody.innerHTML = items.map(function (exp) {
    var trackId = exp.exportTrackId || exp._id || '—';
    var status = (exp.status || 'completed').toLowerCase();
    var statusBadge = '<span class="status-badge status-' + status + '">' + status + '</span>';
    var dateStr = exp.generatedAt || exp.createdAt ? formatDate(exp.generatedAt || exp.createdAt) : '—';
    var format = (exp.format || 'pdf').toUpperCase();

    return '<tr>' +
      '<td>' + dateStr + '</td>' +
      '<td><code style="font-weight:700;color:var(--gD,#1b5e20);">' + escHtml(trackId) + '</code></td>' +
      '<td>' + escHtml(formatReportName(exp.reportType || '—')) + '</td>' +
      '<td><span class="export-format">' + escHtml(format) + '</span></td>' +
      '<td>' + (exp.recordCount ?? '—') + '</td>' +
      '<td>' + statusBadge + '</td>' +
      '<td style="text-align:right;">' +
        '<button class="btn-download" onclick="downloadExport(\'' + trackId + '\')">' +
          '<re-icon icon="download"></re-icon> Download' +
        '</button>' +
      '</td>' +
    '</tr>';
  }).join('');
}

function updateHistoryPagination(pagination) {
  var totalPages = pagination.pages || Math.max(1, Math.ceil(historyTotal / historyLimit));
  var pageInfo = document.getElementById('history-page-info');
  if (pageInfo) pageInfo.textContent = 'Page ' + historyPage + ' of ' + totalPages + ' (' + historyTotal + ' total)';

  var badge = document.getElementById('history-count-badge');
  if (badge) badge.textContent = 'Page ' + historyPage + ' of ' + totalPages;

  var prevBtn = document.getElementById('btn-history-prev');
  var nextBtn = document.getElementById('btn-history-next');
  if (prevBtn) prevBtn.disabled = historyPage <= 1;
  if (nextBtn) nextBtn.disabled = historyPage >= totalPages;
}

// ─── CLEAR FILTERS ───
function clearFilters() {
  currentFilters = {
    search: '',
    reportType: '',
    department: '',
    year: '',
    section: '',
    subject: '',
    dateFrom: '',
    dateTo: ''
  };

  var searchEl = document.getElementById('export-search');
  if (searchEl) searchEl.value = '';

  var typeEl = document.getElementById('filter-type');
  if (typeEl) typeEl.value = '';

  var fromEl = document.getElementById('filter-date-from');
  if (fromEl) fromEl.value = '';

  var toEl = document.getElementById('filter-date-to');
  if (toEl) toEl.value = '';

  populateSelect('filter-department', filterOptions.departments, '', '<re-icon icon="building2"></re-icon> All Departments');
  populateSelect('filter-year', filterOptions.years, '', '<re-icon icon="graduation-cap"></re-icon> All Years');
  populateSelect('filter-section', filterOptions.sections, '', '<re-icon icon="tag"></re-icon> All Sections');
  populateSelect('filter-subject', filterOptions.subjects, '', '<re-icon icon="book-open"></re-icon> All Subjects');

  filterReportCards();
  historyPage = 1;
  loadHistory(1);
}

// ─── UTILITY HELPERS ─
function formatReportName(code) {
  if (!code) return 'Report';
  return code
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, function (l) { return l.toUpperCase(); });
}

function escHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(isoDate) {
  if (!isoDate) return '—';
  try {
    var d = new Date(isoDate);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch (e) {
    return '—';
  }
}

// Provide fallback if toast.js isn't loaded; do not shadow/recursively call window.showToast
if (typeof window.showToast !== 'function') {
  window.showToast = function (msg, type) {
    if (typeof window.showPopup === 'function') {
      window.showPopup(msg, 'Export Center', type || 'info');
    } else {
      console.log('[' + (type || 'info') + '] ' + msg);
    }
  };
}

// ══ TIME TABLE EXPORT CENTER INTEGRATION ═════════════════════════════════
var ttState = {
  env: 'production',
  classes: [],
  masterData: null,
  timingSets: [],
  publicSettings: null,
  slotSourceByEnv: { production: null, development: null },
  periods: [
    ['P1', '08:30', '09:15', 'Period 1'],
    ['P2', '09:15', '10:00', 'Period 2'],
    ['P3', '10:15', '11:00', 'Period 3'],
    ['P4', '11:00', '11:45', 'Period 4'],
    ['P5', '11:45', '12:30', 'Period 5'],
    ['P6', '12:30', '13:15', 'Period 6'],
    ['P7', '14:00', '14:45', 'Period 7'],
    ['P8', '14:45', '15:30', 'Period 8'],
    ['P9', '15:45', '16:30', 'Period 9']
  ],
  days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
  loading: false,
  initialized: false
};

function format12hTime(time24) {
  if (!time24) return '';
  var parts = time24.split(':');
  var h = parseInt(parts[0], 10);
  var m = parts[1] || '00';
  var ampm = h >= 12 ? 'PM' : 'AM';
  var h12 = h % 12 || 12;
  return h12 + ':' + m + ' ' + ampm;
}

function resolveTTPageRoomBlock(rDoc) {
  return String((rDoc && ((rDoc.buildingId && rDoc.buildingId.name) || rDoc.buildingName || rDoc.building || rDoc.block)) || 'Academic Block').trim() || 'Academic Block';
}

function updateTTPageEnvPills() {
  var isDev = ttState.env === 'development';
  document.querySelectorAll('#pg-tt .tt-env-pill').forEach(function (el) {
    el.textContent = isDev ? 'Draft' : 'Live';
    el.style.color = isDev ? '#b45309' : '#15803d';
  });
}

async function ensureTTPageSlotSource(force) {
  var env = ttState.env || 'production';
  if (!force && Array.isArray(ttState.slotSourceByEnv[env])) {
    return ttState.slotSourceByEnv[env];
  }
  try {
    var res = await apiCall('GET', '/timetable/slot-source?env=' + encodeURIComponent(env));
    var rows = (res && Array.isArray(res.data)) ? res.data : [];
    ttState.slotSourceByEnv[env] = rows;
    return rows;
  } catch (err) {
    if (env === 'development') {
      showToast((err && err.message) || 'Development draft access is restricted.', 'warn');
      ttState.env = 'production';
      var envSel = document.getElementById('tt-export-env-select');
      if (envSel) envSel.value = 'production';
      updateTTPageEnvPills();
      return ensureTTPageSlotSource(force);
    }
    return ttState.slotSourceByEnv[env] || [];
  }
}

function getTTPageAllEntries() {
  var rows = ttState.slotSourceByEnv[ttState.env || 'production'] || [];
  var list = [];
  rows.forEach(function (st) {
    var stClassId = (st.classId && typeof st.classId === 'object') ? (st.classId._id || st.classId.id || '') : st.classId;
    var stClassName = st.className || (st.classId && typeof st.classId === 'object' ? st.classId.name : '') || '';
    var slots = st.slots || {};
    Object.keys(slots).forEach(function (key) {
      var s = slots[key];
      if (!s || s.isSpanContinuation || Number(s.spanIndex) > 0) return;
      list.push({
        id: s._id || s.id || key,
        day: s.day || key.split('_')[0],
        period: s.period ? ('P' + s.period) : (key.split('_')[1] || 'P1'),
        duration: s.span || s.duration || 1,
        subject: s.subject || '',
        subjectId: s.subjectId || null,
        teacher: s.teacher || '',
        teacherId: s.teacherId || null,
        room: s.room || '',
        roomId: s.roomId || null,
        section: stClassName,
        classId: stClassId || '',
        combinedWith: Array.isArray(s.combinedWith) ? s.combinedWith : [],
        type: (s.isLab || s.kind === 'lab' || s.type === 'Lab') ? 'Lab' : 'Theory',
      });
    });
  });
  return list;
}

async function initTTExportTab() {
  var root = document.getElementById('tt-export-cards-root');
  if (!root) return;

  if (!ttState.initialized) {
    ttState.initialized = true;
    var envSel = document.getElementById('tt-export-env-select');
    if (envSel) {
      envSel.addEventListener('change', async function (e) {
        ttState.env = e.target.value === 'development' ? 'development' : 'production';
        updateTTPageEnvPills();
        await ensureTTPageSlotSource(true);
        renderTTPageDropdowns();
      });
    }
    var histBtn = document.getElementById('tt-page-export-history-refresh');
    if (histBtn) {
      histBtn.addEventListener('click', function () { loadTTExportHistory(); });
    }
    root.addEventListener('click', function (e) {
      var bulkBtn = e.target.closest('[data-tt-bulk-export]');
      if (bulkBtn) {
        e.preventDefault();
        runTTPageBulkExport({
          bulkType: bulkBtn.dataset.ttBulkExport || 'batch',
          copy: bulkBtn.dataset.ttExportCopy || 'sharable',
          format: bulkBtn.dataset.ttExportFormat || 'xlsx',
        });
        return;
      }
      var directBtn = e.target.closest('[data-tt-export-copy][data-tt-export-format]');
      if (directBtn) {
        e.preventDefault();
        var kind = directBtn.dataset.ttExportKind || 'class';
        var copy = directBtn.dataset.ttExportCopy || 'sharable';
        var format = directBtn.dataset.ttExportFormat || 'xlsx';
        var target = '';
        if (kind === 'faculty') target = document.getElementById('tt-export-faculty-select')?.value || '';
        else target = document.getElementById('tt-export-class-select')?.value || '';
        runTTPageExport(kind, copy, format, target);
      }
    });
  }

  if (!ttState.classes.length && !ttState.loading) {
    ttState.loading = true;
    try {
      var data = await apiCall('GET', '/timetable/master-data');
      ttState.masterData = data;
      ttState.classes = (data.classes || []).map(function (c) {
        return {
          id: c._id || c.id,
          name: c.name || c.section || 'Class',
          batch: c.batch || c.batchName || '',
          deptId: c.deptId || null,
        };
      });

      try {
        var pubSettings = (window.Guard && window.Guard.publicSettings) || window._pubSettings || null;
        if (!pubSettings) {
          var pubRes = await apiCall('GET', '/settings/public');
          pubSettings = (pubRes && pubRes.data) ? pubRes.data : (pubRes || {});
        }
        ttState.publicSettings = pubSettings;
      } catch (_) {}

      try {
        var sets = await apiCall('GET', '/timetable/timing-sets');
        if (Array.isArray(sets) && sets.length) {
          ttState.timingSets = sets;
          var activeSet = sets.find(function (s) { return s.isDefault; }) || sets[0];
          if (activeSet && Array.isArray(activeSet.periods)) {
            var parsed = [];
            activeSet.periods.forEach(function (p) {
              if (!p.isBreak && p.periodNumber !== 0 && p.number !== 0) {
                var code = 'P' + (p.periodNumber || p.number);
                parsed.push([code, p.start, p.end, p.label || ('Period ' + (p.periodNumber || p.number))]);
              }
            });
            if (parsed.length) ttState.periods = parsed;
          }
        }
      } catch (_) {}

      await ensureTTPageSlotSource(true);
      updateTTPageEnvPills();
      renderTTPageDropdowns();
      loadTTExportHistory();
    } catch (err) {
      if (typeof window.dbToast === 'function') window.dbToast('Something went wrong while loading the timetable sections. Please try again.', 'error');
    } finally {
      ttState.loading = false;
    }
  }
}

function renderTTPageDropdowns() {
  var md = ttState.masterData || {};
  var allEntries = getTTPageAllEntries();
  var classNames = ttState.classes.map(function (c) { return c.name; }).filter(Boolean)
    .sort(function (a, b) { return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }); });

  var clsSel = document.getElementById('tt-export-class-select');
  if (clsSel) {
    var prevCls = clsSel.value;
    clsSel.innerHTML = classNames.length
      ? classNames.map(function (n) { return '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + '</option>'; }).join('')
      : '<option value="">No classes available</option>';
    if (prevCls && classNames.indexOf(prevCls) !== -1) clsSel.value = prevCls;
  }

  var facSel = document.getElementById('tt-export-faculty-select');
  if (facSel) {
    var prevFac = facSel.value;
    var teachers = (md.teachers || []).map(function (t) { return t.fullName || t.name || ''; }).filter(Boolean);
    if (!teachers.length) {
      teachers = Array.from(new Set(allEntries.map(function (e) { return e.teacher; }).filter(Boolean)));
    }
    teachers = Array.from(new Set(teachers)).sort(function (a, b) { return a.localeCompare(b); });
    facSel.innerHTML = teachers.length
      ? teachers.map(function (n) { return '<option value="' + escapeHtml(n) + '">' + escapeHtml(n) + '</option>'; }).join('')
      : '<option value="">No faculty found</option>';
    if (prevFac && teachers.indexOf(prevFac) !== -1) facSel.value = prevFac;
  }

  var rmBlkSel = document.getElementById('tt-export-room-block-select');
  if (rmBlkSel) {
    var prevBlk = rmBlkSel.value;
    var roomNames = Array.from(new Set([].concat(
      (md.rooms || []).map(function (r) { return r.hallNo || r.name; }).filter(Boolean),
      allEntries.map(function (e) { return e.room; }).filter(Boolean)
    )));
    var blkSet = new Set();
    (md.rooms || []).forEach(function (r) {
      var b = resolveTTPageRoomBlock(r);
      if (b) blkSet.add(b);
    });
    var blkList = Array.from(blkSet).sort(function (a, b) { return a.localeCompare(b); });
    rmBlkSel.innerHTML = '<option value="__by_block__">All Blocks (Each Block = 1 Sheet Tab, Rooms Stacked)</option>' +
      '<option value="__single_tab__">All Rooms in One Single Sheet Tab (' + roomNames.length + ')</option>' +
      blkList.map(function (b) { return '<option value="block:' + escapeHtml(b) + '">Block: ' + escapeHtml(b) + ' (1 Sheet Tab)</option>'; }).join('');
    if (prevBlk && rmBlkSel.querySelector('option[value="' + CSS.escape(prevBlk) + '"]')) rmBlkSel.value = prevBlk;
  }

  var normalizeTTPageBatchKey = function (val) {
    var str = String(val || '').trim().replace(/[–/]/g, '-');
    if (!str) return '';
    var m = str.match(/^(\d{2,4})\s*-\s*(\d{2,4})$/);
    if (!m) return str;
    var century = Math.floor(new Date().getFullYear() / 100) * 100;
    var startYear = m[1].length === 2 ? (century + parseInt(m[1], 10)) : parseInt(m[1], 10);
    var endYear = m[2].length === 2 ? (Math.floor(startYear / 100) * 100 + parseInt(m[2], 10)) : parseInt(m[2], 10);
    if (endYear < startYear) endYear += 100;
    return startYear + '-' + endYear;
  };

  var batchSel = document.getElementById('tt-export-batch-select');
  if (batchSel) {
    var prevBatch = batchSel.value;
    var batchSet = new Set();
    (md.classes || []).forEach(function (c) {
      var m = String(c.name || '').trim().match(/^(\d{2,4}\s*[-–/]\s*\d{2,4})/);
      var rawBatch = String(c.batch || c.batchName || '').trim();
      var b = rawBatch ? normalizeTTPageBatchKey(rawBatch) : (m ? normalizeTTPageBatchKey(m[1]) : '');
      if (b) batchSet.add(b);
    });
    var batches = Array.from(batchSet).sort(function (a, b) { return b.localeCompare(a); });
    batchSel.innerHTML = '<option value="__all__">All Batches / All Classes (' + classNames.length + ')</option>' +
      batches.map(function (b) { return '<option value="' + escapeHtml(b) + '">Batch ' + escapeHtml(b) + '</option>'; }).join('');
    if (prevBatch && batches.indexOf(prevBatch) !== -1) batchSel.value = prevBatch;
  }

  var depts = (md.departments || []).map(function (d) {
    return { id: String(d._id || d.id || ''), name: d.name || d.code || '' };
  }).filter(function (d) { return d.name; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  ['tt-export-dept-select', 'tt-export-all-faculty-dept-select'].forEach(function (selId) {
    var dSel = document.getElementById(selId);
    if (!dSel) return;
    var prevD = dSel.value;
    dSel.innerHTML = '<option value="__all__">All Departments</option>' +
      depts.map(function (d) { return '<option value="' + escapeHtml(d.id || d.name) + '">' + escapeHtml(d.name) + '</option>'; }).join('');
    if (prevD && dSel.querySelector('option[value="' + CSS.escape(prevD) + '"]')) dSel.value = prevD;
  });

  attachTTPageSearchableDropdowns();
}

function attachTTPageSearchableDropdowns() {
  if (typeof window.SearchableDropdown === 'undefined') return;
  [
    { id: 'tt-export-env-select', kind: 'status', search: false, placeholder: 'Select Environment' },
    { id: 'tt-export-class-select', kind: 'class', search: true, placeholder: 'Select Class / Section', searchPlaceholder: 'Search class or section…' },
    { id: 'tt-export-faculty-select', kind: 'teacher', search: true, placeholder: 'Select Faculty', searchPlaceholder: 'Search faculty name…' },
    { id: 'tt-export-room-block-select', kind: 'room', search: true, placeholder: 'Select Block / Room Mode', searchPlaceholder: 'Search block or room option…' },
    { id: 'tt-export-batch-select', kind: 'batch', search: true, placeholder: 'Select Batch', searchPlaceholder: 'Search batch…' },
    { id: 'tt-export-dept-select', kind: 'dept', search: true, placeholder: 'Select Department', searchPlaceholder: 'Search department…' },
    { id: 'tt-export-all-faculty-dept-select', kind: 'dept', search: true, placeholder: 'Select Department', searchPlaceholder: 'Search department…' },
  ].forEach(function (cfg) {
    var el = document.getElementById(cfg.id);
    if (!el) return;
    if (window.SearchableDropdown.get(el)) {
      window.SearchableDropdown.sync(el);
    } else {
      window.SearchableDropdown.attach(el, cfg);
    }
  });
}

async function loadTTExportHistory() {
  var host = document.getElementById('tt-page-export-history-body');
  if (!host) return;
  try {
    var res = await apiCall('GET', '/timetable/exports?limit=25');
    var payload = (res && res.data) ? res.data : res;
    var items = (payload && Array.isArray(payload.items)) ? payload.items : [];
    if (!items.length) {
      host.innerHTML = '<div style="padding:14px 0;color:var(--tmu);font-size:13px;">No tracked timetable exports yet.</div>';
      return;
    }
    host.innerHTML = '<div class="table-wrap"><table class="ec-history-table"><thead><tr>' +
      '<th>Track ID</th><th>Kind</th><th>Target</th><th>Copy</th><th>Format</th><th>Status</th><th>Exported By</th><th>Date</th>' +
      '</tr></thead><tbody>' +
      items.map(function (it) {
        var dt = it.exportedAt ? new Date(it.exportedAt).toLocaleString() : '—';
        var by = (it.exportedBy && it.exportedBy.name) ? it.exportedBy.name : '—';
        var isExec = it.copy === 'executive';
        var isPub = it.status === 'published';
        return '<tr>' +
          '<td><code class="tt-track-code">' + escapeHtml(it.trackId || '') + '</code></td>' +
          '<td style="text-transform:capitalize;">' + escapeHtml(it.kind || 'class') + '</td>' +
          '<td><b>' + escapeHtml(it.title || it.section || '—') + '</b></td>' +
          '<td><span class="status-badge ' + (isExec ? 'status-executive' : 'status-sharable') + '">' + escapeHtml(isExec ? 'Executive' : 'Shareable') + '</span></td>' +
          '<td>' + escapeHtml(String(it.format || '').toUpperCase()) + '</td>' +
          '<td><span class="status-badge ' + (isPub ? 'status-completed' : 'status-draft') + '">' + escapeHtml(isPub ? 'Published' : 'Draft') + '</span></td>' +
          '<td>' + escapeHtml(by) + '</td>' +
          '<td style="font-size:12px;color:var(--tmu);white-space:nowrap;">' + escapeHtml(dt) + '</td>' +
          '</tr>';
      }).join('') +
      '</tbody></table></div>';
  } catch (err) {
    host.innerHTML = '<div style="padding:14px 0;color:var(--tmu);font-size:13px;">Could not load export history.</div>';
  }
}

function ttShortClock(t24) {
  return format12hTime(t24).replace(/\s*(AM|PM)$/i, '').trim();
}

function resolveTTPageTimingConfig(classDoc) {
  var sets = ttState.timingSets || [];
  var picked = null;
  if (classDoc && classDoc.timingSetCode) {
    picked = sets.find(function (s) { return s.code === classDoc.timingSetCode; });
  }
  if (!picked) {
    picked = sets.find(function (s) { return s.isDefault; }) || sets[0] || null;
  }
  if (picked && Array.isArray(picked.periods) && picked.periods.length) {
    var periods = [];
    var lunch = null;
    var breaksAfter = [];
    var lastNo = 0;
    picked.periods.forEach(function (p, idx) {
      var num = p.periodNumber !== undefined ? p.periodNumber : (p.number !== undefined ? p.number : (idx + 1));
      var isBrk = p.isBreak === true || p.type === 'break' || p.type === 'lunch' || p.type === 'tea' || p.type === 'Interval' || num === 0;
      if (isBrk || num === 0) {
        var isLunch = p.breakType === 'Lunch' || p.type === 'lunch' || /lunch/i.test(p.label || '');
        if (isLunch && lastNo > 0) {
          lunch = { after: lastNo, start: ttShortClock(p.start), end: ttShortClock(p.end), label: ttShortClock(p.start) + ' – ' + ttShortClock(p.end) };
        } else if (lastNo > 0) {
          breaksAfter.push(lastNo);
        }
      } else {
        lastNo = Number(num);
        periods.push({ no: Number(num), start: ttShortClock(p.start), end: ttShortClock(p.end) });
      }
    });
    if (periods.length) return { periods: periods, lunch: lunch || false, breaksAfter: breaksAfter };
  }
  return {
    periods: ttState.periods.map(function (p, idx) {
      return { no: parseInt(String(p[0]).replace(/\D/g, ''), 10) || (idx + 1), start: ttShortClock(p[1]), end: ttShortClock(p[2]) };
    }),
    lunch: undefined,
    breaksAfter: undefined,
  };
}

function mapTTPageSlots(slots, fallbackSection) {
  var md = ttState.masterData || {};
  var subjects = md.subjects || [];
  var teachers = md.teachers || [];
  var rooms = md.rooms || [];
  return (slots || []).map(function (x) {
    var subjKey = String(x.subject || '').trim().toLowerCase();
    var sDoc = subjects.find(function (s) {
      return String(s.name || '').toLowerCase() === subjKey || String(s.code || '').toLowerCase() === subjKey || String(s.shortName || '').toLowerCase() === subjKey;
    });
    var tchKey = String(x.teacher || '').trim().toLowerCase();
    var tDoc = teachers.find(function (t) {
      return String(t.fullName || '').toLowerCase() === tchKey || String(t.name || '').toLowerCase() === tchKey;
    });
    var rmKey = String(x.room || '').trim().toLowerCase();
    var rDoc = rooms.find(function (r) {
      return String(r.hallNo || '').toLowerCase() === rmKey || String(r.name || '').toLowerCase() === rmKey;
    });
    var pNum = parseInt(String(x.period || '1').replace(/\D/g, ''), 10) || 1;
    var span = Math.max(1, Number(x.duration || x.span || 1));
    return {
      day: x.day,
      period: pNum,
      span: span,
      code: (sDoc && sDoc.code) || '',
      name: (sDoc && (sDoc.shortName || sDoc.name)) || x.subject || 'Subject',
      title: (sDoc && sDoc.name) || x.subject || '',
      credits: (sDoc && sDoc.credits != null) ? sDoc.credits : undefined,
      type: x.type === 'Lab' ? 'Lab' : 'Theory',
      faculty: (tDoc && (tDoc.fullName || tDoc.name)) || x.teacher || '',
      room: (rDoc && (rDoc.hallNo || rDoc.name)) || x.room || '',
      section: x.section || fallbackSection || '',
    };
  });
}

function buildTTPageExportData(kind, targetName) {
  var md = ttState.masterData || {};
  var classes = md.classes || [];
  var depts = md.departments || [];
  var teachers = md.teachers || [];
  var rooms = md.rooms || [];
  var pub = ttState.publicSettings || {};
  var inst = pub.institution || {};
  var acad = pub.academic || {};
  var nowYr = new Date().getFullYear();
  var academicYear = acad.academicYear || (nowYr + '-' + String(nowYr + 1).slice(-2));
  var curUser = (typeof getUser === 'function' ? getUser() : null) || {};
  var status = ttState.env === 'development' ? 'draft' : 'published';
  var allEntries = getTTPageAllEntries();
  var dualTimingSets = (ttState.timingSets || []).map(function (ts, idx) {
    var ps = [];
    (ts && Array.isArray(ts.periods) ? ts.periods : []).forEach(function (p, pi) {
      var num = p.periodNumber !== undefined ? p.periodNumber : (p.number !== undefined ? p.number : (pi + 1));
      var isBrk = p.isBreak === true || p.type === 'break' || p.type === 'lunch' || p.type === 'tea' || p.type === 'Interval' || num === 0;
      if (!isBrk && Number(num) > 0) {
        ps.push({ no: Number(num), start: format12hTime(p.start), end: format12hTime(p.end) });
      }
    });
    var yrs = Array.isArray(ts && ts.applicableYears) && ts.applicableYears.length
      ? ts.applicableYears.map(function (y) { return 'Yr ' + y; }).join(' & ')
      : (idx === 0 ? 'Yr I & IV' : 'Yr II & III');
    return ps.length ? { code: 'S' + (idx + 1), name: ts.name || ('Timing Set ' + (idx + 1)), yearsLabel: yrs, periods: ps } : null;
  }).filter(Boolean);

  if (kind === 'faculty') {
    var facName = targetName || '';
    var tDoc = teachers.find(function (t) {
      var needle = facName.toLowerCase();
      return String(t.fullName || '').toLowerCase() === needle || String(t.name || '').toLowerCase() === needle || String(t.username || '').toLowerCase() === needle;
    });
    var facAliases = [facName, tDoc && tDoc.fullName, tDoc && tDoc.name, tDoc && tDoc.username]
      .filter(Boolean).map(function (v) { return String(v).trim().toLowerCase(); });
    var tId = tDoc ? String(tDoc._id || tDoc.id || '') : '';
    var matching = allEntries.filter(function (x) {
      return (tId && x.teacherId && String(x.teacherId) === tId) ||
        facAliases.indexOf(String(x.teacher || '').trim().toLowerCase()) !== -1;
    });
    var dDoc = tDoc && tDoc.deptId ? depts.find(function (d) { return String(d._id || d.id) === String(tDoc.deptId._id || tDoc.deptId); }) : null;
    var timing = resolveTTPageTimingConfig(null);
    return {
      kind: 'faculty',
      title: (tDoc && (tDoc.fullName || tDoc.name)) || facName,
      facultyDisplayName: (tDoc && tDoc.displayName) || '',
      designation: (tDoc && (tDoc.designation || tDoc.desig)) || 'Faculty',
      deptCode: (dDoc && (dDoc.code || dDoc.shortName)) || (tDoc && (tDoc.deptCode || tDoc.department)) || '',
      department: (dDoc && dDoc.name) || (tDoc && tDoc.department) || '',
      semester: acad.semester || '',
      academicYear: academicYear,
      maxHours: Number((tDoc && (tDoc.maxHours || tDoc.weeklyMaxHours || tDoc.workloadLimit)) || 24),
      minHours: Number((tDoc && (tDoc.minHours || tDoc.weeklyMinHours)) || 0),
      status: status,
      hodName: (dDoc && dDoc.hodName) || '',
      coordinatorName: curUser.fullName || curUser.name || '',
      principalName: inst.principalName || '',
      periods: timing.periods,
      dualTimingSets: dualTimingSets,
      lunch: false,
      breaksAfter: timing.breaksAfter,
      days: ttState.days,
      slots: mapTTPageSlots(matching, ''),
    };
  }

  if (kind === 'room') {
    var rmName = targetName || '';
    var rDoc = rooms.find(function (r) {
      var needle = rmName.toLowerCase();
      return String(r.hallNo || '').toLowerCase() === needle || String(r.name || '').toLowerCase() === needle;
    });
    var rmAliases = [rmName, rDoc && rDoc.hallNo, rDoc && rDoc.name]
      .filter(Boolean).map(function (v) { return String(v).trim().toLowerCase(); });
    var rId = rDoc ? String(rDoc._id || rDoc.id || '') : '';
    var rmMatching = allEntries.filter(function (x) {
      return (rId && x.roomId && String(x.roomId) === rId) ||
        rmAliases.indexOf(String(x.room || '').trim().toLowerCase()) !== -1;
    });
    var bldg = resolveTTPageRoomBlock(rDoc);
    var rmTiming = resolveTTPageTimingConfig(null);
    return {
      kind: 'room',
      title: (rDoc && (rDoc.hallNo || rDoc.name)) || rmName,
      department: bldg,
      roomBuilding: bldg,
      roomType: (rDoc && rDoc.type) || (/lab/i.test(rmName) ? 'Laboratory' : 'Lecture Hall'),
      roomCapacity: (rDoc && rDoc.capacity) ? (rDoc.capacity + ' seats') : '—',
      roomMaxSlots: Math.max(1, ttState.days.length * ((rmTiming.periods && rmTiming.periods.length) || 9)),
      roomInCharge: (rDoc && (rDoc.inChargeName || rDoc.inCharge)) || '',
      semester: acad.semester || '',
      academicYear: academicYear,
      status: status,
      coordinatorName: curUser.fullName || curUser.name || '',
      principalName: inst.principalName || '',
      periods: rmTiming.periods,
      dualTimingSets: dualTimingSets,
      lunch: false,
      breaksAfter: rmTiming.breaksAfter,
      days: ttState.days,
      slots: mapTTPageSlots(rmMatching, ''),
    };
  }

  var secName = targetName || '';
  var secLower = secName.toLowerCase();
  var cDoc = classes.find(function (c) { return String(c.name || '').toLowerCase() === secLower; });
  var classId = cDoc ? String(cDoc._id || cDoc.id) : '';
  var cDept = cDoc && cDoc.deptId ? depts.find(function (d) { return String(d._id || d.id) === String(cDoc.deptId._id || cDoc.deptId); }) : null;
  var cTiming = resolveTTPageTimingConfig(cDoc);
  var secSlots = [];
  var seen = new Set();
  allEntries.forEach(function (x) {
    var xSec = String(x.section || '').trim().toLowerCase();
    var isDirect = xSec === secLower;
    var isComb = !isDirect && Array.isArray(x.combinedWith) && x.combinedWith.some(function (c) { return String(c || '').toLowerCase() === secLower; });
    if (!isDirect && !isComb) return;
    var k = x.day + '_' + x.period + '_' + (x.subject || '');
    if (seen.has(k)) return;
    seen.add(k);
    secSlots.push(isDirect ? x : Object.assign({}, x, { section: secName }));
  });
  var slotSourceRow = (ttState.slotSourceByEnv[ttState.env || 'production'] || []).find(function (st) {
    return (classId && String(st.classId || '') === String(classId)) ||
      (secName && String(st.className || '').toLowerCase() === secLower);
  });
  var refId = ttState.env === 'development'
    ? ((slotSourceRow && slotSourceRow.draftTrackId) || '')
    : ((slotSourceRow && slotSourceRow.headTrackId) || '');
  return {
    kind: 'class',
    title: secName,
    section: secName,
    classId: classId,
    department: (cDept && cDept.name) || (cDoc && cDoc.department) || '',
    year: (cDoc && (cDoc.yearLabel || cDoc.year)) || '',
    semester: (cDoc && (cDoc.sem || cDoc.semester)) || acad.semester || '',
    advisor: (cDoc && cDoc.advisorTeacherName) || '',
    academicYear: academicYear,
    status: status,
    ref: refId,
    hodName: (cDept && cDept.hodName) || '',
    coordinatorName: curUser.fullName || curUser.name || '',
    principalName: inst.principalName || '',
    periods: cTiming.periods,
    lunch: cTiming.lunch,
    breaksAfter: cTiming.breaksAfter,
    days: ttState.days,
    slots: mapTTPageSlots(secSlots, secName),
  };
}

async function fetchTTPageSectionFallback(classId, secName) {
  if (!classId) return [];
  var env = ttState.env || 'production';
  var envSuffix = env === 'development' ? '?env=development' : '';
  try {
    var sec = await apiCall('GET', '/timetable/section/' + encodeURIComponent(classId) + envSuffix);
    var slotsObj = (sec && sec.slots) || {};
    var flat = [];
    Object.keys(slotsObj).forEach(function (key) {
      var s = slotsObj[key];
      if (!s || s.isSpanContinuation || Number(s.spanIndex) > 0) return;
      flat.push({
        id: s._id || s.id || key,
        day: s.day || key.split('_')[0],
        period: s.period ? ('P' + s.period) : (key.split('_')[1] || 'P1'),
        duration: s.span || s.duration || 1,
        subject: s.subject || '',
        subjectId: s.subjectId || null,
        teacher: s.teacher || '',
        teacherId: s.teacherId || null,
        room: s.room || '',
        roomId: s.roomId || null,
        section: secName || sec.className || '',
        classId: classId,
        combinedWith: Array.isArray(s.combinedWith) ? s.combinedWith : [],
        type: (s.isLab || s.kind === 'lab' || s.type === 'Lab') ? 'Lab' : 'Theory',
      });
    });
    return flat;
  } catch (_) {
    return [];
  }
}

async function runTTPageExport(kind, copy, format, target) {
  if (!window.TimetableExport || typeof window.TimetableExport.exportTimetable !== 'function') {
    return showToast('Export library is still loading. Please try again in a moment.', 'warn');
  }
  await ensureTTPageSlotSource(false);
  var data = buildTTPageExportData(kind, target);
  if (!data.title) return showToast('Please select a ' + kind + ' first.', 'warn');
  if (kind === 'class' && (!data.slots || !data.slots.length) && data.classId) {
    var fallback = await fetchTTPageSectionFallback(data.classId, data.section || data.title);
    if (fallback.length) data.slots = mapTTPageSlots(fallback, data.section);
  }
  if (!data.slots || !data.slots.length) return showToast('No timetable slots found for ' + data.title + '.', 'warn');

  try {
    var out = await window.TimetableExport.exportTimetable({
      copy: copy === 'executive' ? 'executive' : 'sharable',
      format: format === 'pdf' ? 'pdf' : 'xlsx',
      data: data,
      settings: ttState.publicSettings || {},
      showCombined: true,
    });
    if (!window.MusterExport && out && out.fileName) {
      showToast('Downloaded ' + out.fileName + ' (' + out.trackId + ')', 'success');
    }
    loadTTExportHistory();
  } catch (err) {
    showToast((err && err.message) || 'Could not export timetable.', 'error');
  }
}

async function runTTPageBulkExport(opts) {
  if (!window.TimetableExport || typeof window.TimetableExport.exportBulkTimetable !== 'function') {
    return showToast('Export library is still loading. Please try again in a moment.', 'warn');
  }
  await ensureTTPageSlotSource(false);
  var bulkType = opts.bulkType || 'batch';
  var copy = opts.copy === 'executive' ? 'executive' : 'sharable';
  var format = opts.format === 'pdf' ? 'pdf' : 'xlsx';
  var md = ttState.masterData || {};
  var allClasses = md.classes || [];
  var allDepts = md.departments || [];
  var allRooms = md.rooms || [];
  var allEntries = getTTPageAllEntries();

  var resolvedBulkType = bulkType;
  var items = [];
  var classItems = [];
  var facultyItems = [];
  var title = '';
  var department = '';
  var sheetName = '';

  var matchDept = function (doc, deptSel, deptDoc) {
    if (deptSel === '__all__') return true;
    if (!doc) return false;
    var dId = String((doc.deptId && doc.deptId._id) || doc.deptId || '');
    var dName = String(doc.department || doc.deptCode || '').toLowerCase();
    if (deptDoc && dId && dId === String(deptDoc._id || deptDoc.id || '')) return true;
    if (deptDoc && dName && (dName === String(deptDoc.name || '').toLowerCase() || dName === String(deptDoc.code || '').toLowerCase())) return true;
    return dName === deptSel.toLowerCase();
  };

  if (bulkType === 'batch') {
    var batchSel = document.getElementById('tt-export-batch-select')?.value || '__all__';
    var normalizeBatchMatchKey = function (val) {
      var str = String(val || '').trim().replace(/[–/]/g, '-');
      var m = str.match(/^(\d{2,4})\s*-\s*(\d{2,4})$/);
      if (!m) return str;
      var century = Math.floor(new Date().getFullYear() / 100) * 100;
      var startYear = m[1].length === 2 ? (century + parseInt(m[1], 10)) : parseInt(m[1], 10);
      var endYear = m[2].length === 2 ? (Math.floor(startYear / 100) * 100 + parseInt(m[2], 10)) : parseInt(m[2], 10);
      if (endYear < startYear) endYear += 100;
      return startYear + '-' + endYear;
    };
    var secPool = allClasses.map(function (c) { return c.name; }).filter(Boolean);
    var matchingSecs = batchSel === '__all__'
      ? secPool
      : secPool.filter(function (sec) {
          var cDoc = allClasses.find(function (c) { return String(c.name || '').toLowerCase() === String(sec).toLowerCase(); });
          var cBatch = cDoc ? normalizeBatchMatchKey(cDoc.batch || cDoc.batchName || '') : '';
          var secPrefix = (String(sec).trim().match(/^(\d{2,4}\s*[-–/]\s*\d{2,4})/) || [])[1] || '';
          var secBatch = secPrefix ? normalizeBatchMatchKey(secPrefix) : '';
          return cBatch === batchSel || secBatch === batchSel || String(sec).trim().startsWith(batchSel);
        });
    if (!matchingSecs.length) return showToast('No classes found for the selected batch.', 'warn');
    items = matchingSecs.map(function (sec) { return buildTTPageExportData('class', sec); });
    title = batchSel === '__all__' ? 'All_Batches_Timetables' : ('Batch_' + batchSel + '_Timetables');
  } else if (bulkType === 'room-utilization') {
    var blockSel = document.getElementById('tt-export-room-block-select')?.value || '__by_block__';
    var roomPool = Array.from(new Set([].concat(
      allRooms.map(function (r) { return r.hallNo || r.name; }).filter(Boolean),
      allEntries.map(function (e) { return e.room; }).filter(Boolean)
    ))).sort(function (a, b) { return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }); });
    var filteredRooms = roomPool.map(function (rm) { return buildTTPageExportData('room', rm); });
    if (blockSel.indexOf('block:') === 0) {
      var targetBlk = blockSel.slice(6);
      filteredRooms = filteredRooms.filter(function (r) { return String(r.roomBuilding || r.department || '').trim().toLowerCase() === targetBlk.toLowerCase(); });
      resolvedBulkType = 'all-rooms';
      title = targetBlk + '_Room_Utilization';
      sheetName = targetBlk;
    } else if (blockSel === '__single_tab__') {
      resolvedBulkType = 'all-rooms';
      title = 'All_Rooms_Utilization';
      sheetName = 'All_Rooms_Load';
    } else {
      resolvedBulkType = 'rooms-by-block';
      title = 'Room_Utilization_By_Block';
    }
    if (!filteredRooms.length) return showToast('No rooms found for the selected block.', 'warn');
    items = filteredRooms;
  } else if (bulkType === 'department-matrix') {
    var deptSel = document.getElementById('tt-export-dept-select')?.value || '__all__';
    var deptDoc = deptSel !== '__all__'
      ? allDepts.find(function (d) { return String(d._id || d.id || '') === deptSel || String(d.name || '') === deptSel; })
      : null;
    department = (deptDoc && deptDoc.name) || (deptSel !== '__all__' ? deptSel : 'All Departments');
    var deptSecs = allClasses.map(function (c) { return c.name; }).filter(function (sec) {
      if (deptSel === '__all__') return true;
      var cDoc = allClasses.find(function (c) { return String(c.name || '').toLowerCase() === String(sec).toLowerCase(); });
      if (matchDept(cDoc, deptSel, deptDoc)) return true;
      var dCode = deptDoc ? String(deptDoc.code || deptDoc.shortName || '').toUpperCase() : '';
      return dCode && String(sec).toUpperCase().indexOf(dCode) !== -1;
    });
    classItems = deptSecs.map(function (sec) { return buildTTPageExportData('class', sec); });

    var facByKey = new Map();
    var addFac = function (rawName) {
      var nm = String(rawName || '').trim();
      if (!nm) return;
      var tDoc = (md.teachers || []).find(function (t) {
        var needle = nm.toLowerCase();
        return String(t.fullName || '').toLowerCase() === needle || String(t.name || '').toLowerCase() === needle;
      });
      if (deptSel !== '__all__' && !matchDept(tDoc, deptSel, deptDoc)) return;
      var key = tDoc ? String(tDoc._id || tDoc.id) : ('name:' + nm.toLowerCase());
      if (!facByKey.has(key)) facByKey.set(key, (tDoc && (tDoc.fullName || tDoc.name)) || nm);
    };
    (md.teachers || []).forEach(function (t) { addFac(t.fullName || t.name || ''); });
    allEntries.forEach(function (e) { addFac(e.teacher); });
    facultyItems = Array.from(facByKey.values()).sort(function (a, b) { return a.localeCompare(b); })
      .map(function (name) { return buildTTPageExportData('faculty', name); });

    if (!classItems.length && !facultyItems.length) return showToast('No classes or faculty found for the selected department.', 'warn');
    var deptSlug = (deptDoc && (deptDoc.code || deptDoc.shortName || deptDoc.name)) || (deptSel === '__all__' ? 'All_Dept' : deptSel);
    title = deptSlug + '_Department_Matrix';
  } else if (bulkType === 'all-faculty') {
    var facDeptSel = document.getElementById('tt-export-all-faculty-dept-select')?.value || '__all__';
    var facDeptDoc = facDeptSel !== '__all__'
      ? allDepts.find(function (d) { return String(d._id || d.id || '') === facDeptSel || String(d.name || '') === facDeptSel; })
      : null;
    department = (facDeptDoc && facDeptDoc.name) || (facDeptSel !== '__all__' ? facDeptSel : 'All Departments');
    var allFacByKey = new Map();
    var addAllFac = function (rawName) {
      var nm = String(rawName || '').trim();
      if (!nm) return;
      var tDoc = (md.teachers || []).find(function (t) {
        var needle = nm.toLowerCase();
        return String(t.fullName || '').toLowerCase() === needle || String(t.name || '').toLowerCase() === needle;
      });
      if (facDeptSel !== '__all__' && !matchDept(tDoc, facDeptSel, facDeptDoc)) return;
      var key = tDoc ? String(tDoc._id || tDoc.id) : ('name:' + nm.toLowerCase());
      if (!allFacByKey.has(key)) allFacByKey.set(key, (tDoc && (tDoc.fullName || tDoc.name)) || nm);
    };
    (md.teachers || []).forEach(function (t) { addAllFac(t.fullName || t.name || ''); });
    allEntries.forEach(function (e) { addAllFac(e.teacher); });
    items = Array.from(allFacByKey.values()).sort(function (a, b) { return a.localeCompare(b); })
      .map(function (name) { return buildTTPageExportData('faculty', name); });
    if (!items.length) return showToast('No faculty found for the selected department.', 'warn');
    resolvedBulkType = 'all-faculty';
    var facDeptSlug = (facDeptDoc && (facDeptDoc.code || facDeptDoc.shortName || facDeptDoc.name)) || (facDeptSel === '__all__' ? 'All_Dept' : facDeptSel);
    title = facDeptSlug + '_All_Faculty_Matrix';
    sheetName = 'All_Faculty_Matrix';
  }

  var allCheck = resolvedBulkType === 'department-matrix' ? classItems.concat(facultyItems) : items;
  if (!allCheck.some(function (it) { return it && Array.isArray(it.slots) && it.slots.length > 0; })) {
    return showToast('No timetable slots found to export.', 'warn');
  }

  try {
    var result = await window.TimetableExport.exportBulkTimetable({
      bulkType: resolvedBulkType,
      copy: copy,
      format: format,
      items: items,
      classItems: classItems,
      facultyItems: facultyItems,
      title: title,
      department: department,
      sheetName: sheetName,
      settings: ttState.publicSettings || {},
    });
    if (!window.MusterExport && result && result.fileName) {
      showToast('Downloaded ' + result.fileName + ' (' + result.count + ' items · ' + result.trackId + ')', 'success');
    }
    loadTTExportHistory();
  } catch (err) {
    showToast((err && err.message) || 'Bulk export failed.', 'error');
  }
}

window.loadTTExportHistory = loadTTExportHistory;
window.initTTExportTab = initTTExportTab;

// ── Account menu (shared sidebar) ── Profile keeps this page's own routing.
if (window.MusterSidebar) window.MusterSidebar.configure({ profile: openUserProfile });
