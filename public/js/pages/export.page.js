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
var ACTIVE_REPORT_STORAGE_KEY = 'muster_export_active_report';
var LEGACY_MODAL_DRAFT_KEY = 'muster_modal_draft:export:modal-report-config:new';

// ─── INIT
document.addEventListener('DOMContentLoaded', async function () {
  currentUser = getUser();
  if (!currentUser) return;

  setupUserProfile();
  updateTopDate();
  setInterval(updateTopDate, 30000);

  attachEventListeners();
  renderReportCards();
  setupDateRangeButtons();

  var urlParams = window.MusterRoute.legacyParams();
  var exportType = urlParams.get('type');
  var initialTab = urlParams.get('tab') || 'dash';
  var initParsed = window.MusterRoute && window.MusterRoute.parse(window.location.pathname, window.location.search);
  var isAuthzRoute = Boolean(initParsed && initParsed.legacyTab === 'authorize');
  var isReportPopRefresh = Boolean(initParsed && initParsed.popId === 'modal-report-config' && exportType !== 'timetable');

  // Remove stale cross-report modal draft saved under the shared #modal-report-config key
  try { window.sessionStorage.removeItem(LEGACY_MODAL_DRAFT_KEY); } catch (_) {}

  var filterPromise = null;
  if (!isAuthzRoute) {
    filterPromise = buildFilterOptions();
    if (isReportPopRefresh) {
      await filterPromise;
    }
  }

  if (exportType === 'timetable') {
    applyTimetableExportLock();
  } else if (window.PageRoutes) {
    window.PageRoutes.start(); // URL plan 7f: /export/timetable
  } else {
    nav(initialTab);
  }

  if (window._currentPage !== 'authorize') {
    await Promise.allSettled([
      filterPromise || buildFilterOptions(),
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
    var allowedTabs = ['class', 'teacher', 'tt', 'templates', 'history', 'authorize'];
    if (allowedTabs.indexOf(pageName) === -1) {
      pageName = 'tt';
    }
  }
  if (pageName === 'scheduled') {
    pageName = window.isTimetableScoped ? 'tt' : 'bulk';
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

var AUTHZ_RETURN_SECONDS = 10;
var _authzInFlight = false;
var _authzReturnTo = '';
var _authzLeaving = false;

// Back to the page the export was started from. A tab opened only for the export is closed instead.
function leaveExportAuthorize() {
  if (_authzLeaving) return;
  _authzLeaving = true;
  if (window.history.length > 1) window.history.back();
  else window.close();
  // Still here (nothing to go back to, or the browser kept the tab open): open that page directly
  setTimeout(function () {
    var known = /^\/(?![\/\\])/.test(_authzReturnTo) && !/^\/export\/authorize/i.test(_authzReturnTo);
    window.location.replace(known ? _authzReturnTo : '/home');
  }, 1200);
}

function startAuthzReturnCountdown() {
  var note = document.getElementById('authz-return-note');
  var left = AUTHZ_RETURN_SECONDS;
  function show() {
    if (note) note.textContent = 'Going back in ' + left + (left === 1 ? ' second…' : ' seconds…');
  }
  show();
  var timer = setInterval(function () {
    left -= 1;
    if (left > 0) { show(); return; }
    clearInterval(timer);
    leaveExportAuthorize();
  }, 1000);
}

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
  var backBtn = document.getElementById('authz-back-btn');
  if (backBtn) backBtn.onclick = leaveExportAuthorize;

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
    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, '', window.location.pathname || '/export/authorize');
    }

    var rawResult = settled[0];
    var res = rawResult.json;

    if (rawResult.ok && res && res.ok && res.data && res.data.allowed) {
      var info = res.data;
      _authzReturnTo = info.returnTo || '';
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
      var lastDlErr = '';

      async function triggerBlobDownload(blobObj) {
        var blobUrl = URL.createObjectURL(blobObj);
        if (dlBtn) {
          dlBtn.onclick = null;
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
        return true;
      }

      async function fetchExportBlob() {
        var attempts = 3;
        for (var i = 0; i < attempts; i++) {
          try {
            var fileRes = await fetch(downloadUrl, {
              credentials: 'include',
              headers: authToken ? { 'Authorization': 'Bearer ' + authToken } : {}
            });
            if (fileRes.ok) return await fileRes.blob();
            var errBody = await fileRes.json().catch(function () { return {}; });
            lastDlErr = (errBody && errBody.error) || ('HTTP ' + fileRes.status);
            if (fileRes.status !== 502 && fileRes.status !== 503 && fileRes.status !== 504) break;
          } catch (dlFetchErr) {
            lastDlErr = (dlFetchErr && dlFetchErr.message) || 'Network error (server may be restarting)';
          }
          if (i < attempts - 1) await new Promise(function (r) { setTimeout(r, 1200); });
        }
        return null;
      }

      try {
        var blob = clientBlob || await fetchExportBlob();
        if (blob) {
          downloadedOk = await triggerBlobDownload(blob);
        }
      } catch (_dlErr) {
        lastDlErr = (_dlErr && _dlErr.message) || lastDlErr;
      }

      if (downloadedOk) {
        var okMsg = 'Downloaded ' + finalFileName + (emailedFlag ? ' & emailed!' : '');
        if (typeof window.dbToast === 'function') {
          window.dbToast(okMsg, 'success');
        } else if (typeof dbToast === 'function') {
          dbToast(okMsg, 'success');
        }
        startAuthzReturnCountdown();
      } else {
        if (subEl) {
          subEl.textContent = 'Your file is ready, but the download did not start'
            + (lastDlErr ? ' (' + lastDlErr + ').' : '.')
            + ' Click Download File to retry.';
        }
        if (dlBtn) {
          dlBtn.textContent = 'Download File';
          dlBtn.href = '#';
          dlBtn.removeAttribute('download');
          dlBtn.style.display = 'inline-flex';
          dlBtn.onclick = async function (ev) {
            ev.preventDefault();
            dlBtn.style.pointerEvents = 'none';
            dlBtn.textContent = 'Downloading…';
            lastDlErr = '';
            var retryBlob = null;
            try {
              retryBlob = await fetchExportBlob();
              if (retryBlob) {
                await triggerBlobDownload(retryBlob);
                dlBtn.textContent = 'Download Again';
                if (subEl) subEl.textContent = 'Your document has been stamped with ' + resolvedTrackId + ' and downloaded.';
                if (typeof window.dbToast === 'function') window.dbToast('Downloaded ' + finalFileName, 'success');
                startAuthzReturnCountdown();
              } else {
                dlBtn.textContent = 'Retry Download';
                if (typeof window.dbToast === 'function') window.dbToast('Download failed: ' + (lastDlErr || 'server unavailable'), 'error');
              }
            } catch (retryErr) {
              dlBtn.textContent = 'Retry Download';
              if (typeof window.dbToast === 'function') window.dbToast('Download failed: ' + ((retryErr && retryErr.message) || 'server unavailable'), 'error');
            } finally {
              dlBtn.style.pointerEvents = '';
            }
          };
        }
      }
    } else {
      var denyErr = new Error((res && res.error) || 'Authorization denied');
      denyErr.refused = true;
      denyErr.details = (res && res.details) || {};
      throw denyErr;
    }
  } catch (err) {
    // A refusal is only a message: the account and the session stay as they are
    var details = (err && err.details) || {};
    var refused = Boolean(err && err.refused);
    var label = details.expired ? 'Code Expired' : (refused ? 'Not Allowed' : 'Export Failed');
    _authzReturnTo = details.returnTo || _authzReturnTo;
    if (cardEl) cardEl.classList.add('is-err');
    if (orbEl) orbEl.classList.add('is-err');
    if (orbGlyphEl) orbGlyphEl.textContent = '✕';
    setAuthzStep(refused ? 2 : 3, 'err');
    if (refused) setAuthzStep(3, ''); // the timed animation may have started it already
    setAuthzProgress(100, label);
    setAuthzBadge('err', label);
    if (titleEl) titleEl.textContent = refused ? 'This export was not allowed' : 'The export could not be completed';
    if (subEl) subEl.textContent = (err && err.message) || 'You do not have permission to export this document.';
    if (detailsEl) {
      detailsEl.textContent = refused && !details.expired
        ? 'No file was downloaded, and your account is not affected. Ask your administrator if you need this export.'
        : 'No file was downloaded. Go back and click Export again.';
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
// ═══════════════════════════════════════════════════════════════════════════
// EAMS v3.8 ADAPTIVE EXPORT CENTER ENGINE (24 Non-Timetable Cards · Zero CSV)
// ═══════════════════════════════════════════════════════════════════════════

var historyTotalPages = 1;
function setupDateRangeButtons() { /* Adaptive per-card date controls bind in buildAdaptiveModalUI */ }

var V38_FORMAT_META = {
  pdf:  { value: 'pdf',  name: 'PDF Document', sub: 'Formatted & Printable', icon: 'file-text' },
  xlsx: { value: 'xlsx', name: 'Excel (.xlsx)', sub: 'Multi-Sheet & Formulas', icon: 'grid' },
  zip:  { value: 'zip',  name: 'ZIP Package',  sub: 'Bundled Files + Manifest', icon: 'folder' }
};

var LEGACY_REPORT_TITLES = {
  'dept-subject-comparison': 'Department Subject Comparison',
  'scheduled-monthly-defaulters': 'Monthly Defaulters Dispatch'
};

var DASH_SHORTCUT_KEYS = ['student-complete', 'class-daily-register', 'class-defaulters', 'bulk-hod-pack'];

var REPORT_SCHEMAS = {
  // ── TAB 1: STUDENT REPORTS (4) ──
  'student-complete': {
    tab: 'student',
    icon: 'clipboard-list',
    title: 'Complete Student Report',
    subtitle: 'Full student dossier with subject breakdown, approved OD/Leave log, primary guardian name, and trust status.',
    headerTier: 1,
    formats: ['pdf'],
    defaultFormat: 'pdf',
    dateMode: 'none',
    fields: ['department', 'class', 'student', 'semester'],
    required: ['student'],
    textInputs: [
      { key: 'reportingPeriod', label: 'Reporting Period Label (optional)', placeholder: 'e.g. Semester V / December 2026' }
    ],
    toggles: [
      { key: 'includeGuardians', label: 'Include Guardian Name & Relation', default: true },
      { key: 'includeOdLeave',   label: 'Include Approved OD & Leave Log', default: true },
      { key: 'includeTrust',     label: 'Include Trust Score & Device Band', default: true }
    ]
  },
  'student-summary': {
    tab: 'student',
    icon: 'grid',
    title: 'Student Attendance Summary',
    subtitle: 'Scoped student roster with period counts, OD/Leave days, adjustments, and eligibility standing.',
    headerTier: 2,
    formats: ['xlsx', 'pdf'],
    defaultFormat: 'xlsx',
    dateMode: 'none',
    fields: ['department', 'year', 'batch', 'class', 'semester'],
    selects: [
      { key: 'studentStatus', label: 'Student Status', options: [['all', 'All Students'], ['active', 'Active Only'], ['arrear', 'Arrear Only']] },
      { key: 'sortBy', label: 'Sort Order', options: [['registerNo', 'Register No (Asc)'], ['pct_asc', 'Attendance % (Lowest First)'], ['pct_desc', 'Attendance % (Highest First)']] }
    ],
    columns: [
      { key: 'residency',     label: 'Residency (Hosteller/Day Scholar)' },
      { key: 'gender',        label: 'Gender' },
      { key: 'trustBand',     label: 'Trust Band' }
    ]
  },
  'student-subject-history': {
    tab: 'student',
    icon: 'book-open',
    title: 'Student Subject-Wise History',
    subtitle: 'Chronological period-by-period audit with faculty, substitution, marking method, and OD/Leave source.',
    headerTier: 2,
    formats: ['xlsx', 'pdf'],
    defaultFormat: 'xlsx',
    dateMode: 'range',
    fields: ['department', 'class', 'student', 'subject'],
    required: ['student'],
    selects: [
      { key: 'attendanceStatus', label: 'Session Filter', options: [['all', 'All Logged Periods'], ['absent', 'Absent Periods Only'], ['od_leave', 'OD & Leave Periods Only']] }
    ],
    toggles: [
      { key: 'showMethodAndTopic', label: 'Show Marking Method (QR/QuickPass/Manual) & Topic Covered', default: true }
    ]
  },
  'student-parent-report': {
    tab: 'student',
    icon: 'users',
    title: 'Parent Official Attendance Report',
    subtitle: 'Formal institutional letter addressed to primary guardian with subject breakdown and acknowledgement slip.',
    headerTier: 1,
    formats: ['pdf'],
    defaultFormat: 'pdf',
    dateMode: 'none',
    fields: ['department', 'class', 'student', 'semester'],
    required: ['student'],
    threshold: { default: 75, label: 'Minimum Required Attendance (%)' },
    textInputs: [
      { key: 'reportingPeriod', label: 'Reporting Period Label', placeholder: 'e.g. Internal Assessment I / December 2026' }
    ],
    toggles: [
      { key: 'includeRemarks', label: 'Include Class Advisor Remarks Box', default: true },
      { key: 'includeAckSlip', label: 'Include Tear-Off Parent Acknowledgement Slip', default: true }
    ]
  },

  // ── TAB 2: CLASS REPORTS (5) ──
  'class-daily-register': {
    tab: 'class',
    icon: 'calendar',
    title: 'Daily Attendance Register',
    subtitle: 'Traditional period-wise daily muster grid (P / AB / OD / L) with period schedule key.',
    headerTier: 1,
    formats: ['pdf', 'xlsx'],
    defaultFormat: 'pdf',
    dateMode: 'single',
    fields: ['department', 'class'],
    required: ['class'],
    toggles: [
      { key: 'showPeriodMetadata', label: 'Include Period Subject, Faculty & Marking Method Key', default: true },
      { key: 'absenteesOnly',      label: 'Show Absentees Only', default: false }
    ]
  },
  'class-monthly-register': {
    tab: 'class',
    icon: 'calendar',
    title: 'Monthly Attendance Register',
    subtitle: 'Working-day attendance grid (1–31) aligned with live Attendance Registry totals and cumulative semester %.',
    headerTier: 1,
    formats: ['xlsx'],
    defaultFormat: 'xlsx',
    dateMode: 'month',
    fields: ['department', 'class'],
    required: ['class'],
    toggles: [
      { key: 'includeSemPct', label: 'Include Cumulative Semester % Column', default: true }
    ]
  },
  'class-semester': {
    tab: 'class',
    icon: 'book-open',
    title: 'Semester Consolidated Class Report',
    subtitle: 'Master subject-wise attendance matrix across the full semester with exam eligibility bands.',
    headerTier: 1,
    formats: ['xlsx', 'pdf'],
    defaultFormat: 'xlsx',
    dateMode: 'none',
    fields: ['department', 'class', 'semester'],
    required: ['class'],
    threshold: { default: 75, label: 'Exam Eligibility Cutoff (%)' },
    toggles: [
      { key: 'includeAdjustments', label: 'Apply Approved Attendance Adjustments (Adj. %)', default: true },
      { key: 'includeEligibility', label: 'Include Exam Eligibility Column (Eligible / Condonation / Detained)', default: true }
    ]
  },
  'class-defaulters': {
    tab: 'class',
    icon: 'alert-triangle',
    title: 'Low Attendance Defaulters List',
    subtitle: 'Students below threshold with shortage %, recovery classes needed, lowest subjects, and primary guardian name.',
    headerTier: 1,
    formats: ['pdf', 'xlsx'],
    defaultFormat: 'pdf',
    dateMode: 'none',
    fields: ['department', 'year', 'batch', 'class', 'semester'],
    threshold: { default: 75, label: 'Shortage Threshold (%)' },
    selects: [
      { key: 'severity', label: 'Severity Tier', options: [['all', 'All Below Threshold'], ['condonation', 'Condonation Band Only (65–74%)'], ['critical', 'Critical Detention Only (<65%)']] }
    ],
    textInputs: [
      { key: 'reportingPeriod', label: 'Notice Month / Period Label (optional)', placeholder: 'e.g. December 2026 Monthly Notice' }
    ],
    toggles: [
      { key: 'includeRecovery',      label: 'Calculate Exact Classes Needed to Recover', default: true },
      { key: 'includeWorstSubjects', label: 'Include Lowest 2 Subjects per Student', default: true },
      { key: 'includeGuardian',      label: 'Include Primary Guardian Name', default: true }
    ]
  },
  'class-perfect-attendance': {
    tab: 'class',
    icon: 'trophy',
    title: 'Perfect Attendance & Honor Roll',
    subtitle: 'Merit commendation roll distinguishing pure physical presence vs. approved OD.',
    headerTier: 1,
    formats: ['pdf'],
    defaultFormat: 'pdf',
    dateMode: 'none',
    fields: ['department', 'year', 'batch', 'class', 'semester'],
    threshold: { default: 100, label: 'Minimum Honor Cutoff (%)' },
    toggles: [
      { key: 'countOdAsPresent', label: 'Count Approved On-Duty (OD) as Present', default: true }
    ]
  },

  // ── TAB 3: SUBJECT REPORTS (3) ──
  'subject-summary': {
    tab: 'subject',
    icon: 'file-text',
    title: 'Subject Attendance Summary',
    subtitle: 'Delivery progress, planned vs. conducted periods, component filter, and attendance ranking across subjects.',
    headerTier: 2,
    formats: ['xlsx', 'pdf'],
    defaultFormat: 'xlsx',
    dateMode: 'range',
    fields: ['department', 'semester', 'subject'],
    selects: [
      { key: 'component', label: 'Subject Component', options: [['all', 'All Components'], ['theory', 'Theory Only'], ['lab', 'Lab Only'], ['blend', 'Blended Only']] },
      { key: 'sortBy', label: 'Sort Order', options: [['course_code', 'Course Code (A–Z)'], ['avg_asc', 'Lowest Attendance % First'], ['sessions_desc', 'Sessions Conducted (Desc)']] }
    ]
  },
  'subject-performance': {
    tab: 'subject',
    icon: 'trend-up',
    title: 'Subject Performance & Section Comparison',
    subtitle: 'Cross-section attendance distribution bands and lowest-performing student roster for a subject.',
    headerTier: 2,
    formats: ['xlsx', 'pdf'],
    defaultFormat: 'xlsx',
    dateMode: 'range',
    fields: ['department', 'semester', 'subject'],
    required: ['subject'],
    toggles: [
      { key: 'includeBands',        label: 'Include Student Distribution Bands (≥90 / 75–89 / 65–74 / <65)', default: true },
      { key: 'includeTopAbsentees', label: 'Include Student Roster (Lowest Attendance First)', default: true }
    ]
  },
  'subject-trend': {
    tab: 'subject',
    icon: 'trend-up',
    title: 'Subject Attendance Trend',
    subtitle: 'Time-series attendance trajectory grouped by day, week, or month with topic and substitution flags.',
    headerTier: 2,
    formats: ['pdf', 'xlsx'],
    defaultFormat: 'pdf',
    dateMode: 'range',
    fields: ['department', 'subject', 'class'],
    required: ['subject'],
    selects: [
      { key: 'grouping', label: 'Time Bucket Grouping', options: [['weekly', 'Weekly Buckets'], ['daily', 'Daily Breakdown'], ['monthly', 'Monthly Summary']] }
    ],
    toggles: [
      { key: 'flagSubstitutions', label: 'Track & Flag Substitution Periods', default: true },
      { key: 'includeTopics',     label: 'Include Period Topics Covered', default: true }
    ]
  },

  // ── TAB 4: TEACHER REPORTS (3) ──
  'teacher-summary': {
    tab: 'teacher',
    icon: 'graduation-cap',
    title: 'Faculty Profile & Workload Summary',
    subtitle: 'Assigned theory/lab workload checked against WorkloadPolicy limits, plus substitutions and approved leaves.',
    headerTier: 1,
    formats: ['xlsx', 'pdf'],
    defaultFormat: 'xlsx',
    dateMode: 'range',
    fields: ['department', 'teacher', 'semester'],
    toggles: [
      { key: 'compareWorkloadPolicy', label: 'Compare Against Designation WorkloadPolicy Limits', default: true },
      { key: 'includeLeaveAndSubs',   label: 'Include Faculty Leave & Substitution Counts', default: true }
    ]
  },
  'teacher-classes': {
    tab: 'teacher',
    icon: 'grid',
    title: 'Class & Subject Allocation Log',
    subtitle: 'Detailed class-subject assignments with room numbers, scheduled vs. marked counts, and compliance %.',
    headerTier: 2,
    formats: ['xlsx', 'pdf'],
    defaultFormat: 'xlsx',
    dateMode: 'range',
    fields: ['department', 'teacher', 'semester'],
    toggles: [
      { key: 'includeRooms',      label: 'Include Hall / Room Numbers', default: true },
      { key: 'includeCompliance', label: 'Include Marking Compliance %', default: true }
    ]
  },
  'teacher-attendance-analysis': {
    tab: 'teacher',
    icon: 'file-text',
    title: 'Faculty Marking Method Audit',
    subtitle: 'Breakdown of Live QR, QuickPass, Manual, Rep Share, Admin Edit, substitutions, and unfinalized sessions.',
    headerTier: 2,
    formats: ['pdf'],
    defaultFormat: 'pdf',
    dateMode: 'range',
    fields: ['department', 'teacher'],
    selects: [
      { key: 'markingMethod', label: 'Marking Method Filter', options: [['all', 'All Methods'], ['qr', 'Live QR Only'], ['quickpass', 'QuickPass Code Only'], ['manual', 'Manual Only'], ['admin', 'Admin Edit Only']] }
    ],
    toggles: [
      { key: 'includeSubstitutionAudit', label: 'Include Direct vs. Substitution & Drift Columns', default: true },
      { key: 'includeUnfinalized',       label: 'Attach Unfinalized / Flagged Sessions Sheet', default: true }
    ]
  },

  // ── TAB 5: DEPARTMENT REPORTS (3) ──
  'dept-summary': {
    tab: 'dept',
    icon: 'building2',
    title: 'Department Executive Summary',
    subtitle: 'HOD/Principal executive briefing with intake demographics, attendance bands, OD/Leave volume, and class rollup.',
    headerTier: 1,
    formats: ['pdf', 'xlsx'],
    defaultFormat: 'pdf',
    dateMode: 'none',
    fields: ['department', 'semester'],
    threshold: { default: 75, label: 'Shortage Benchmark (%)' },
    textInputs: [
      { key: 'reportingPeriod', label: 'Review Period Label (optional)', placeholder: 'e.g. Odd Semester 2026–27' }
    ]
  },
  'dept-class-comparison': {
    tab: 'dept',
    icon: 'grid',
    title: 'Department Class Comparison',
    subtitle: 'Side-by-side 18-column ranking of classes across attendance average, finalization compliance, and defaulter rate.',
    headerTier: 1,
    formats: ['xlsx'],
    defaultFormat: 'xlsx',
    dateMode: 'range',
    fields: ['department', 'year', 'batch', 'semester'],
    threshold: { default: 75, label: 'Defaulter Threshold (%)' },
    selects: [
      { key: 'sortBy', label: 'Ranking Sort Order', options: [['avg_desc', 'Average Attendance % (Highest First)'], ['defaulters_desc', 'Defaulter Count (Highest First)'], ['year_section', 'Year & Section Order']] }
    ]
  },
  'scheduled-weekly-attendance': {
    tab: 'dept',
    icon: 'timer',
    title: 'Weekly Operations Digest',
    subtitle: '7-day attendance KPIs, unfinalized sessions alert, and newly at-risk students for HODs and coordinators.',
    headerTier: 2,
    formats: ['pdf', 'xlsx'],
    defaultFormat: 'pdf',
    dateMode: 'single',
    dateLabel: 'Week Ending Date',
    fields: ['department', 'class'],
    threshold: { default: 75, label: 'At-Risk Threshold (%)' }
  },

  // ── TAB 6: BULK PACKS & ARCHIVES (4) ──
  'bulk-parent-pack': {
    tab: 'bulk',
    icon: 'folder',
    title: 'Bulk Parent Reports Pack',
    subtitle: 'Generate individualized parent letters for an entire class as a ZIP + Dispatch Index or a single combined PDF.',
    headerTier: 1,
    formats: ['zip', 'pdf'],
    defaultFormat: 'zip',
    dateMode: 'none',
    fields: ['department', 'class', 'semester'],
    required: ['class'],
    threshold: { default: 75, label: 'Shortage Cutoff (%)' },
    selects: [
      { key: 'studentScope', label: 'Target Students', options: [['all', 'All Students in Class'], ['defaulters', 'Defaulters Only (< Cutoff)']] }
    ],
    textInputs: [
      { key: 'reportingPeriod', label: 'Reporting Period Label', placeholder: 'e.g. Monthly Review — Dec 2026' }
    ]
  },
  'bulk-class-pack': {
    tab: 'bulk',
    icon: 'folder',
    title: 'Bulk Class Registers Pack',
    subtitle: 'Bundle monthly registers, semester matrices, and defaulter lists across scoped classes in one ZIP or multi-tab workbook.',
    headerTier: 1,
    formats: ['zip', 'xlsx'],
    defaultFormat: 'zip',
    dateMode: 'month',
    fields: ['department', 'year', 'batch'],
    packModules: [
      { key: 'monthly',    label: 'Monthly Attendance Registers', default: true },
      { key: 'semester',   label: 'Semester Consolidated Matrices', default: true },
      { key: 'defaulters', label: 'Low Attendance Defaulters Lists', default: true }
    ],
    selects: [
      { key: 'innerFormat', label: 'File Format Inside ZIP', options: [['xlsx', 'Excel (.xlsx)'], ['pdf', 'PDF Documents'], ['both', 'Both Excel & PDF']] }
    ]
  },
  'bulk-hod-pack': {
    tab: 'bulk',
    icon: 'file-text',
    title: 'HOD Department Executive Pack',
    subtitle: 'Governance bundle combining dept summary, class/subject benchmarks, defaulters, workload, and marking audit.',
    headerTier: 1,
    formats: ['zip', 'pdf', 'xlsx'],
    defaultFormat: 'zip',
    dateMode: 'range',
    fields: ['department', 'semester'],
    packModules: [
      { key: 'dept-summary',       label: 'Department Executive Summary', default: true },
      { key: 'class-comparison',   label: 'Class Comparison & Ranking', default: true },
      { key: 'subject-comparison', label: 'Subject Comparison', default: true },
      { key: 'defaulters',         label: 'Consolidated Defaulters List', default: true },
      { key: 'teacher-workload',   label: 'Faculty Workload Summary', default: true },
      { key: 'teacher-audit',      label: 'Faculty Marking Compliance Audit', default: true }
    ]
  },
  'scheduled-semester-archive': {
    tab: 'bulk',
    icon: 'save',
    title: 'Semester End Compliance Archive',
    subtitle: 'Signed end-of-term ZIP bundle with dept summary, exam eligibility, faculty audits, semester matrices, and SHA-256 manifest.',
    headerTier: 1,
    formats: ['zip', 'xlsx'],
    defaultFormat: 'zip',
    dateMode: 'none',
    fields: ['department', 'academicYear', 'semester'],
    packModules: [
      { key: 'dept-summary',      label: 'Department Executive Summary', default: true },
      { key: 'eligibility-list',  label: 'Final Exam Eligibility & Defaulters', default: true },
      { key: 'faculty-workload',  label: 'Faculty Workload Summary', default: true },
      { key: 'marking-audit',     label: 'Faculty Marking Compliance Log', default: true },
      { key: 'semester-matrices', label: 'All Class Semester Matrices', default: true }
    ]
  }
};

function getDateBasisLabel(dateMode) {
  if (dateMode === 'single') return 'Single Date';
  if (dateMode === 'month') return 'Monthly';
  if (dateMode === 'range') return 'Date Range';
  return 'Cumulative Sem';
}

function getRequiredChipLabel(required) {
  var reqs = Array.isArray(required) ? required : [];
  if (!reqs.length) return 'Optional Scope';
  var map = { student: 'Student *', class: 'Class *', subject: 'Subject *', teacher: 'Faculty *', department: 'Dept *' };
  return reqs.map(function (r) { return map[r] || (r + ' *'); }).join(', ');
}

function buildReportCardHtml(reportType, schema) {
  var fmts = Array.isArray(schema.formats) && schema.formats.length ? schema.formats : ['pdf'];
  var fmtPills = fmts.map(function (f) {
    var up = String(f).toUpperCase();
    var cls = f === 'pdf' ? 'badge-pdf' : (f === 'zip' ? 'badge-zip' : 'badge-excel');
    return '<span class="card-badge ' + cls + '">' + escHtml(up) + '</span>';
  }).join('');
  var tierLabel = schema.headerTier === 1 ? 'Tier 1 Official' : 'Tier 2 Compact';
  var basisLabel = getDateBasisLabel(schema.dateMode);
  var reqLabel = getRequiredChipLabel(schema.required);
  var hasReq = Array.isArray(schema.required) && schema.required.length > 0;
  return '' +
    '<article class="ec-report-card" data-report="' + escHtml(reportType) + '">' +
      '<div class="card-top">' +
        '<div class="report-icon"><re-icon icon="' + escHtml(schema.icon || 'file-text') + '"></re-icon></div>' +
        '<div class="ec-fmt-pills">' + fmtPills + '</div>' +
      '</div>' +
      '<h4 class="report-name">' + escHtml(schema.title) + '</h4>' +
      '<p class="report-desc">' + escHtml(schema.subtitle) + '</p>' +
      '<div class="ec-card-meta">' +
        '<span class="ec-meta-chip ec-meta-tier">' + escHtml(tierLabel) + '</span>' +
        '<span class="ec-meta-chip">' + escHtml(basisLabel) + '</span>' +
        '<span class="ec-meta-chip' + (hasReq ? ' ec-meta-req' : '') + '">' + escHtml(reqLabel) + '</span>' +
      '</div>' +
      '<div class="card-footer">' +
        '<button type="button" class="btn-generate" onclick="openReportConfig(\'' + escHtml(reportType) + '\')">Configure &amp; Export <re-icon icon="arrow-right"></re-icon></button>' +
      '</div>' +
    '</article>';
}

function renderReportCards() {
  var tabs = ['student', 'class', 'subject', 'teacher', 'dept', 'bulk'];
  var grouped = {};
  tabs.forEach(function (t) { grouped[t] = []; });

  Object.keys(REPORT_SCHEMAS).forEach(function (key) {
    var sc = REPORT_SCHEMAS[key];
    if (sc && sc.tab && grouped[sc.tab]) grouped[sc.tab].push(buildReportCardHtml(key, sc));
  });

  tabs.forEach(function (t) {
    var grid = document.getElementById('grid-' + t);
    if (grid) grid.innerHTML = grouped[t].join('');
  });

  var dashGrid = document.getElementById('dash-shortcuts-grid');
  if (dashGrid) {
    dashGrid.innerHTML = DASH_SHORTCUT_KEYS
      .filter(function (k) { return Boolean(REPORT_SCHEMAS[k]); })
      .map(function (k) { return buildReportCardHtml(k, REPORT_SCHEMAS[k]); })
      .join('');
  }
}

// ─── EVENT LISTENERS ────────────────────────────────────────────────────────
function attachEventListeners() {
  var searchInput = document.getElementById('export-search');
  if (searchInput) searchInput.addEventListener('input', filterReportCards);

  var btnClear = document.getElementById('btn-clear-filters');
  if (btnClear) btnClear.addEventListener('click', clearFilters);

  var histSearch = document.getElementById('history-search');
  if (histSearch) histSearch.addEventListener('input', applyHistorySearchFilter);
  ['history-filter-format', 'history-filter-status'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('change', function () { loadHistory(1); });
  });
  var histReset = document.getElementById('btn-history-filter-reset');
  if (histReset) {
    histReset.addEventListener('click', function () {
      var sEl = document.getElementById('history-search');
      var fEl = document.getElementById('history-filter-format');
      var stEl = document.getElementById('history-filter-status');
      if (sEl) sEl.value = '';
      if (fEl) fEl.value = 'all';
      if (stEl) stEl.value = 'all';
      loadHistory(1);
    });
  }

  var btnPrev = document.getElementById('btn-history-prev');
  var btnNext = document.getElementById('btn-history-next');
  if (btnPrev) btnPrev.addEventListener('click', function () { if (historyPage > 1) loadHistory(historyPage - 1); });
  if (btnNext) btnNext.addEventListener('click', function () { if (historyPage < historyTotalPages) loadHistory(historyPage + 1); });

  var btnRefresh = document.getElementById('btn-refresh-dashboard');
  if (btnRefresh) {
    btnRefresh.addEventListener('click', function () {
      loadDashboard();
      if (window._currentPage === 'history') loadHistory(historyPage);
      if (window._currentPage === 'templates') loadTemplates();
    });
  }

  document.querySelectorAll('.modal-bg').forEach(function (bg) {
    bg.addEventListener('click', function (e) {
      if (e.target === bg) closeModal(bg.id);
    });
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-bg.open').forEach(function (m) { closeModal(m.id); });
    }
  });

  // Close any fixed-position SearchableDropdown popover & clear remembered reportType when #modal-report-config closes
  var cfgModalBg = document.getElementById('modal-report-config');
  if (cfgModalBg && window.MutationObserver) {
    var cfgWasOpen = cfgModalBg.classList.contains('open');
    new MutationObserver(function () {
      var isOpen = cfgModalBg.classList.contains('open');
      if (cfgWasOpen && !isOpen) {
        if (window.SearchableDropdown) window.SearchableDropdown.closeAll();
        try { window.sessionStorage.removeItem(ACTIVE_REPORT_STORAGE_KEY); } catch (_) {}
      }
      cfgWasOpen = isOpen;
    }).observe(cfgModalBg, { attributes: true, attributeFilter: ['class'] });
  }
}

// ─── SEARCH & DASHBOARD CARD FILTERING ──────────────────────────────────────
function filterReportCards() {
  var query = (document.getElementById('export-search')?.value || '').trim().toLowerCase();
  var resultsSection = document.getElementById('dashboard-search-results');
  var resultsGrid = document.getElementById('search-results-grid');
  var resultsCount = document.getElementById('search-results-count');
  var recentSection = document.getElementById('section-recent-exports');

  if (!resultsSection || !resultsGrid) return;

  if (!query) {
    resultsSection.style.display = 'none';
    if (recentSection) recentSection.style.display = 'block';
    return;
  }

  if (recentSection) recentSection.style.display = 'none';
  resultsSection.style.display = 'block';
  resultsGrid.innerHTML = '';

  // Search canonically over REPORT_SCHEMAS (zero duplicate dashboard shortcut matches)
  var matched = 0;
  var html = [];

  Object.keys(REPORT_SCHEMAS).forEach(function (key) {
    var sc = REPORT_SCHEMAS[key];
    var hay = [
      sc.title || '',
      sc.subtitle || '',
      key,
      sc.tab || '',
      (sc.formats || []).join(' ')
    ].join(' ').toLowerCase();
    if (hay.indexOf(query) !== -1) {
      html.push(buildReportCardHtml(key, sc));
      matched++;
    }
  });

  resultsGrid.innerHTML = matched
    ? html.join('')
    : '<div class="ec-empty-state"><div class="empty-title">No matching reports</div><div class="empty-desc">Try searching by student, class, defaulter, faculty, department, or archive.</div></div>';

  if (resultsCount) {
    resultsCount.textContent = matched + ' matching report' + (matched === 1 ? '' : 's') + ' found for "' + query + '"';
  }
}

// ─── DASHBOARD STATS & RECENT EXPORTS ───────────────────────────────────────
async function loadDashboard() {
  try {
    var res = await apiCall('GET', '/export/dashboard');
    var data = res.data || res;
    var stats = data.stats || {};

    var elMonth = document.getElementById('stat-exports-month') || document.getElementById('stat-this-month');
    var elTotal = document.getElementById('stat-total-exports');
    var elTemplates = document.getElementById('stat-templates') || document.getElementById('stat-templates-count');
    var elPopular = document.getElementById('stat-popular-type') || document.getElementById('stat-popular-report');

    if (elMonth) elMonth.textContent = stats.exportsThisMonth ?? 0;
    if (elTotal) elTotal.textContent = stats.totalExports ?? 0;
    if (elTemplates) elTemplates.textContent = stats.templatesCount ?? 0;
    if (elPopular) elPopular.textContent = stats.popularReportType ? formatReportName(stats.popularReportType) : '—';

    renderRecentExports(data.recentExports || []);
  } catch (err) {
    console.warn('Dashboard load error:', err);
  }
}

function renderRecentExports(exports) {
  var list = document.getElementById('recent-exports-list');
  if (!list) return;

  if (!exports || !exports.length) {
    list.innerHTML = '<div class="ec-empty-state"><div class="empty-title">No recent exports</div><div class="empty-desc">Select any report card to configure and download your first v3.8 tracked document.</div></div>';
    return;
  }

  list.innerHTML = exports.map(function (item) {
    var fmt = String(item.format || 'pdf').toUpperCase();
    var badgeCls = fmt === 'PDF' ? 'badge-pdf' : (fmt === 'ZIP' ? 'badge-zip' : 'badge-excel');
    var track = item.exportTrackId || item._id;
    return '' +
      '<div class="ec-recent-item">' +
        '<div class="recent-info">' +
          '<div class="recent-title">' + escHtml(formatReportName(item.reportType)) + '</div>' +
          '<div class="recent-meta">' +
            '<code>' + escHtml(track) + '</code> · ' +
            '<span class="card-badge ' + badgeCls + '">' + escHtml(fmt) + '</span> · ' +
            escHtml(formatDate(item.generatedAt)) + ' · ' + (item.recordCount || 0) + ' records' +
          '</div>' +
        '</div>' +
        '<button type="button" class="btn-secondary" onclick="downloadExport(\'' + escHtml(track) + '\')"><re-icon icon="download" size="14"></re-icon> Download</button>' +
      '</div>';
  }).join('');
}

// ─── LIVE v3.8 FILTER OPTIONS LOADER ────────────────────────────────────────
async function buildFilterOptions() {
  try {
    var res = await apiCall('GET', '/export/filter-options');
    var data = res.data || res || {};
    filterOptions = {
      departments: data.departments || [],
      years: data.years || [1, 2, 3, 4],
      batches: data.batches || [],
      semesters: data.semesters || [1, 2, 3, 4, 5, 6, 7, 8],
      sections: data.sections || ['A', 'B', 'C'],
      academicYears: data.academicYears || [],
      classes: data.classes || [],
      teachers: data.teachers || [],
      subjects: data.subjects || [],
      students: data.students || []
    };

    // If the report config modal is already open while options finish loading, hydrate its dropdowns immediately
    var cfgModal = document.getElementById('modal-report-config');
    if (cfgModal && (cfgModal.classList.contains('open') || cfgModal.style.display === 'flex')) {
      populateConfigScopeSelects(null);
      refreshCascadingOptions(true);
      if (window.SearchableDropdown) {
        cfgModal.querySelectorAll('select').forEach(function (sel) {
          window.SearchableDropdown.sync(sel);
        });
      }
    }
  } catch (err) {
    console.warn('Could not load v3.8 export filter options:', err);
  }
}

function populateConfigScopeSelects(presetFilters) {
  var pf = presetFilters || {};
  var pick = function (id, presetVal) {
    if (presetVal !== undefined && presetVal !== null && presetVal !== '') return presetVal;
    var el = document.getElementById(id);
    return el ? (el.value || '') : '';
  };
  var depts = filterOptions.departments || [];
  var deptVal = pick('config-department', pf.departmentId);
  if (!deptVal && depts.length === 1) deptVal = String(depts[0]._id || '');
  populateSelect('config-department', depts.map(function (d) {
    return { value: d._id, label: d.label || d.name, code: d.code || '' };
  }), deptVal, 'All Departments');
  populateSelect('config-year', (filterOptions.years || []).map(function (y) {
    return { value: String(y), label: 'Year ' + y };
  }), pick('config-year', pf.year), 'All Years');
  populateSelect('config-batch', (filterOptions.batches || []).map(function (b) {
    return { value: b, label: b };
  }), pick('config-batch', pf.batch), 'All Batches');
  populateSelect('config-semester', (filterOptions.semesters || []).map(function (s) {
    return { value: String(s), label: 'Semester ' + s };
  }), pick('config-semester', pf.semester), 'All Semesters');
  populateSelect('config-academic-year', (filterOptions.academicYears || []).map(function (a) {
    return { value: String(a), label: String(a) };
  }), pick('config-academic-year', pf.academicYear), 'Current Academic Year');
}

function populateSelect(elementId, options, selectedValue, defaultLabel) {
  var el = document.getElementById(elementId);
  if (!el) return;
  var html = defaultLabel !== null ? '<option value="">' + escHtml(defaultLabel || 'All') + '</option>' : '';
  (options || []).forEach(function (o) {
    var val = typeof o === 'object' ? String(o.value ?? o._id ?? '') : String(o);
    var lbl = typeof o === 'object' ? String(o.label ?? o.name ?? val) : String(o);
    var sel = (selectedValue && String(selectedValue) === val) ? ' selected' : '';
    var attrs = '';
    if (o && typeof o === 'object') {
      if (o.badge) attrs += ' data-badge="' + escHtml(o.badge) + '"';
      if (o.sub) attrs += ' data-sub="' + escHtml(o.sub) + '"';
      if (o.name) attrs += ' data-name="' + escHtml(o.name) + '"';
      if (o.code) attrs += ' data-code="' + escHtml(o.code) + '"';
    }
    html += '<option value="' + escHtml(val) + '"' + attrs + sel + '>' + escHtml(lbl) + '</option>';
  });
  el.innerHTML = html;
}

function todayYmd() {
  var d = new Date();
  var m = String(d.getMonth() + 1).padStart(2, '0');
  var day = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + m + '-' + day;
}

function applyDatePreset(range) {
  var now = new Date();
  var end = new Date(now);
  var start = new Date(now);

  if (range === 'today') {
    // same day
  } else if (range === 'week') {
    start.setDate(now.getDate() - 6);
  } else if (range === 'month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
  } else if (range === 'semester') {
    start.setMonth(now.getMonth() - 5);
    start.setDate(1);
  } else if (range === 'year') {
    start = new Date(now.getFullYear(), 0, 1);
  }

  var fmt = function (dt) {
    return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  };

  var fromEl = document.getElementById('config-date-from');
  var toEl = document.getElementById('config-date-to');
  if (range !== 'custom') {
    if (fromEl) fromEl.value = fmt(start);
    if (toEl) toEl.value = fmt(end);
  }
  document.querySelectorAll('#cfg-daterange-buttons .btn-daterange').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-range') === range);
  });
}

// ─── ADAPTIVE PER-CARD MODAL RENDERER ───────────────────────────────────────
function refreshCascadingOptions(autoSelectSingle) {
  var deptId = document.getElementById('config-department')?.value || '';
  var yearVal = document.getElementById('config-year')?.value || '';
  var batchVal = document.getElementById('config-batch')?.value || '';
  var classId = document.getElementById('config-class')?.value || '';

  // Filter classes by dept / year / batch
  var classEl = document.getElementById('config-class');
  if (classEl) {
    var curCls = classEl.value;
    var filteredClasses = (filterOptions.classes || []).filter(function (c) {
      if (deptId && c.deptId && c.deptId !== deptId) return false;
      if (yearVal && String(c.year) !== String(yearVal)) return false;
      if (batchVal && c.batch !== batchVal) return false;
      return true;
    });
    if (autoSelectSingle && !curCls && filteredClasses.length === 1) {
      curCls = String(filteredClasses[0]._id || '');
    }
    populateSelect('config-class', filteredClasses.map(function (c) {
      return { value: c._id, label: c.label || c.name, badge: c.batch || (c.section ? 'Sec ' + c.section : '') };
    }), curCls, '— Select Class —');
    classId = classEl.value || '';
    if (window.SearchableDropdown) window.SearchableDropdown.sync(classEl);
  }

  // Filter students by class -> dept
  var studentEl = document.getElementById('config-student');
  if (studentEl) {
    var curStu = studentEl.value;
    var filteredStudents = (filterOptions.students || []).filter(function (s) {
      if (classId) return s.classId === classId;
      if (deptId) return s.deptId === deptId;
      return true;
    });
    populateSelect('config-student', filteredStudents.map(function (s) {
      return { value: s._id, label: s.label, name: s.name || '', sub: s.registerNo || '' };
    }), curStu, '— Select Student —');
    if (window.SearchableDropdown) window.SearchableDropdown.sync(studentEl);
  }

  // Filter subjects by dept
  var subjEl = document.getElementById('config-subject');
  if (subjEl) {
    var curSub = subjEl.value;
    var filteredSubjects = (filterOptions.subjects || []).filter(function (s) {
      if (deptId && s.deptId && s.deptId !== deptId) return false;
      return true;
    });
    populateSelect('config-subject', filteredSubjects.map(function (s) {
      var lbl = s.code ? (s.code + ' - ' + (s.name || s.label || '')) : (s.label || s.name);
      return { value: s._id, label: lbl, badge: s.code || '' };
    }), curSub, 'All Subjects');
    if (window.SearchableDropdown) window.SearchableDropdown.sync(subjEl);
  }

  // Filter teachers by dept
  var teacherEl = document.getElementById('config-teacher');
  if (teacherEl) {
    var curTea = teacherEl.value;
    var filteredTeachers = (filterOptions.teachers || []).filter(function (t) {
      if (deptId && t.deptId && t.deptId !== deptId) return false;
      return true;
    });
    populateSelect('config-teacher', filteredTeachers.map(function (t) {
      return { value: t._id, label: t.label, name: t.name || '', sub: t.employeeNo || '' };
    }), curTea, 'All Faculty');
    if (window.SearchableDropdown) window.SearchableDropdown.sync(teacherEl);
  }
}

function destroyConfigModalSearchableDropdowns() {
  if (typeof window.SearchableDropdown === 'undefined') return;
  window.SearchableDropdown.closeAll();
  var modal = document.getElementById('modal-report-config');
  if (!modal) return;
  modal.querySelectorAll('select').forEach(function (sel) {
    var inst = window.SearchableDropdown.get(sel);
    if (inst && typeof inst.destroy === 'function') inst.destroy();
  });
}

function attachConfigModalSearchableDropdowns() {
  if (typeof window.SearchableDropdown === 'undefined') return;
  var baseCfg = [
    { id: 'config-department', kind: 'dept', search: true, placeholder: 'All Departments', searchPlaceholder: 'Search department name, code…' },
    { id: 'config-academic-year', kind: 'auto', search: true, placeholder: 'Current Academic Year', searchPlaceholder: 'Search academic year…' },
    { id: 'config-year', kind: 'year', search: false, placeholder: 'All Years' },
    { id: 'config-batch', kind: 'batch', search: true, placeholder: 'All Batches', searchPlaceholder: 'Search batch…' },
    { id: 'config-semester', kind: 'sem', search: true, placeholder: 'All Semesters', searchPlaceholder: 'Search semester…' },
    { id: 'config-class', kind: 'class', search: true, placeholder: '— Select Class —', searchPlaceholder: 'Search class, section, batch…' },
    { id: 'config-student', kind: 'student', search: true, placeholder: '— Select Student —', searchPlaceholder: 'Search student name, register no…' },
    { id: 'config-subject', kind: 'subject', search: true, placeholder: 'All Subjects', searchPlaceholder: 'Search subject name, code…' },
    { id: 'config-teacher', kind: 'teacher', search: true, placeholder: 'All Faculty', searchPlaceholder: 'Search faculty name, emp ID…' },
    { id: 'cfg-sched-day', kind: 'auto', search: false, placeholder: 'Select Day' },
    { id: 'cfg-sched-mode', kind: 'auto', search: false, placeholder: 'Select Execution Mode' }
  ];
  baseCfg.forEach(function (cfg) {
    var el = document.getElementById(cfg.id);
    if (!el) return;
    var opts = Object.assign({ display: 'block', matchTriggerWidth: true }, cfg);
    if (window.SearchableDropdown.get(el)) {
      window.SearchableDropdown.sync(el);
    } else {
      window.SearchableDropdown.attach(el, opts);
    }
  });
  document.querySelectorAll('#cfg-adaptive-options select[data-opt-select]').forEach(function (el) {
    if (window.SearchableDropdown.get(el)) {
      window.SearchableDropdown.sync(el);
    } else {
      window.SearchableDropdown.attach(el, {
        kind: 'auto',
        search: el.options.length > 5,
        display: 'block',
        matchTriggerWidth: true,
        searchPlaceholder: 'Search options…'
      });
    }
  });
}

function buildAdaptiveModalUI(reportType, presetConfig) {
  destroyConfigModalSearchableDropdowns();
  var schema = REPORT_SCHEMAS[reportType] || {
    title: formatReportName(reportType),
    subtitle: 'Configure scope, options, and output format.',
    headerTier: 2,
    formats: ['pdf', 'xlsx'],
    defaultFormat: 'pdf',
    dateMode: 'range',
    fields: ['department', 'class']
  };

  var titleEl = document.getElementById('config-report-title');
  var subEl = document.getElementById('config-report-subtitle');
  if (titleEl) titleEl.textContent = schema.title;
  if (subEl) subEl.textContent = schema.subtitle;

  var tierTextEl = document.getElementById('cfg-header-tier-text');
  var tierPillEl = document.getElementById('cfg-header-tier-pill');
  if (schema.headerTier === 1) {
    if (tierTextEl) tierTextEl.innerHTML = '<strong>Official header</strong> · college and Muster logos, signature block and export number';
    if (tierPillEl) { tierPillEl.textContent = 'Official'; tierPillEl.className = 'card-badge badge-pdf'; }
  } else {
    if (tierTextEl) tierTextEl.innerHTML = '<strong>Compact header</strong> · Muster logo, a dense table and export number';
    if (tierPillEl) { tierPillEl.textContent = 'Compact'; tierPillEl.className = 'card-badge badge-excel'; }
  }

  var reqSet = new Set(schema.required || []);
  var star = function (k) { return reqSet.has(k) ? ' <span class="req-star">*</span>' : ''; };
  var fieldsHtml = '';
  var fList = schema.fields || [];

  // Scope selectors
  if (fList.includes('department')) {
    fieldsHtml += '<div class="form-group"><label for="config-department">Department Scope' + star('department') + '</label><select id="config-department" class="form-control"></select></div>';
  }

  // Pair year/batch/semester/academicYear cleanly in form-row
  var metaPair = [];
  if (fList.includes('academicYear')) metaPair.push('<div class="form-group"><label for="config-academic-year">Academic Year' + star('academicYear') + '</label><select id="config-academic-year" class="form-control"></select></div>');
  if (fList.includes('year')) metaPair.push('<div class="form-group"><label for="config-year">Year Level' + star('year') + '</label><select id="config-year" class="form-control"></select></div>');
  if (fList.includes('batch')) metaPair.push('<div class="form-group"><label for="config-batch">Batch' + star('batch') + '</label><select id="config-batch" class="form-control"></select></div>');
  if (fList.includes('semester')) metaPair.push('<div class="form-group"><label for="config-semester">Semester' + star('semester') + '</label><select id="config-semester" class="form-control"></select></div>');
  for (var i = 0; i < metaPair.length; i += 2) {
    if (metaPair[i + 1]) fieldsHtml += '<div class="form-row">' + metaPair[i] + metaPair[i + 1] + '</div>';
    else fieldsHtml += metaPair[i];
  }

  if (fList.includes('class')) {
    fieldsHtml += '<div class="form-group"><label for="config-class">Target Class' + star('class') + '</label><select id="config-class" class="form-control"></select></div>';
  }
  if (fList.includes('student')) {
    fieldsHtml += '<div class="form-group"><label for="config-student">Target Student' + star('student') + '</label><select id="config-student" class="form-control"></select></div>';
  }
  if (fList.includes('subject')) {
    fieldsHtml += '<div class="form-group"><label for="config-subject">Target Subject' + star('subject') + '</label><select id="config-subject" class="form-control"></select></div>';
  }
  if (fList.includes('teacher')) {
    fieldsHtml += '<div class="form-group"><label for="config-teacher">Target Faculty' + star('teacher') + '</label><select id="config-teacher" class="form-control"></select></div>';
  }

  // Date controls tailored to card's dateMode
  if (schema.dateMode === 'single') {
    fieldsHtml += '<div class="form-group"><label for="config-single-date">' + escHtml(schema.dateLabel || 'Target Date') + ' <span class="req-star">*</span></label><input type="date" id="config-single-date" class="form-control" value="' + todayYmd() + '"></div>';
  } else if (schema.dateMode === 'month') {
    fieldsHtml += '<div class="form-group"><label for="config-month">Target Month <span class="req-star">*</span></label><input type="month" id="config-month" class="form-control" value="' + todayYmd().slice(0, 7) + '"></div>';
  } else if (schema.dateMode === 'range') {
    fieldsHtml += '' +
      '<div class="form-group">' +
        '<label>Date Range Period</label>' +
        '<div class="daterange-buttons" id="cfg-daterange-buttons">' +
          '<button type="button" class="btn-daterange" data-range="today">Today</button>' +
          '<button type="button" class="btn-daterange" data-range="week">This Week</button>' +
          '<button type="button" class="btn-daterange active" data-range="month">This Month</button>' +
          '<button type="button" class="btn-daterange" data-range="semester">Semester</button>' +
          '<button type="button" class="btn-daterange" data-range="year">Academic Year</button>' +
          '<button type="button" class="btn-daterange" data-range="custom">Custom</button>' +
        '</div>' +
      '</div>' +
      '<div class="form-row">' +
        '<div class="form-group"><label for="config-date-from">From Date</label><input type="date" id="config-date-from" class="form-control"></div>' +
        '<div class="form-group"><label for="config-date-to">To Date</label><input type="date" id="config-date-to" class="form-control"></div>' +
      '</div>';
  } else if (schema.dateMode === 'none') {
    fieldsHtml += '<div class="cfg-basis-note"><re-icon icon="info-circle" size="14"></re-icon><span><strong>Period Basis:</strong> Figures reflect live cumulative semester totals (select Semester above to filter).</span></div>';
  }

  // Threshold input if card supports it
  if (schema.threshold) {
    fieldsHtml += '' +
      '<div class="form-group">' +
        '<label for="config-threshold">' + escHtml(schema.threshold.label || 'Threshold (%)') + '</label>' +
        '<div style="display:flex;align-items:center;gap:12px;">' +
          '<input type="number" id="config-threshold" class="form-control" value="' + schema.threshold.default + '" min="1" max="100" style="max-width:120px;">' +
          '<span style="font-size:12px;color:var(--tmu);">Default institutional policy threshold</span>' +
        '</div>' +
      '</div>';
  }

  document.getElementById('cfg-adaptive-fields').innerHTML = fieldsHtml;

  // Card-specific selects, text inputs, toggles, columns, packModules
  var optsHtml = '';
  (schema.selects || []).forEach(function (sel) {
    optsHtml += '<div class="form-group"><label for="cfg-sel-' + sel.key + '">' + escHtml(sel.label) + '</label><select id="cfg-sel-' + sel.key + '" class="form-control" data-opt-select="' + sel.key + '">';
    sel.options.forEach(function (pair) {
      optsHtml += '<option value="' + escHtml(pair[0]) + '">' + escHtml(pair[1]) + '</option>';
    });
    optsHtml += '</select></div>';
  });

  (schema.textInputs || []).forEach(function (ti) {
    optsHtml += '<div class="form-group"><label for="cfg-txt-' + ti.key + '">' + escHtml(ti.label) + '</label><input type="text" id="cfg-txt-' + ti.key + '" class="form-control" data-opt-text="' + ti.key + '" placeholder="' + escHtml(ti.placeholder || '') + '"></div>';
  });

  if (Array.isArray(schema.packModules) && schema.packModules.length) {
    optsHtml += '<div class="form-group"><label>Included Bundle Modules</label><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px;padding:10px 12px;border:1px solid var(--br,#e2e8f0);border-radius:10px;background:#fff;">';
    schema.packModules.forEach(function (m) {
      optsHtml += '<label style="display:flex;align-items:center;gap:8px;font-size:12.5px;margin:0;cursor:pointer;"><input type="checkbox" data-pack-mod="' + escHtml(m.key) + '"' + (m.default ? ' checked' : '') + '> ' + escHtml(m.label) + '</label>';
    });
    optsHtml += '</div></div>';
  }

  if (Array.isArray(schema.columns) && schema.columns.length) {
    optsHtml += '<div class="form-group"><label>Optional Extra Columns</label><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;padding:10px 12px;border:1px solid var(--br,#e2e8f0);border-radius:10px;background:#fff;">';
    schema.columns.forEach(function (c) {
      optsHtml += '<label style="display:flex;align-items:center;gap:8px;font-size:12.5px;margin:0;cursor:pointer;"><input type="checkbox" data-extra-col="' + escHtml(c.key) + '"> ' + escHtml(c.label) + '</label>';
    });
    optsHtml += '</div></div>';
  }

  if (Array.isArray(schema.toggles) && schema.toggles.length) {
    optsHtml += '<div class="form-group"><label>Report Options</label><div style="display:flex;flex-direction:column;gap:7px;padding:10px 12px;border:1px solid var(--br,#e2e8f0);border-radius:10px;background:#fff;">';
    schema.toggles.forEach(function (t) {
      optsHtml += '<label style="display:flex;align-items:center;gap:8px;font-size:12.5px;margin:0;cursor:pointer;"><input type="checkbox" data-opt-toggle="' + escHtml(t.key) + '"' + (t.default ? ' checked' : '') + '> ' + escHtml(t.label) + '</label>';
    });
    optsHtml += '</div></div>';
  }

  document.getElementById('cfg-adaptive-options').innerHTML = optsHtml;

  // No automated cron scheduler exists yet — keep schedule UI hidden
  var schedBox = document.getElementById('cfg-adaptive-schedule');
  if (schedBox) {
    schedBox.style.display = 'none';
    schedBox.innerHTML = '';
  }

  // Dynamic Format Cards (PDF / XLSX / ZIP only — ZERO CSV)
  var fmts = schema.formats || ['pdf', 'xlsx'];
  var defFmt = (presetConfig && presetConfig.format && fmts.includes(presetConfig.format)) ? presetConfig.format : (schema.defaultFormat || fmts[0]);
  var fmtHtml = fmts.map(function (fKey) {
    var m = V38_FORMAT_META[fKey] || V38_FORMAT_META.pdf;
    var checked = fKey === defFmt ? ' checked' : '';
    return '' +
      '<label class="format-option">' +
        '<input type="radio" name="format" value="' + m.value + '"' + checked + '>' +
        '<span class="format-card">' +
          '<span class="format-icon"><re-icon icon="' + m.icon + '"></re-icon></span>' +
          '<span class="format-name">' + m.name + '</span>' +
          '<span class="format-sub">' + m.sub + '</span>' +
        '</span>' +
      '</label>';
  }).join('');
  document.getElementById('cfg-adaptive-formats').innerHTML = fmtHtml;

  // Conditional ZIP inner format toggle for bulk-class-pack
  var syncInnerFormatVisibility = function () {
    var innerSel = document.getElementById('cfg-sel-innerFormat');
    if (!innerSel) return;
    var wrap = innerSel.closest('.form-group');
    if (!wrap) return;
    var curFmt = document.querySelector('#cfg-adaptive-formats input[name="format"]:checked')?.value || defFmt;
    wrap.style.display = (reportType === 'bulk-class-pack' && curFmt !== 'zip') ? 'none' : '';
  };
  document.querySelectorAll('#cfg-adaptive-formats input[name="format"]').forEach(function (r) {
    r.addEventListener('change', syncInnerFormatVisibility);
  });
  syncInnerFormatVisibility();

  // Populate live v3.8 dropdowns
  populateConfigScopeSelects(presetConfig && presetConfig.filters ? presetConfig.filters : null);

  refreshCascadingOptions(true);

  // Wire cascading change handlers & clear validation highlights on selection change
  ['config-department', 'config-year', 'config-batch', 'config-class'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('change', function () {
      markFieldInvalid(id, false);
      refreshCascadingOptions(false);
    });
  });
  ['config-student', 'config-subject', 'config-teacher'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('change', function () { markFieldInvalid(id, false); });
  });

  // Wire date range buttons
  if (schema.dateMode === 'range') {
    document.querySelectorAll('#cfg-daterange-buttons .btn-daterange').forEach(function (btn) {
      btn.addEventListener('click', function () { applyDatePreset(btn.getAttribute('data-range')); });
    });
    if (presetConfig?.dateRange?.start) {
      var fEl = document.getElementById('config-date-from');
      var tEl = document.getElementById('config-date-to');
      if (fEl) fEl.value = presetConfig.dateRange.start;
      if (tEl) tEl.value = presetConfig.dateRange.end || todayYmd();
    } else {
      applyDatePreset('month');
    }
  }

  // Apply preset values if loaded from Saved Template
  if (presetConfig) {
    var pf = presetConfig.filters || {};
    var po = presetConfig.options || {};
    if (pf.classId && document.getElementById('config-class')) {
      document.getElementById('config-class').value = pf.classId;
      refreshCascadingOptions();
    }
    if ((pf.studentId || po.studentId) && document.getElementById('config-student')) {
      document.getElementById('config-student').value = pf.studentId || po.studentId;
    }
    if ((pf.teacherId || po.teacherId) && document.getElementById('config-teacher')) {
      document.getElementById('config-teacher').value = pf.teacherId || po.teacherId;
    }
    if (pf.subjectId && document.getElementById('config-subject')) {
      document.getElementById('config-subject').value = pf.subjectId;
    }
    if (po.threshold && document.getElementById('config-threshold')) {
      document.getElementById('config-threshold').value = po.threshold;
    }
  }

  attachConfigModalSearchableDropdowns();
}

// ─── TWO STEPS AND THE LIVE SUMMARY ─────────────────────────────────────────
function showConfigStep(step) {
  var form = document.getElementById('form-report-config');
  if (!form) return;
  form.dataset.step = String(step);
  form.querySelectorAll('[data-cfg-step]').forEach(function (part) { part.hidden = part.dataset.cfgStep !== String(step); });
  form.querySelectorAll('.cfg-step').forEach(function (b) {
    if (b.dataset.go === String(step)) b.setAttribute('aria-current', 'step');
    else b.removeAttribute('aria-current');
  });
  ['btn-cfg-cancel', 'btn-cfg-next'].forEach(function (id) { document.getElementById(id).hidden = step !== 1; });
  ['btn-cfg-back', 'btn-preview', 'btn-generate'].forEach(function (id) { document.getElementById(id).hidden = step !== 2; });
  var middle = form.querySelector('.modal-body');
  if (middle) middle.scrollTop = 0;
}

/** Goes to a step. The second one opens only when the choices are complete. */
function goToConfigStep(step) {
  if (step === 2 && !validateAdaptiveConfig(getActiveConfigFromModal())) { showConfigStep(1); return false; }
  showConfigStep(step);
  var first = step === 2
    ? document.querySelector('#cfg-adaptive-formats input:checked')
    : document.querySelector('#cfg-adaptive-fields :is(button, input, select)');
  if (first) first.focus();
  return true;
}

function shortDay(ymd) {
  var d = new Date(ymd + 'T00:00:00');
  return isNaN(d) ? ymd : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** One line above the buttons: who, when and which file, as chosen right now. */
function renderConfigSummary() {
  var box = document.getElementById('cfg-summary');
  if (!box) return;
  var who = ['config-department', 'config-academic-year', 'config-year', 'config-batch', 'config-semester', 'config-class', 'config-student', 'config-subject', 'config-teacher'].map(function (id) {
    var el = document.getElementById(id);
    return el && el.value && el.selectedIndex >= 0 ? el.options[el.selectedIndex].text.trim() : '';
  }).filter(Boolean);
  var c = getActiveConfigFromModal();
  var when = c.options.month
    ? new Date(c.options.month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
    : (c.dateRange.start ? (c.dateRange.start === c.dateRange.end ? shortDay(c.dateRange.start) : shortDay(c.dateRange.start) + ' to ' + (c.dateRange.end ? shortDay(c.dateRange.end) : 'today')) : 'Whole semester so far');
  var file = document.querySelector('#cfg-adaptive-formats input:checked');
  var name = file && file.closest('.format-option').querySelector('.format-name');
  var missing = ((REPORT_SCHEMAS[c.reportType] || {}).required || []).filter(function (k) { return k + 'Id' in c.filters && !c.filters[k + 'Id']; });
  if (missing.length) who.push('choose a ' + missing.join(' and a '));
  box.innerHTML = [['For', who.join(' · ') || 'Everyone'], ['Dates', when], ['File', name ? name.textContent : c.format.toUpperCase()]].map(function (p) {
    return '<span><b>' + p[0] + '</b> ' + escHtml(p[1]) + '</span>';
  }).join('');
}

(function bindConfigSteps() {
  var form = document.getElementById('form-report-config');
  if (!form) return;
  form.addEventListener('click', function (e) {
    var go = e.target.closest('[data-go]');
    if (go) goToConfigStep(Number(go.dataset.go));
    setTimeout(renderConfigSummary, 0);      // date buttons and dropdowns set their fields on the same click
  });
  ['change', 'input'].forEach(function (type) { form.addEventListener(type, function () { setTimeout(renderConfigSummary, 0); }); });
})();

function openReportConfig(reportType, presetConfig) {
  var modal = document.getElementById('modal-report-config');
  if (!modal) return false;

  var resolvedType = reportType;
  if (!resolvedType) {
    try {
      var savedType = window.sessionStorage.getItem(ACTIVE_REPORT_STORAGE_KEY);
      if (savedType && REPORT_SCHEMAS[savedType]) resolvedType = savedType;
    } catch (_) {}
  }
  if (!resolvedType || !REPORT_SCHEMAS[resolvedType]) {
    // Avoid opening a broken generic "Report" modal when a stale ?pop=report-config URL is opened without report context
    return false;
  }

  try { window.sessionStorage.setItem(ACTIVE_REPORT_STORAGE_KEY, resolvedType); } catch (_) {}

  var typeInput = document.getElementById('config-report-type');
  if (typeInput) typeInput.value = resolvedType;
  var tmplName = document.getElementById('config-template-name');
  if (tmplName) tmplName.value = '';

  buildAdaptiveModalUI(resolvedType, presetConfig || null);
  showConfigStep(1);
  renderConfigSummary();
  openModal('modal-report-config');
  return true;
}
window.openReportConfig = openReportConfig;

function getActiveConfigFromModal() {
  var reportType = document.getElementById('config-report-type')?.value || '';
  var schema = REPORT_SCHEMAS[reportType] || {};
  var format = document.querySelector('input[name="format"]:checked')?.value || schema.defaultFormat || 'pdf';

  var departmentId = document.getElementById('config-department')?.value || '';
  var classId = document.getElementById('config-class')?.value || '';
  var studentId = document.getElementById('config-student')?.value || '';
  var teacherId = document.getElementById('config-teacher')?.value || '';
  var subjectId = document.getElementById('config-subject')?.value || '';
  var year = document.getElementById('config-year')?.value || '';
  var batch = document.getElementById('config-batch')?.value || '';
  var semester = document.getElementById('config-semester')?.value || '';
  var academicYear = document.getElementById('config-academic-year')?.value || '';
  var singleDate = document.getElementById('config-single-date')?.value || '';
  var month = document.getElementById('config-month')?.value || '';
  var dateFrom = document.getElementById('config-date-from')?.value || singleDate || '';
  var dateTo = document.getElementById('config-date-to')?.value || singleDate || '';
  var thresholdEl = document.getElementById('config-threshold');
  var threshold = thresholdEl ? (parseInt(thresholdEl.value, 10) || schema.threshold?.default || 75) : 75;
  var templateName = document.getElementById('config-template-name')?.value.trim() || '';

  var options = {
    studentId: studentId,
    teacherId: teacherId,
    threshold: threshold,
    date: singleDate,
    month: month,
    academicYear: academicYear,
    semester: semester,
    toggles: {},
    columns: [],
    packModules: []
  };

  document.querySelectorAll('[data-opt-select]').forEach(function (el) {
    options[el.getAttribute('data-opt-select')] = el.value;
  });
  document.querySelectorAll('[data-opt-text]').forEach(function (el) {
    options[el.getAttribute('data-opt-text')] = el.value.trim();
  });
  document.querySelectorAll('[data-opt-toggle]').forEach(function (el) {
    options.toggles[el.getAttribute('data-opt-toggle')] = Boolean(el.checked);
  });
  document.querySelectorAll('[data-extra-col]:checked').forEach(function (el) {
    options.columns.push(el.getAttribute('data-extra-col'));
  });
  document.querySelectorAll('[data-pack-mod]:checked').forEach(function (el) {
    options.packModules.push(el.getAttribute('data-pack-mod'));
  });

  var schedule = null;

  return {
    reportType: reportType,
    format: format,
    dateRange: { start: dateFrom, end: dateTo },
    filters: {
      departmentId: departmentId,
      deptId: departmentId,
      classId: classId,
      studentId: studentId,
      teacherId: teacherId,
      subjectId: subjectId,
      year: year,
      batch: batch,
      semester: semester,
      academicYear: academicYear,
      date: singleDate,
      month: month
    },
    options: options,
    schedule: schedule,
    templateName: templateName
  };
}

function markFieldInvalid(selectId, invalid) {
  var sel = document.getElementById(selectId);
  var trig = document.getElementById('cdd-trig-' + selectId);
  if (sel) sel.classList.toggle('is-invalid', Boolean(invalid));
  if (trig) {
    trig.classList.toggle('is-invalid', Boolean(invalid));
    var wrap = trig.closest('.tt-custom-dropdown');
    if (wrap) wrap.classList.toggle('is-invalid', Boolean(invalid));
  }
}

function validateAdaptiveConfig(config) {
  var schema = REPORT_SCHEMAS[config.reportType];
  if (!schema) return true;
  ['config-student', 'config-class', 'config-subject'].forEach(function (id) { markFieldInvalid(id, false); });
  var reqs = schema.required || [];
  if (reqs.includes('student') && !config.filters.studentId) {
    markFieldInvalid('config-student', true);
    dbToast('Please select a target student for this report', 'error');
    (document.getElementById('cdd-trig-config-student') || document.getElementById('config-student'))?.focus();
    return false;
  }
  if (reqs.includes('class') && !config.filters.classId) {
    markFieldInvalid('config-class', true);
    dbToast('Please select a target class for this report', 'error');
    (document.getElementById('cdd-trig-config-class') || document.getElementById('config-class'))?.focus();
    return false;
  }
  if (reqs.includes('subject') && !config.filters.subjectId) {
    markFieldInvalid('config-subject', true);
    dbToast('Please select a target subject for this report', 'error');
    (document.getElementById('cdd-trig-config-subject') || document.getElementById('config-subject'))?.focus();
    return false;
  }
  if (Array.isArray(schema.packModules) && schema.packModules.length && !config.options.packModules.length) {
    dbToast('Please select at least one module to include in the pack', 'error');
    return false;
  }
  return true;
}

// ─── PREVIEW FEATURE ────────────────────────────────────────────────────────
async function handlePreviewClick() {
  var config = getActiveConfigFromModal();
  if (!config.reportType) { dbToast('Please select a report type first', 'error'); return; }
  if (!validateAdaptiveConfig(config)) return;

  var btn = document.getElementById('btn-preview');
  try {
    await withBtn(btn, {
      busy: 'Counting…',
      done: 'Counted',
      doneMs: 350,
      onDone: function () { openModal('modal-preview-counts'); }
    }, async function () {
      var res = await apiCall('POST', '/export/preview', {
        reportType: config.reportType,
        config: {
          dateRange: config.dateRange,
          filters: config.filters,
          options: config.options,
          format: config.format
        }
      });

      var preview = res.data?.preview || res.preview || {};
      var tierLabel = (preview.headerTier === 1 || REPORT_SCHEMAS[config.reportType]?.headerTier === 1) ? 'Tier 1 Official Header' : 'Tier 2 Compact Header';

      var previewTypeEl = document.getElementById('preview-type');
      var previewRecordsEl = document.getElementById('preview-records');
      var previewDaterangeEl = document.getElementById('preview-daterange');
      var previewSizeEl = document.getElementById('preview-size');

      if (previewTypeEl) previewTypeEl.textContent = formatReportName(config.reportType) + ' (' + config.format.toUpperCase() + ' · ' + tierLabel + ')';
      if (previewRecordsEl) previewRecordsEl.textContent = (preview.estimatedRecords ?? '—') + ' records';
      if (previewDaterangeEl) previewDaterangeEl.textContent = config.filters.month || config.filters.date || ((config.dateRange.start || 'Full') + ' to ' + (config.dateRange.end || 'Current'));
      if (previewSizeEl) previewSizeEl.textContent = preview.estimatedSize || '~35 KB';

      activeConfig = config;
      return res;
    });
  } catch (err) {
    if (typeof window.dbToast === 'function') window.dbToast('We couldn’t estimate records for this report right now', 'error', err);
  }
}
window.handlePreviewClick = handlePreviewClick;

function executeGenerateFromModal() {
  if (!activeConfig) activeConfig = getActiveConfigFromModal();
  closeModal('modal-preview-counts');
  executeGenerate(activeConfig, activeConfig.templateName || '');
}
window.executeGenerateFromModal = executeGenerateFromModal;

// ─── GENERATE & DOWNLOAD ────────────────────────────────────────────────────
async function handleConfigFormSubmit(event) {
  if (event) event.preventDefault();
  // Enter in the first step goes on to the format
  if (document.getElementById('form-report-config').dataset.step === '1') { goToConfigStep(2); return; }
  var config = getActiveConfigFromModal();
  if (!config.reportType) { dbToast('Please choose a report to export', 'error'); return; }
  if (!validateAdaptiveConfig(config)) return;

  // Keep modal open while trigger() runs so Authorizing… / Failed — Retry stays visible on #btn-generate
  await executeGenerate(config, config.templateName || '');
}
window.handleConfigFormSubmit = handleConfigFormSubmit;

async function executeGenerate(config, autoTmplName) {
  var genBtn = document.getElementById('btn-generate');
  var schema = REPORT_SCHEMAS[config.reportType] || {};
  var persistTemplateIfNeeded = async function () {
    if (!autoTmplName) return;
    await saveTemplate({
      templateName: autoTmplName,
      reportType: config.reportType,
      config: {
        filters: config.filters,
        dateRange: config.dateRange,
        format: config.format,
        options: config.options,
        schedule: null
      }
    });
  };

  if (window.MusterExport && typeof window.MusterExport.trigger === 'function') {
    await withBtn(genBtn, {
      busy: 'Authorizing ' + config.format.toUpperCase() + '…',
      done: 'Redirecting…',
      failMs: 5000
    }, async function () {
      return window.MusterExport.trigger({
        button: genBtn,
        manageButton: false,
        reportType: config.reportType,
        format: config.format,
        sourcePortal: 'export',
        sourcePage: window.location.pathname,
        title: schema.title || formatReportName(config.reportType),
        dateRange: config.dateRange,
        filters: config.filters,
        options: config.options,
        studentId: config.filters.studentId || '',
        teacherId: config.filters.teacherId || '',
        threshold: config.options.threshold || 75,
        onAuthorized: async function () {
          await persistTemplateIfNeeded();
          closeModal('modal-report-config');
        }
      });
    }).catch(function (err) {
      console.error('Authorization request failed:', err);
      if (typeof window.dbToast === 'function') window.dbToast('Preparing the report didn’t work', 'error', err);
    });
    return;
  }

  await withBtn(genBtn, {
    busy: 'Generating ' + config.format.toUpperCase() + '…',
    done: 'Generated',
    failMs: 5000
  }, async function () {
    var res = await apiCall('POST', '/export/generate', {
      reportType: config.reportType,
      format: config.format,
      dateRange: config.dateRange,
      filters: config.filters,
      options: config.options,
      studentId: config.filters.studentId || '',
      teacherId: config.filters.teacherId || '',
      threshold: config.options.threshold || 75
    });
    var data = res.data || res;
    var downloadUrl = data.downloadUrl || ('/api/export/download/' + data.exportTrackId);
    var ext = config.format === 'excel' ? 'xlsx' : config.format;
    var filename = 'Muster_' + config.reportType + '_' + (data.exportTrackId || 'doc') + '.' + ext;

    await triggerAuthenticatedDownload(downloadUrl, filename);
    await persistTemplateIfNeeded();
    closeModal('modal-report-config');
    await loadHistory(1);
    await loadDashboard();
    return data;
  }).catch(function (err) {
    console.error('Generation failed:', err);
    if (typeof window.dbToast === 'function') window.dbToast('Preparing the report didn’t work', 'error', err);
  });
}

// ─── AUTHENTICATED FILE DOWNLOAD ────────────────────────────────────────────
async function triggerAuthenticatedDownload(url, defaultFilename) {
  try {
    var token = typeof getToken === 'function' ? getToken() : sessionStorage.getItem('eams_token');
    var headers = {};
    if (token) headers['Authorization'] = 'Bearer ' + token;

    var resp = await fetch(url, { headers: headers, credentials: 'include' });
    if (!resp.ok) {
      var errTxt = 'Download failed (' + resp.status + ')';
      try { var j = await resp.json(); if (j && j.error) errTxt = j.error; } catch (_) {}
      throw new Error(errTxt);
    }

    var blob = await resp.blob();
    var disp = resp.headers.get('Content-Disposition') || '';
    var fnMatch = disp.match(/filename="?([^"]+)"?/i);
    var filename = (fnMatch && fnMatch[1]) ? fnMatch[1] : (defaultFilename || 'Muster_Export.pdf');

    var blobUrl = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(blobUrl); }, 2500);
  } catch (err) {
    console.error('Download failed:', err);
    if (typeof window.dbToast === 'function') window.dbToast(err.message || 'Could not download file', 'error');
  }
}

async function downloadExport(idOrTrackId) {
  if (!idOrTrackId) return;
  await triggerAuthenticatedDownload('/api/export/download/' + encodeURIComponent(idOrTrackId), 'Muster_' + idOrTrackId);
}
window.downloadExport = downloadExport;

// ─── SAVED TEMPLATES & SCHEDULES ────────────────────────────────────────────
async function loadTemplates() {
  try {
    var res = await apiCall('GET', '/export/templates');
    var templates = res.data?.templates || res.templates || [];
    window._savedTemplatesCache = templates;
    renderTemplates(templates);
  } catch (err) {
    console.warn('Templates load error:', err);
  }
}

function renderTemplates(templates) {
  var list = document.getElementById('templates-list');
  if (!list) return;

  if (!templates || !templates.length) {
    list.innerHTML = '<div class="ec-empty-state"><div class="empty-icon"><re-icon icon="sparkles"></re-icon></div><div class="empty-title">No saved templates yet</div><div class="empty-desc">Configure any report and enter a template name (or save a recurring schedule) to reuse it in one click.</div></div>';
    return;
  }

  list.innerHTML = templates.map(function (t) {
    var fmt = String(t.config?.format || 'pdf').toUpperCase();
    var fmtCls = fmt === 'PDF' ? 'badge-pdf' : (fmt === 'ZIP' ? 'badge-zip' : 'badge-excel');
    var sc = REPORT_SCHEMAS[t.reportType] || {};
    var tierLabel = sc.headerTier === 1 ? 'Tier 1' : (sc.headerTier === 2 ? 'Tier 2' : '');
    var tierBadge = tierLabel ? '<span class="ec-meta-chip ec-meta-tier">' + escHtml(tierLabel) + '</span>' : '';
    var presetBadge = (t.config?.schedule && t.config.schedule.enabled)
      ? '<span class="ec-meta-chip">Preset</span>'
      : '';
    return '' +
      '<div class="ec-template-card">' +
        '<div class="template-info">' +
          '<h4 class="template-name">' + escHtml(t.templateName) +
            '<span class="ec-template-badges">' +
              '<span class="card-badge ' + fmtCls + '">' + escHtml(fmt) + '</span>' +
              tierBadge + presetBadge +
            '</span>' +
          '</h4>' +
          '<div class="template-meta">' +
            escHtml(formatReportName(t.reportType)) + ' · Used ' + (t.useCount || 0) + '×' +
          '</div>' +
        '</div>' +
        '<div class="template-actions">' +
          '<button type="button" class="btn-pri" onclick="loadTemplate(\'' + escHtml(t._id) + '\')">Load &amp; Export</button>' +
          '<button type="button" class="btn-secondary" onclick="deleteTemplate(\'' + escHtml(t._id) + '\')"><re-icon icon="trash2" size="14"></re-icon></button>' +
        '</div>' +
      '</div>';
  }).join('');
}

async function saveTemplate(payload) {
  try {
    await apiCall('POST', '/export/templates', payload);
    dbToast('Configuration saved to Templates', 'success');
    loadTemplates();
  } catch (err) {
    console.warn('Save template failed:', err);
  }
}

async function loadTemplate(id) {
  var list = window._savedTemplatesCache || [];
  var tmpl = list.find(function (t) { return String(t._id) === String(id); });
  if (!tmpl) {
    await loadTemplates();
    tmpl = (window._savedTemplatesCache || []).find(function (t) { return String(t._id) === String(id); });
  }
  if (!tmpl) { dbToast('Template not found', 'error'); return; }
  openReportConfig(tmpl.reportType, tmpl.config || {});
}
window.loadTemplate = loadTemplate;

var _pendingDeleteTemplateId = null;
function deleteTemplate(id) {
  _pendingDeleteTemplateId = id;
  var tmpl = (window._savedTemplatesCache || []).find(function (t) { return String(t._id) === String(id); });
  var nameEl = document.getElementById('delete-template-name');
  if (nameEl) nameEl.textContent = tmpl ? tmpl.templateName : 'this template';
  openModal('modal-delete-template');
}
window.deleteTemplate = deleteTemplate;

async function confirmDeleteTemplateAction() {
  if (!_pendingDeleteTemplateId) return;
  var btn = document.getElementById('btn-confirm-delete-template');
  try {
    await withBtn(btn, { busy: 'Deleting…', done: 'Deleted' }, async function () {
      await apiCall('DELETE', '/export/templates/' + encodeURIComponent(_pendingDeleteTemplateId));
      closeModal('modal-delete-template');
      _pendingDeleteTemplateId = null;
      dbToast('Template deleted', 'success');
      await loadTemplates();
      await loadDashboard();
    });
  } catch (err) {
    dbToast('Could not delete template', 'error', err);
  }
}
window.confirmDeleteTemplateAction = confirmDeleteTemplateAction;

// ─── EXPORT HISTORY ─────────────────────────────────────────────────────────
async function loadHistory(page) {
  historyPage = page || 1;
  var fmtVal = document.getElementById('history-filter-format')?.value || 'all';
  var statusVal = document.getElementById('history-filter-status')?.value || 'all';
  var qs = 'page=' + historyPage + '&limit=20';
  if (fmtVal && fmtVal !== 'all') qs += '&format=' + encodeURIComponent(fmtVal);
  if (statusVal && statusVal !== 'all') qs += '&status=' + encodeURIComponent(statusVal);
  try {
    var res = await apiCall('GET', '/export/history?' + qs);
    var data = res.data || res;
    window._historyItemsCache = data.history || [];
    applyHistorySearchFilter();
    updateHistoryPagination(data.pagination || { page: 1, pages: 1 });
  } catch (err) {
    console.warn('History load error:', err);
  }
}

function applyHistorySearchFilter() {
  var all = window._historyItemsCache || [];
  var q = (document.getElementById('history-search')?.value || '').trim().toLowerCase();
  if (!q) {
    renderHistory(all);
    return;
  }
  var filtered = all.filter(function (item) {
    var hay = [
      item.exportTrackId || '',
      item.reportType || '',
      formatReportName(item.reportType)
    ].join(' ').toLowerCase();
    return hay.indexOf(q) !== -1;
  });
  renderHistory(filtered);
}

function renderHistory(items) {
  // BUG-040: Keep sidebar Export History badge in sync with loaded history count
  var _hBadge = document.getElementById('sb-hist-count');
  if (_hBadge && Array.isArray(items)) _hBadge.textContent = String(items.length);
  var tbody = document.getElementById('history-list');
  if (!tbody) return;
  if (!items || !items.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:28px;color:var(--tmu);">No matching export history records found.</td></tr>';
    return;
  }

  tbody.innerHTML = items.map(function (item) {
    var track = item.exportTrackId || item._id;
    var fmt = String(item.format || 'pdf').toUpperCase();
    var badgeCls = fmt === 'PDF' ? 'badge-pdf' : (fmt === 'ZIP' ? 'badge-zip' : 'badge-excel');
    var st = String(item.status || 'completed');
    var canDl = st === 'completed';
    var canRerun = Boolean(REPORT_SCHEMAS[item.reportType]);
    return '' +
      '<tr>' +
        '<td>' + escHtml(formatDate(item.generatedAt || item.createdAt)) + '</td>' +
        '<td><code>' + escHtml(track) + '</code></td>' +
        '<td>' + escHtml(formatReportName(item.reportType)) + '</td>' +
        '<td><span class="card-badge ' + badgeCls + '">' + escHtml(fmt) + '</span></td>' +
        '<td>' + (item.recordCount || 0) + '</td>' +
        '<td><span class="status-pill status-' + escHtml(st) + '">' + escHtml(st) + '</span></td>' +
        '<td style="text-align:right;">' +
          '<div class="ec-history-actions">' +
            (canRerun ? '<button type="button" class="btn-secondary" onclick="openReportConfig(\'' + escHtml(item.reportType) + '\')">Re-open</button>' : '') +
            (canDl ? '<button type="button" class="btn-secondary" onclick="downloadExport(\'' + escHtml(track) + '\')"><re-icon icon="download" size="13"></re-icon> Download</button>' : '') +
            (!canDl && !canRerun ? '—' : '') +
          '</div>' +
        '</td>' +
      '</tr>';
  }).join('');
}

function updateHistoryPagination(pagination) {
  historyTotalPages = Math.max(1, Number(pagination.pages) || 1);
  var info = document.getElementById('history-page-info');
  var btnPrev = document.getElementById('btn-history-prev');
  var btnNext = document.getElementById('btn-history-next');
  if (info) info.textContent = 'Page ' + historyPage + ' of ' + historyTotalPages;
  if (btnPrev) btnPrev.disabled = historyPage <= 1;
  if (btnNext) btnNext.disabled = historyPage >= historyTotalPages;
}

function clearFilters() {
  var el = document.getElementById('export-search');
  if (el) el.value = '';
  filterReportCards();
}

// ─── FORMATTERS & HELPERS ───────────────────────────────────────────────────
function formatReportName(code) {
  if (!code) return 'Report';
  if (REPORT_SCHEMAS[code] && REPORT_SCHEMAS[code].title) return REPORT_SCHEMAS[code].title;
  if (LEGACY_REPORT_TITLES[code]) return LEGACY_REPORT_TITLES[code];
  return String(code).replace(/[-_]+/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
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
    if (isNaN(d.getTime())) return String(isoDate);
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
  } catch (_) {
    return String(isoDate);
  }
}

if (typeof window.showToast !== 'function') {
  window.showToast = function (msg, type) {
    if (typeof window.dbToast === 'function') window.dbToast(msg, type);
  };
}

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

// ─── TIME TABLE EXPORTS: STATE AND ENVIRONMENT ───
var ttState = {
  env: 'production',
  devLock: '', // why Development is locked on the toggle; empty when it is open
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
var ttEnvToggle = null;

function mountTTPageEnvToggle() {
  var host = document.getElementById('tt-export-env-toggle');
  if (!host || !window.MusterEnvToggle) return;
  // Same accounts the server refuses at once (requireDevAccess); anyone else is locked when it answers 403
  if (currentUser && (isSudoAdmin(currentUser) || ['admin', 'sudo'].includes(currentUser.role))) {
    ttState.devLock = window.MusterEnvToggle.NO_DRAFTS;
  }
  ttEnvToggle = window.MusterEnvToggle.mount(host, {
    id: 'ttExportEnvToggle',
    mode: ttState.env,
    locks: { development: ttState.devLock },
    onChange: async function (env) {
      setTTPageEnv(env);
      await ensureTTPageSlotSource(true);
      renderTTPageDropdowns();
    }
  });
}

function setTTPageEnv(env) {
  ttState.env = env;
  updateTTPageEnvPills();
  if (ttEnvToggle) ttEnvToggle.set({ mode: env, locks: { development: ttState.devLock } });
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
      dbToast((err && err.message) || 'Development draft access is restricted.', 'warn');
      if (err && err.status === 403) ttState.devLock = err.message;
      setTTPageEnv('production');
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
    mountTTPageEnvToggle();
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
          button: bulkBtn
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
        runTTPageExport(kind, copy, format, target, directBtn);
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
      if (typeof window.dbToast === 'function') window.dbToast('Something went wrong while loading the timetable sections', 'error', err);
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

  var allDepts = (md.departments || []).map(function (d) {
    return {
      id: String(d._id || d.id || ''),
      name: d.name || d.code || '',
      category: String(d.category || 'programme').trim().toLowerCase()
    };
  }).filter(function (d) { return d.name; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  var classDepts = allDepts.filter(function (d) { return d.category !== 'supporting' && d.category !== 'service'; });
  ['tt-export-dept-select', 'tt-export-all-faculty-dept-select'].forEach(function (selId) {
    var dSel = document.getElementById(selId);
    if (!dSel) return;
    var prevD = dSel.value;
    var list = selId === 'tt-export-dept-select' ? classDepts : allDepts;
    dSel.innerHTML = '<option value="__all__">All Departments</option>' +
      list.map(function (d) { return '<option value="' + escapeHtml(d.id || d.name) + '">' + escapeHtml(d.name) + '</option>'; }).join('');
    if (prevD && dSel.querySelector('option[value="' + CSS.escape(prevD) + '"]')) dSel.value = prevD;
  });

  attachTTPageSearchableDropdowns();
}

function attachTTPageSearchableDropdowns() {
  if (typeof window.SearchableDropdown === 'undefined') return;
  [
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
      deptId: String((dDoc && (dDoc._id || dDoc.id)) || (tDoc && ((tDoc.deptId && tDoc.deptId._id) || tDoc.deptId)) || '').trim(),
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
      deptId: String((rDoc && ((rDoc.deptId && rDoc.deptId._id) || rDoc.deptId)) || (curUser.deptId && (curUser.deptId._id || curUser.deptId)) || curUser.deptId || '').trim(),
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
    deptId: String((cDept && (cDept._id || cDept.id)) || (cDoc && ((cDoc.deptId && cDoc.deptId._id) || cDoc.deptId)) || '').trim(),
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

async function runTTPageExport(kind, copy, format, target, triggerBtn) {
  if (!window.TimetableExport || typeof window.TimetableExport.exportTimetable !== 'function') {
    return dbToast('Export library is still loading. Please try again in a moment.', 'warn');
  }
  await ensureTTPageSlotSource(false);
  var data = buildTTPageExportData(kind, target);
  if (!data.title) return dbToast('Please select a ' + kind + ' first.', 'warn');
  if (kind === 'class' && (!data.slots || !data.slots.length) && data.classId) {
    var fallback = await fetchTTPageSectionFallback(data.classId, data.section || data.title);
    if (fallback.length) data.slots = mapTTPageSlots(fallback, data.section);
  }
  if (!data.slots || !data.slots.length) return dbToast('No timetable slots found for ' + data.title + '.', 'warn');

  var execExport = async function () {
    var out = await window.TimetableExport.exportTimetable({
      button: triggerBtn,
      copy: copy === 'executive' ? 'executive' : 'sharable',
      format: format === 'pdf' ? 'pdf' : 'xlsx',
      data: data,
      settings: ttState.publicSettings || {},
      showCombined: true,
    });
    if (!window.MusterExport && out && out.fileName) {
      dbToast('Downloaded ' + out.fileName + ' (' + out.trackId + ')', 'success');
    }
    loadTTExportHistory();
    return out;
  };

  try {
    if (typeof window.withBtn === 'function' && triggerBtn) {
      await window.withBtn(triggerBtn, { busy: 'Preparing…', done: 'Redirecting…', failMs: 5000 }, execExport);
    } else {
      await execExport();
    }
  } catch (err) {
    dbToast((err && err.message) || 'Could not export timetable.', 'error');
  }
}

async function runTTPageBulkExport(opts) {
  if (!window.TimetableExport || typeof window.TimetableExport.exportBulkTimetable !== 'function') {
    return dbToast('Export library is still loading. Please try again in a moment.', 'warn');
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
    if (!matchingSecs.length) return dbToast('No classes found for the selected batch.', 'warn');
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
    if (!filteredRooms.length) return dbToast('No rooms found for the selected block.', 'warn');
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

    if (!classItems.length && !facultyItems.length) return dbToast('No classes or faculty found for the selected department.', 'warn');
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
    if (!items.length) return dbToast('No faculty found for the selected department.', 'warn');
    resolvedBulkType = 'all-faculty';
    var facDeptSlug = (facDeptDoc && (facDeptDoc.code || facDeptDoc.shortName || facDeptDoc.name)) || (facDeptSel === '__all__' ? 'All_Dept' : facDeptSel);
    title = facDeptSlug + '_All_Faculty_Matrix';
    sheetName = 'All_Faculty_Matrix';
  }

  var allCheck = resolvedBulkType === 'department-matrix' ? classItems.concat(facultyItems) : items;
  if (!allCheck.some(function (it) { return it && Array.isArray(it.slots) && it.slots.length > 0; })) {
    return dbToast('No timetable slots found to export.', 'warn');
  }

  var execBulk = async function () {
    var bulkUniqueDepts = Array.from(new Set(allCheck.map(function (it) { return String((it && it.deptId) || '').trim(); }).filter(Boolean)));
    var resolvedBulkDeptId = bulkUniqueDepts.length === 1 ? bulkUniqueDepts[0] : '';
    var result = await window.TimetableExport.exportBulkTimetable({
      button: opts.button,
      bulkType: resolvedBulkType,
      copy: copy,
      format: format,
      items: items,
      classItems: classItems,
      facultyItems: facultyItems,
      title: title,
      department: department,
      deptId: resolvedBulkDeptId,
      sheetName: sheetName,
      settings: ttState.publicSettings || {},
    });
    if (!window.MusterExport && result && result.fileName) {
      dbToast('Downloaded ' + result.fileName + ' (' + result.count + ' items · ' + result.trackId + ')', 'success');
    }
    loadTTExportHistory();
    return result;
  };

  try {
    if (typeof window.withBtn === 'function' && opts.button) {
      await window.withBtn(opts.button, { busy: 'Preparing…', done: 'Redirecting…', failMs: 5000 }, execBulk);
    } else {
      await execBulk();
    }
  } catch (err) {
    dbToast((err && err.message) || 'Bulk export failed.', 'error');
  }
}

window.loadTTExportHistory = loadTTExportHistory;
window.initTTExportTab = initTTExportTab;

// ── Account menu (shared sidebar) ── Profile keeps this page's own routing.
if (window.MusterSidebar) window.MusterSidebar.configure({ profile: openUserProfile });
