/**
 * public/js/pages/admin.trust.js
 * Trust & Devices Admin Module
 * Manages Student Device Registry, Trust Score Ledger, Two-Person Rules,
 * Registration Windows, and Approval Queues.
 */

(function (window, document) {
  'use strict';

  var _trustState = {
    students: [],
    selectedStudent: null,
    windows: [],
    queues: [],
    cases: [],
    history: [],
    searchDebounceTimer: null,
    currentSubTab: 'students'
  };

  function isCurrentUserSudo() {
    try {
      var access = JSON.parse(sessionStorage.getItem('eams_access') || '{}');
      if (access && access.flags && access.flags.isSudo) return true;
      if (access && (access.level === 'sudo' || access.tier === 'sudoAdmin' || access.accessRole === 'sudoAdmin')) return true;
      var user = JSON.parse(sessionStorage.getItem('eams_user') || '{}');
      return Boolean(user && (user.isSudoAdmin || user.role === 'sudo' || user.accessRole === 'sudoAdmin'));
    } catch (e) {
      return false;
    }
  }

  function isCurrentUserSuperAdmin() {
    try {
      var access = JSON.parse(sessionStorage.getItem('eams_access') || '{}');
      if (access && access.flags && access.flags.isSuper) return true;
      if (access && (access.tier === 'superAdmin' || access.accessRole === 'superAdmin')) return true;
      var user = JSON.parse(sessionStorage.getItem('eams_user') || '{}');
      return Boolean(user && (user.isSuperAdmin || user.accessRole === 'superAdmin'));
    } catch (e) {
      return false;
    }
  }

  function getCurrentUserDeptInfo() {
    try {
      var access = JSON.parse(sessionStorage.getItem('eams_access') || '{}');
      if (access && access.pages && access.pages.admin && access.pages.admin.deptId) {
        return {
          id: String(access.pages.admin.deptId),
          name: access.pages.admin.dept || ''
        };
      }
      var user = JSON.parse(sessionStorage.getItem('eams_user') || '{}');
      return {
        id: user.deptId ? String(user.deptId) : null,
        name: user.department || user.deptName || user.dept || ''
      };
    } catch (e) {
      return { id: null, name: '' };
    }
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function getBandBadge(band, score) {
    var b = (band || '').toLowerCase();
    if (b === 'normal') {
      return '<span style="background:#dcfce7;color:#15803d;padding:3px 8px;border-radius:12px;font-size:11.5px;font-weight:600;">Normal (' + score + ')</span>';
    } else if (b === 'monitor') {
      return '<span style="background:#fef9c3;color:#a16207;padding:3px 8px;border-radius:12px;font-size:11.5px;font-weight:600;">Monitor (' + score + ')</span>';
    } else if (b === 'verify') {
      return '<span style="background:#ffedd5;color:#c2410c;padding:3px 8px;border-radius:12px;font-size:11.5px;font-weight:600;">Teacher Verify (' + score + ')</span>';
    } else {
      return '<span style="background:#fee2e2;color:#b91c1c;padding:3px 8px;border-radius:12px;font-size:11.5px;font-weight:600;">High Risk (' + score + ')</span>';
    }
  }

  function getScoreColor(score) {
    if (score >= 80) return '#16a34a';
    if (score >= 60) return '#ca8a04';
    if (score >= 40) return '#ea580c';
    return '#dc2626';
  }

  function _trustSkeletonCards(count) {
    var cards = [];
    for (var i = 0; i < (count || 4); i++) {
      cards.push(
        '<div class="ui-skeleton-card" aria-hidden="true">'
        + '<div class="ui-skeleton-header">'
        + '<div class="ui-skeleton ui-skeleton-avatar"></div>'
        + '<div style="flex:1;min-width:0;">'
        + '<div class="ui-skeleton ui-skeleton-title" style="width:65%;"></div>'
        + '<div class="ui-skeleton ui-skeleton-line" style="width:45%;"></div>'
        + '</div>'
        + '</div>'
        + '<div class="ui-skeleton ui-skeleton-line" style="width:90%;"></div>'
        + '<div class="ui-skeleton ui-skeleton-line" style="width:60%;"></div>'
        + '</div>'
      );
    }
    return '<div class="ui-skeleton-grid" aria-busy="true" aria-label="Loading">' + cards.join('') + '</div>';
  }

  function _trustSkeletonRows(cols, rows) {
    var trs = [];
    for (var r = 0; r < (rows || 6); r++) {
      var tds = [];
      for (var c = 0; c < (cols || 8); c++) {
        var w = c === 0 ? '40px' : (c === 1 ? '75%' : (50 + ((r + c) % 3) * 14) + '%');
        tds.push('<td><div class="ui-skeleton ui-skeleton-td" style="width:' + w + ';"></div></td>');
      }
      trs.push('<tr class="ui-skeleton-tr" aria-hidden="true">' + tds.join('') + '</tr>');
    }
    return trs.join('');
  }

  // ─
  //  INIT MODULE
  // ─
  function initTrustDevicesModule() {
    populateDeptAndClassFilters();
    loadTrustStats();
    switchTrustSubTab(_trustState.currentSubTab || 'students');
  }

  function refreshTrustModule() {
    var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
      ? event.target.closest('button[onclick*="refreshTrustModule"]')
      : null;
    populateDeptAndClassFilters();
    loadTrustStats();
    var run = function () {
      if (_trustState.currentSubTab === 'students') return loadTrustStudents({ rethrow: true });
      if (_trustState.currentSubTab === 'windows') return loadRegistrationWindows({ rethrow: true });
      if (_trustState.currentSubTab === 'queues') {
        return Promise.all([
          loadTrustQueues({ rethrow: true }),
          loadAdminDisputes({ rethrow: true }),
          loadDeviceShareCases({ rethrow: true })
        ]);
      }
      if (_trustState.currentSubTab === 'history') return loadTrustHistory({ rethrow: true });
      return Promise.resolve();
    };
    return withBtn(btn, { busy: 'Refreshing…', done: 'Refreshed' }, run).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Couldn’t load the registration windows', 'error', _dbErr);
    });
  }

  function populateDeptAndClassFilters() {
    var deptSel = document.getElementById('trust-filter-dept');
    var classSel = document.getElementById('trust-filter-class');
    var winDeptSel = document.getElementById('win-dept');
    var winClassSel = document.getElementById('win-class');
    var deptFg = document.getElementById('trust-dept-fg');

    var isSudo = isCurrentUserSudo();
    var myDept = getCurrentUserDeptInfo();

    // Populate Departments from global DB cache if available
    var depts = (typeof DB !== 'undefined' && DB.get) ? (DB.get('depts') || []) : [];
    var classes = (typeof DB !== 'undefined' && DB.get) ? (DB.get('classes') || []) : [];

    // Filter departments for Department-scoped Admin
    if (!isSudo && myDept.id) {
      if (deptFg) deptFg.style.display = 'none'; // Admin views own department
    } else {
      if (deptFg) deptFg.style.display = 'block';
    }

    function renderDepts(deptList) {
      if (deptSel) {
        var curDept = deptSel.value || '';
        deptSel.innerHTML = '<option value="">All Departments</option>' +
          deptList.map(function (d) {
            var sel = String(d._id) === String(curDept) ? ' selected' : '';
            return '<option value="' + d._id + '"' + sel + '>' + escapeHtml(d.name) + ' (' + escapeHtml(d.code || '') + ')</option>';
          }).join('');
      }
      if (winDeptSel) {
        if (!isSudo && myDept.id) {
          winDeptSel.innerHTML = '<option value="' + myDept.id + '">' + escapeHtml(myDept.name || 'My Department') + '</option>';
          winDeptSel.disabled = true;
        } else {
          winDeptSel.disabled = false;
          var curWinDept = winDeptSel.value || '';
          winDeptSel.innerHTML = '<option value="">Select Department</option>' +
            deptList.map(function (d) {
              var sel = String(d._id) === String(curWinDept) ? ' selected' : '';
              return '<option value="' + d._id + '"' + sel + '>' + escapeHtml(d.name) + ' (' + escapeHtml(d.code || '') + ')</option>';
            }).join('');
        }
      }
    }

    if (depts.length) {
      renderDepts(depts);
    }

    var activeDeptId = (!isSudo && myDept.id) ? myDept.id : (deptSel ? deptSel.value : '');
    if (classes.length) {
      updateClassDropdowns(classes, activeDeptId);
    }

    // Always fetch fresh classes & departments from API
    var promises = [
      apiCall('GET', '/classes').catch(function () { return []; }),
      apiCall('GET', '/departments').catch(function () { return []; })
    ];

    Promise.all(promises).then(function (results) {
      var fetchedClasses = Array.isArray(results[0]) ? results[0] : (results[0]?.data || []);
      var fetchedDepts = Array.isArray(results[1]) ? results[1] : (results[1]?.data || []);

      if (fetchedDepts.length) {
        if (typeof DB !== 'undefined' && DB.set) DB.set('depts', fetchedDepts);
        _trustState.allDepts = fetchedDepts;
        renderDepts(fetchedDepts);
      }

      if (fetchedClasses.length) {
        if (typeof DB !== 'undefined' && DB.set) DB.set('classes', fetchedClasses);
        _trustState.allClasses = fetchedClasses;
        var curDeptId = (!isSudo && myDept.id) ? myDept.id : (deptSel ? deptSel.value : '');
        updateClassDropdowns(fetchedClasses, curDeptId);
      }
    });
  }

  function updateClassDropdowns(classes, targetDeptId) {
    var classSel = document.getElementById('trust-filter-class');
    var winClassSel = document.getElementById('win-class');
    if (!classSel && !winClassSel) return;

    var filteredClasses = classes || [];
    if (targetDeptId) {
      filteredClasses = filteredClasses.filter(function (c) {
        var cDeptId = c.deptId ? (c.deptId._id ? String(c.deptId._id) : String(c.deptId)) : '';
        return cDeptId === String(targetDeptId);
      });
    }

    // If filteredClasses is empty but targetDeptId is set, try matching by department name/code
    if (targetDeptId && filteredClasses.length === 0 && Array.isArray(classes)) {
      var myDept = getCurrentUserDeptInfo();
      var deptName = (myDept.name || '').toLowerCase().trim();
      if (deptName) {
        filteredClasses = classes.filter(function (c) {
          var cName = (c.deptName || '').toLowerCase().trim();
          var cCode = (c.deptCode || '').toLowerCase().trim();
          return (cName && (cName.includes(deptName) || deptName.includes(cName))) ||
                 (cCode && deptName.includes(cCode));
        });
      }
    }

    // Sort classes by name
    filteredClasses.sort(function (a, b) {
      return (a.name || '').localeCompare(b.name || '');
    });

    var curVal = classSel ? classSel.value : '';
    var curWinVal = winClassSel ? winClassSel.value : '';

    var classOptions = filteredClasses.map(function (c) {
      var label = c.name || '';
      if (c.section && !label.toLowerCase().includes(c.section.toLowerCase())) {
        label += ' (' + c.section + ')';
      }
      var isSel = String(c._id) === String(curVal) ? ' selected' : '';
      return '<option value="' + c._id + '"' + isSel + '>' + escapeHtml(label) + '</option>';
    }).join('');

    var winOptions = filteredClasses.map(function (c) {
      var label = c.name || '';
      if (c.section && !label.toLowerCase().includes(c.section.toLowerCase())) {
        label += ' (' + c.section + ')';
      }
      var isSel = String(c._id) === String(curWinVal) ? ' selected' : '';
      return '<option value="' + c._id + '"' + isSel + '>' + escapeHtml(label) + '</option>';
    }).join('');

    if (classSel) classSel.innerHTML = '<option value="">All Classes</option>' + classOptions;
    if (winClassSel) winClassSel.innerHTML = '<option value="">Select Target Class</option>' + winOptions;
  }

  function onTrustDeptFilterChange() {
    var deptSel = document.getElementById('trust-filter-dept');
    var selectedDeptId = deptSel ? deptSel.value : '';
    var classes = _trustState.allClasses || ((typeof DB !== 'undefined' && DB.get) ? (DB.get('classes') || []) : []);
    updateClassDropdowns(classes, selectedDeptId);
    loadTrustStudents();
  }

  // ─
  //  SUBTAB SWITCHING
  // ─
  function switchTrustSubTab(tabName) {
    _trustState.currentSubTab = tabName;

    var tabs = ['students', 'windows', 'queues', 'history', 'settings'];
    tabs.forEach(function (t) {
      var btn = document.getElementById('trust-tab-btn-' + t);
      var view = document.getElementById('trust-subtab-' + t);
      if (btn) btn.classList.toggle('act', t === tabName);
      if (view) view.style.display = (t === tabName) ? 'block' : 'none';
    });

    if (tabName === 'students') {
      loadTrustStudents();
    } else if (tabName === 'windows') {
      loadRegistrationWindows();
    } else if (tabName === 'queues') {
      loadTrustQueues();
      loadAdminDisputes();
      loadDeviceShareCases();
    } else if (tabName === 'history') {
      loadTrustHistory();
    } else if (tabName === 'settings') {
      loadTrustSettingsSubTab();
    }
  }

  function loadTrustSettingsSubTab() {
    var btn = (typeof event !== 'undefined' && event && event.type === 'click' && event.target && event.target.closest)
      ? event.target.closest('button[onclick*="loadTrustSettingsSubTab"]')
      : null;
    var c = document.getElementById('trust-embedded-settings-container');
    if (!c) return Promise.resolve();
    c.innerHTML = _trustSkeletonCards(4);
    if (typeof reIconReplace === 'function') reIconReplace();

    return withBtn(btn, { busy: 'Reloading…', done: 'Reloaded' }, function () {
      return apiCall('GET', '/settings')
        .then(function (data) {
        var dev = (data && data.device) || {};
        var tr = (data && data.trust) || {};
        var sec = (data && data.security) || {};
        var bands = tr.bands || { normal: 80, monitor: 60, verify: 40 };
        var weights = tr.deviceWeights || { key: 25, match: 10, location: 10, campusIp: 5, spoofPenalty: 10 };

        var html = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:16px;">'
          // Card 1: Device Registration & Credential Policies
          + '<div class="card" style="padding:16px;">'
          + '  <div style="font-weight:700;font-size:14px;display:flex;align-items:center;gap:8px;margin-bottom:12px;color:var(--pri);">'
          + '    <re-icon icon="smartphone" size="16"></re-icon> Device Registration &amp; Sessions'
          + '  </div>'
          + '  <div style="display:flex;flex-direction:column;gap:10px;font-size:12.5px;">'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">Require Bound Smartphone</span>'
          + '      <span style="font-weight:600;color:' + (dev.requireRegisteredDevice !== false ? '#16a34a' : '#dc2626') + ';">' + (dev.requireRegisteredDevice !== false ? 'Enabled' : 'Disabled') + '</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">Student Session Lifetime</span>'
          + '      <span style="font-weight:600;">' + (dev.studentSessionDays || 15) + ' days</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">Registration Credential TTL</span>'
          + '      <span style="font-weight:600;">' + (dev.credentialTtlMin || 10) + ' mins (' + (dev.credentialMaxAttempts || 5) + ' max attempts)</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">6-Digit Verification Code TTL</span>'
          + '      <span style="font-weight:600;">' + (dev.verifyCodeTtlMin || 5) + ' mins (' + (dev.verifyCodeMaxAttempts || 3) + ' max attempts)</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;">'
          + '      <span style="color:var(--tmu);">Replacement Limit</span>'
          + '      <span style="font-weight:600;">' + (dev.replacementRequestsPerDay || 3) + ' requests / student / day</span>'
          + '    </div>'
          + '  </div>'
          + '</div>'

          // Card 2: Trust Score Bands & Anti-Fraud Thresholds
          + '<div class="card" style="padding:16px;">'
          + '  <div style="font-weight:700;font-size:14px;display:flex;align-items:center;gap:8px;margin-bottom:12px;color:#dc2626;">'
          + '    <re-icon icon="shield-alert" size="16"></re-icon> Trust Bands &amp; Penalties'
          + '  </div>'
          + '  <div style="display:flex;flex-direction:column;gap:10px;font-size:12.5px;">'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">Trust Evaluation Gating</span>'
          + '      <span style="font-weight:600;color:' + (tr.enabled !== false ? '#16a34a' : '#dc2626') + ';">' + (tr.enabled !== false ? 'Active' : 'Bypassed') + '</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">Baseline Score Floor</span>'
          + '      <span style="font-weight:600;">' + (tr.startScore || 100) + ' pts (Normal: &ge;' + (bands.normal || 80) + ', Monitor: ' + (bands.monitor || 60) + ', Verify: ' + (bands.verify || 40) + ')</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">Uninformed Absence Penalty</span>'
          + '      <span style="font-weight:600;color:#dc2626;">-' + (tr.uninformedAbsencePenalty ?? 2) + ' pts</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">Frequent Absence Penalty</span>'
          + '      <span style="font-weight:600;color:#dc2626;">-' + (tr.frequentAbsencePenalty || 2) + ' pts (Threshold: &gt;' + (tr.frequentAbsenceThreshold || 6) + ' days)</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;">'
          + '      <span style="color:var(--tmu);">Teacher Denied Proxy Penalty</span>'
          + '      <span style="font-weight:600;color:#dc2626;">-' + (tr.teacherDeniedPenalty || 40) + ' pts (' + (tr.teacherDeniedLockDays || 2) + ' days lock)</span>'
          + '    </div>'
          + '  </div>'
          + '</div>'

          // Card 3: Cryptographic Device Signals (0-50 formula)
          + '<div class="card" style="padding:16px;">'
          + '  <div style="font-weight:700;font-size:14px;display:flex;align-items:center;gap:8px;margin-bottom:12px;color:#16a34a;">'
          + '    <re-icon icon="signal" size="16"></re-icon> Device Signal Weights (0–50 Formula)'
          + '  </div>'
          + '  <div style="display:flex;flex-direction:column;gap:10px;font-size:12.5px;">'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">ECDSA Key Signature</span>'
          + '      <span style="font-weight:600;color:#16a34a;">+' + (weights.key || 25) + ' pts</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">Install ID &amp; Fingerprint Match</span>'
          + '      <span style="font-weight:600;color:#16a34a;">+' + (weights.match || 10) + ' pts</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">Classroom GPS Inside Radius</span>'
          + '      <span style="font-weight:600;color:#16a34a;">+' + (weights.location || 10) + ' pts</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;border-bottom:1px solid var(--brl);padding-bottom:6px;">'
          + '      <span style="color:var(--tmu);">Campus Wi-Fi / IP Match</span>'
          + '      <span style="font-weight:600;color:#16a34a;">+' + (weights.campusIp || 5) + ' pts</span>'
          + '    </div>'
          + '    <div style="display:flex;justify-content:space-between;">'
          + '      <span style="color:var(--tmu);">Spoofing Detection Penalty</span>'
          + '      <span style="font-weight:600;color:#dc2626;">-' + (weights.spoofPenalty || 10) + ' pts</span>'
          + '    </div>'
          + '  </div>'
          + '</div>'
          + '</div>'
          + '<div style="margin-top:16px;text-align:right;">'
          + '  <a href="/settings/trust" class="btn-pri" style="text-decoration:none;display:inline-flex;align-items:center;gap:6px;">'
          + '    <re-icon icon="settings" size="14"></re-icon> Configure All Weights &amp; Rules in Settings Hub'
          + '  </a>'
          + '</div>';

        c.innerHTML = html;
        if (typeof reIconReplace === 'function') reIconReplace();
        return data;
      });
    }).catch(function () {
      c.innerHTML = '<div style="color:#ef4444;padding:24px;text-align:center;">Unable to load trust policies right now.</div>';
      if (typeof dbToast === 'function') dbToast('The settings weren’t loaded. Try again, or reload the page if it keeps happening.', 'error');
    });
  }

  // ─
  //  STATS KPI CARDS
  // ─
  function loadTrustStats() {
    apiCall('GET', '/trust/students?limit=1').then(function (data) {
      if (!data) return;
      var stats = data.stats;
      var total = stats && typeof stats.total === 'number' ? stats.total : (typeof data.total === 'number' ? data.total : (data.students ? data.students.length : 0));
      var locked = stats && typeof stats.locked === 'number' ? stats.locked : 0;
      var normal = stats && typeof stats.normal === 'number' ? stats.normal : 0;
      var withDevice = stats && typeof stats.withDevice === 'number' ? stats.withDevice : 0;

      if (!stats && Array.isArray(data.students)) {
        data.students.forEach(function (s) {
          if (s.isLocked || s.trustScore < 40) locked++;
          if (s.trustScore >= 80 && !s.isLocked) normal++;
          if (s.deviceStatus === 'TRUSTED') withDevice++;
        });
      }

      var elTotal = document.getElementById('trust-stat-total');
      var elLocked = document.getElementById('trust-stat-locked');
      var elNormal = document.getElementById('trust-stat-normal');
      var elDevices = document.getElementById('trust-stat-devices');

      if (elTotal) elTotal.textContent = total;
      if (elLocked) elLocked.textContent = locked;
      if (elNormal) elNormal.textContent = normal;
      if (elDevices) elDevices.textContent = withDevice;
    }).catch(function (err) {
      console.warn('Could not load trust stats:', err);
    });

    apiCall('GET', '/devices/windows').then(function (data) {
      var windows = data?.windows || [];
      var active = windows.filter(function (w) {
        var now = new Date();
        return w.active && new Date(w.from) <= now && new Date(w.to) >= now;
      }).length;
      var elWin = document.getElementById('trust-stat-windows');
      if (elWin) elWin.textContent = active;
    }).catch(function () {});
  }

  // ─
  //  STUDENTS TAB & TABLE
  // ─
  function debounceTrustStudentSearch() {
    clearTimeout(_trustState.searchDebounceTimer);
    _trustState.searchDebounceTimer = setTimeout(function () {
      loadTrustStudents();
    }, 350);
  }

  function loadTrustStudents(opts) {
    var searchEl = document.getElementById('trust-filter-search');
    var deptSel = document.getElementById('trust-filter-dept');
    var classSel = document.getElementById('trust-filter-class');
    var bandSel = document.getElementById('trust-filter-band');
    var lockedChk = document.getElementById('trust-filter-locked');

    var page = (opts && opts.keepPage && _trustState.studentPage) ? _trustState.studentPage : ((opts && opts.page) ? opts.page : 1);
    var limit = 100;
    _trustState.studentPage = page;

    var params = ['page=' + encodeURIComponent(page), 'limit=' + encodeURIComponent(limit)];
    if (searchEl && searchEl.value.trim()) params.push('search=' + encodeURIComponent(searchEl.value.trim()));
    if (deptSel && deptSel.value) params.push('deptId=' + encodeURIComponent(deptSel.value));
    if (classSel && classSel.value) params.push('classId=' + encodeURIComponent(classSel.value));
    if (bandSel && bandSel.value) params.push('band=' + encodeURIComponent(bandSel.value));
    if (lockedChk && lockedChk.checked) params.push('lockedOnly=true');

    var url = '/trust/students' + (params.length ? '?' + params.join('&') : '');

    var tbody = document.getElementById('trust-students-tbody');
    if (tbody) {
      tbody.innerHTML = _trustSkeletonRows(8, 6);
    }

    return apiCall('GET', url).then(function (data) {
      if (!data || !data.students) {
        if (tbody) tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--tmu);">No student trust records found.</td></tr>';
        renderTrustStudentsPager(0, 1, 1, limit);
        return;
      }
      _trustState.students = data.students;
      _trustState.studentTotal = typeof data.total === 'number' ? data.total : data.students.length;
      _trustState.studentPages = typeof data.pages === 'number' ? data.pages : 1;
      _trustState.studentPage = typeof data.page === 'number' ? data.page : page;
      renderTrustStudentsTable(data.students);
      renderTrustStudentsPager(_trustState.studentTotal, _trustState.studentPage, _trustState.studentPages, limit);

      // If class dropdown has only "All Classes", populate from returned student data as fail-safe
      if (classSel && classSel.options.length <= 1 && data.students.length > 0) {
        var studentClasses = [];
        var seenIds = new Set();
        data.students.forEach(function (s) {
          var cid = s.classId ? (s.classId._id || s.classId) : null;
          var cname = (s.classId && s.classId.name) ? s.classId.name : s.class;
          if (cid && !seenIds.has(String(cid))) {
            seenIds.add(String(cid));
            studentClasses.push({
              _id: cid,
              name: cname,
              section: (s.classId && s.classId.section) ? s.classId.section : s.section
            });
          }
        });
        if (studentClasses.length > 0) {
          updateClassDropdowns(studentClasses, '');
        }
      }
    }).catch(function (err) {
      console.error('Failed to load trust students:', err);
      if (tbody) {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:#dc2626;">Unable to load student trust records right now.</td></tr>';
      }
      if (opts && opts.rethrow) throw err;
    });
  }

  function renderTrustStudentsTable(students) {
    var tbody = document.getElementById('trust-students-tbody');
    if (!tbody) return;

    if (!students || students.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--tmu);">No matching students found.</td></tr>';
      return;
    }

    // A phone shows 20 at a time (js/shared/phonePortal.shared.js)
    var phone = window.MusterPhone;
    var shown = phone ? phone.part('trust-students', students, function () { renderTrustStudentsTable(_trustState.students); }) : students;
    var html = shown.map(function (s) {
      var scoreColor = getScoreColor(s.trustScore);
      var bandBadge = getBandBadge(s.band, s.trustScore);

      var lockHtml = '';
      if (s.isLocked) {
        var lockDate = s.lockedUntil ? new Date(s.lockedUntil).toLocaleDateString() : '';
        lockHtml = '<span style="color:#dc2626;font-weight:600;display:inline-flex;align-items:center;gap:4px;" title="' + escapeHtml(s.lockReason || 'Attendance locked') + '">🔒 Locked ' + (lockDate ? 'until ' + lockDate : '') + '</span>';
      } else {
        lockHtml = '<span style="color:#16a34a;font-weight:600;">Active</span>';
      }

      var deviceHtml = '<span style="color:var(--tmu);">No device</span>';
      if (s.deviceStatus === 'TRUSTED') {
        var dModel = s.device?.model || s.device?.browser || 'Mobile';
        deviceHtml = '<span style="color:#16a34a;font-weight:600;display:inline-flex;align-items:center;gap:4px;" title="Registered & trusted key">📱 ' + escapeHtml(dModel) + '</span>';
      } else if (s.deviceStatus === 'PENDING') {
        deviceHtml = '<span style="color:#d97706;font-weight:600;">⏳ Pending</span>';
      } else if (s.deviceStatus === 'REVOKED') {
        deviceHtml = '<span style="color:#dc2626;font-weight:600;">🚫 Revoked</span>';
      }

      var consentHtml = '<span style="color:var(--tmu);">—</span>';
      if (s.advisorConsent && s.advisorConsent.consented) {
        var cNote = s.advisorConsent.note ? ': ' + s.advisorConsent.note : '';
        consentHtml = '<span style="color:#16a34a;font-weight:600;" title="Advisor consented' + escapeHtml(cNote) + '">✅ Consented</span>';
      }

      return '<tr>' +
        '<td>' +
          '<div style="font-weight:600;color:var(--td);">' + escapeHtml(s.fullName) + '</div>' +
          '<div style="font-size:11.5px;color:var(--tmu);font-family:\'JetBrains Mono\',monospace;">' + escapeHtml(s.registerNo || s.username) + '</div>' +
        '</td>' +
        '<td>' +
          '<div>' + escapeHtml(s.class || 'N/A') + '</div>' +
          '<div style="font-size:11.5px;color:var(--tmu);">' + escapeHtml(s.deptCode || s.deptName || '') + '</div>' +
        '</td>' +
        '<td>' +
          '<div style="font-size:16px;font-weight:800;font-family:\'JetBrains Mono\',monospace;color:' + scoreColor + ';">' + s.trustScore + '</div>' +
        '</td>' +
        '<td>' + bandBadge + '</td>' +
        '<td>' + lockHtml + '</td>' +
        '<td>' + deviceHtml + '</td>' +
        '<td>' + consentHtml + '</td>' +
        '<td>' +
          '<button class="btn-sm btn-pri" onclick="openTrustStudentDrawer(\'' + s._id + '\')">' +
            '<re-icon icon="search" size="12"></re-icon> View Ledger' +
          '</button>' +
        '</td>' +
      '</tr>';
    }).join('');
    var more = phone ? phone.moreButton('trust-students') : '';
    if (more) html += '<tr class="phn-row-more"><td colspan="8">' + more + '</td></tr>';

    tbody.innerHTML = html;
  }

  function renderTrustStudentsPager(total, page, pages, limit) {
    var tbody = document.getElementById('trust-students-tbody');
    var tw = tbody && tbody.closest ? tbody.closest('.tw') : null;
    if (!tw || !tw.parentNode) return;
    var pager = document.getElementById('trust-students-pager');
    if (!pager) {
      pager = document.createElement('div');
      pager.id = 'trust-students-pager';
      pager.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 16px;border-top:1px solid var(--br);font-size:12.5px;color:var(--tmu);';
      tw.parentNode.appendChild(pager);
    }
    if (!total) {
      pager.style.display = 'none';
      pager.innerHTML = '';
      return;
    }
    var start = (page - 1) * limit + 1;
    var end = Math.min(total, page * limit);
    pager.style.display = 'flex';
    pager.innerHTML = '<span>Showing <strong>' + start + '–' + end + '</strong> of <strong>' + total + '</strong> students</span>' +
      (pages > 1
        ? '<div style="display:flex;align-items:center;gap:8px;">' +
            '<button type="button" class="btn-out btn-sm" id="trust-page-prev"' + (page <= 1 ? ' disabled' : '') + '>Previous</button>' +
            '<span>Page ' + page + ' of ' + pages + '</span>' +
            '<button type="button" class="btn-out btn-sm" id="trust-page-next"' + (page >= pages ? ' disabled' : '') + '>Next</button>' +
          '</div>'
        : '');
    var prevBtn = document.getElementById('trust-page-prev');
    var nextBtn = document.getElementById('trust-page-next');
    if (prevBtn && page > 1) prevBtn.addEventListener('click', function () { loadTrustStudents({ page: page - 1 }); });
    if (nextBtn && page < pages) nextBtn.addEventListener('click', function () { loadTrustStudents({ page: page + 1 }); });
  }

  // ─
  //  TRUST VIEW: score, lock, devices and score history of one student
  // ─
  // It is the tab "Trust & devices" of the student record (admin.students.js draws the record and calls mount).
  var BANDS = { normal: ['Normal', '#1b5e20'], monitor: ['Keep an eye on', '#a16207'], verify: ['Teacher must confirm', '#c2410c'], restricted: ['High risk', '#b91c1c'] };
  var EVENTS = {
    INITIAL: 'First score', UNINFORMED_ABSENCE: 'Absent without telling', FREQUENT_ABSENCE: 'Often absent', TEACHER_DENIED: 'A teacher refused the mark',
    DEVICE_SHARED: 'Phone shared with another student', ADMIN_ADJUST: 'Changed by an admin', ADMIN_RESET: 'Set back to 100', LEAVE_APPROVED_REVERSAL: 'Leave approved, points given back',
    DISPUTE_ACCEPTED_CORRECTION: 'Dispute accepted, corrected', LOCK: 'Self-attendance locked', UNLOCK: 'Self-attendance unlocked'
  };
  var DEVICE_STATUS = { PENDING: 'Waiting', TRUSTED: 'Registered', REVOKED: 'Removed', REPLACED: 'Replaced', FAILED: 'Failed' };
  var trustHost = null;

  function day(v) { return v ? new Date(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; }

  function trustViewHtml(data) {
    var s = data.student, band = BANDS[String(s.band || 'normal').toLowerCase()] || BANDS.restricted, ok = s.advisorConsent && s.advisorConsent.consented;
    var button = function (id, icon, text, run) { return '<button type="button" class="stx-btn"' + (id ? ' id="' + id + '"' : '') + ' onclick="' + run + '()"><re-icon icon="' + icon + '" size="15"></re-icon> ' + text + '</button>'; };
    return '<div class="tv-top" style="--tv:' + band[1] + '"><div class="tv-score"><b id="trust-drawer-score">' + Number(s.trustScore) + '</b><span>of 100</span></div><span class="tv-band" id="trust-drawer-band">' + band[0] + '</span>' +
      '<div class="tv-lock" id="trust-drawer-lock-status">' + (s.isLocked
        ? '<b>Self-attendance is locked' + (s.lockedUntil ? ' until ' + day(s.lockedUntil) : '') + '</b>' + (s.lockReason ? '<small>' + escapeHtml(s.lockReason) + '</small>' : '')
        : 'Can mark their own attendance') + '</div></div>' +
      '<div class="tv-acts">' + button('', 'sliders', 'Adjust score', 'openAdjustScoreModal') + button('', 'rotate-ccw', 'Reset to 100', 'doResetStudentScore') +
      (s.isLocked ? button('btn-drawer-unlock', 'lock-open', 'Unlock self-attendance', 'doUnlockStudent') : '') + '</div>' +
      '<div class="mp-note' + (ok ? '' : ' info') + '" id="trust-drawer-consent-box" style="margin-bottom:16px">' + (ok
        ? 'The class advisor, ' + escapeHtml(s.advisorConsent.by && s.advisorConsent.by.name || 'name not known') + ', agreed on ' + day(s.advisorConsent.at) + (s.advisorConsent.note ? ': “' + escapeHtml(s.advisorConsent.note) + '”' : '') + '. A Super Admin can now reset the score or unlock attendance.'
        : 'A Super Admin needs the agreement of the class advisor before a reset or an unlock. A Sudo Admin does not.') + '</div>' +
      '<section class="stx-box" id="drawer-tab-devices"><h4>Devices</h4>' + devicesHtml(data.devices || []) + '</section>' +
      '<section class="stx-box" id="drawer-tab-ledger"><h4>Score history</h4>' + ledgerHtml(data.ledger || []) + '</section>';
  }

  // Draws the view in el. Without an answer from the server el keeps what the record already shows.
  function mountTrustView(el, studentId) {
    trustHost = el;
    return apiCall('GET', '/trust/students/' + encodeURIComponent(studentId)).then(function (data) {
      if (!data || !data.student || trustHost !== el) return data;
      _trustState.selectedStudent = data;
      el.innerHTML = trustViewHtml(data);
      return data;
    }).catch(function (err) {
      console.error('Failed to load student trust detail:', err);
      if (typeof dbToast === 'function') dbToast('We couldn’t load the student’s trust details just now. Give it another try.', 'error');
    });
  }

  // After a change: the open view again. Otherwise the record on its trust tab; a person who may see the trust
  // view but not the student record gets the view alone, in #m-trust-drawer.
  function openTrustStudentDrawer(studentId) {
    if (trustHost && trustHost.isConnected && trustHost.closest('.open')) return mountTrustView(trustHost, studentId);
    window.openStuDetail(studentId, 'trust', { fail: function () { window.closeStuDetail(); openTrustAlone(studentId); } });
  }

  function openTrustAlone(studentId) {
    var body = document.getElementById('trust-drawer-body');
    body.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.modal(5) : '';
    openModal_('m-trust-drawer');
    return mountTrustView(body, studentId).then(function (data) {
      var s = data && data.student;
      if (!s) return closeModalBg('m-trust-drawer');
      document.getElementById('trust-drawer-name').textContent = s.fullName || s.username || 'Trust and devices';
      document.getElementById('trust-drawer-sub').textContent = [s.registerNo, s.classId && s.classId.name, s.deptId && s.deptId.code].filter(Boolean).join(', ');
    });
  }

  // Old addresses name a part of the view ("ledger", "devices")
  function switchDrawerTab(tabName) {
    var part = document.getElementById(tabName === 'devices' ? 'drawer-tab-devices' : 'drawer-tab-ledger');
    if (part) part.scrollIntoView({ block: 'start' });
  }

  function ledgerHtml(events) {
    if (!events.length) return '<p class="stx-none">No changes yet. Every student starts with 100.</p>';
    return events.map(function (e) {
      var delta = Number(e.delta) || 0;
      return '<div class="stx-item tv-item"><span><b>' + escapeHtml(EVENTS[e.type] || e.type) + '</b><small>' + escapeHtml(e.reason) + '</small><small>' +
        escapeHtml((e.actor && e.actor.name) || 'System') + ', ' + escapeHtml(new Date(e.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })) + ' <span class="tv-id">' + escapeHtml(e.eventId) + '</span></small></span>' +
        '<span><b class="' + (delta < 0 ? 'neg' : 'pos') + '">' + (delta > 0 ? '+' : '') + delta + '</b><small>' + Number(e.before) + ' to ' + Number(e.after) + '</small></span></div>';
    }).join('');
  }

  function devicesHtml(devices) {
    if (!devices.length) return '<p class="stx-none">No registered device.</p>';
    return devices.map(function (d) {
      var info = d.info || {}, on = d.status === 'TRUSTED';
      return '<div class="stx-item tv-item"><span><b>' + escapeHtml([info.model, info.browser, info.os].filter(Boolean).join(', ') || 'Phone') + '</b><small>' +
        [d.verifiedAt ? 'Registered ' + day(d.verifiedAt) : '', d.lastSeenAt ? 'last used ' + day(d.lastSeenAt) : ''].filter(Boolean).join(', ') + '</small><small class="tv-id">' + escapeHtml(d.deviceTrackId) + '</small></span>' +
        '<span><span class="stx-pill">' + escapeHtml(DEVICE_STATUS[d.status] || d.status) + '</span>' + (on ? '<button type="button" class="stx-btn danger" onclick="openRevokeDeviceModal(\'' + escapeHtml(d.deviceTrackId) + '\')">Remove device</button>' : '') + '</span></div>';
    }).join('');
  }

  // ─
  //  ADMIN ACTIONS: ADJUST, RESET, UNLOCK, REVOKE
  // ─
  function onAdjustDeltaInput(inputEl) {
    if (!inputEl) inputEl = document.getElementById('adjust-delta');
    if (!inputEl) return;
    if (inputEl.value !== '') {
      var val = Number(inputEl.value);
      if (val > 100) inputEl.value = 100;
      if (val < 0) inputEl.value = 0;
    }
    updateAdjustHint();
  }

  function updateAdjustHint() {
    var deltaEl = document.getElementById('adjust-delta');
    var hintEl = document.getElementById('adjust-hint');
    if (!deltaEl || !hintEl) return;
    var orig = parseInt(deltaEl.dataset.originalScore, 10), val = parseInt(deltaEl.value, 10), d = val - orig;
    hintEl.textContent = isNaN(val) ? 'A number from 0 to 100.' : (d === 0 ? 'The same as now.' : Math.abs(d) + (Math.abs(d) === 1 ? ' point ' : ' points ') + (d > 0 ? 'more' : 'less') + ' than now.');
  }

  function openAdjustScoreModal() {
    if (!_trustState.selectedStudent) return;
    var s = _trustState.selectedStudent.student;
    var idEl = document.getElementById('adjust-student-id');
    var nameEl = document.getElementById('adjust-student-name');
    var deltaEl = document.getElementById('adjust-delta');
    var reasonEl = document.getElementById('adjust-reason');

    if (idEl) idEl.value = s._id;
    if (nameEl) nameEl.textContent = s.fullName + ', ' + (s.registerNo || s.username);

    var currentScore = typeof s.trustScore === 'number' ? s.trustScore : (s.trust && typeof s.trust.score === 'number' ? s.trust.score : 100);
    currentScore = Math.max(0, Math.min(100, Math.round(currentScore)));

    if (deltaEl) {
      deltaEl.value = currentScore;
      deltaEl.dataset.originalScore = currentScore;
    }
    var oldEl = document.getElementById('adjust-old');
    if (oldEl) oldEl.textContent = currentScore;
    if (reasonEl) reasonEl.value = '';

    updateAdjustHint();

    if (typeof openModal_ === 'function') openModal_('m-adjust-trust');
  }

  function submitAdjustScore(event) {
    event.preventDefault();
    var sId = document.getElementById('adjust-student-id')?.value;
    var deltaEl = document.getElementById('adjust-delta');
    var reason = document.getElementById('adjust-reason')?.value?.trim();

    if (!sId || !deltaEl) return;

    var inputVal = parseInt(deltaEl.value, 10);
    if (isNaN(inputVal)) {
      showPopup('Please enter a valid score (0–100).', 'Invalid Score', 'warn');
      return;
    }

    if (inputVal > 100) {
      inputVal = 100;
      deltaEl.value = 100;
    }
    if (inputVal < 0) {
      inputVal = 0;
      deltaEl.value = 0;
    }

    var originalScore = deltaEl.dataset.originalScore !== undefined ? parseInt(deltaEl.dataset.originalScore, 10) : 100;
    if (isNaN(originalScore)) originalScore = 100;

    var delta = inputVal - originalScore;

    if (delta === 0) {
      showPopup('The student trust score is already ' + originalScore + '. Please enter a different score (0–100) to adjust.', 'No Change', 'warn');
      return;
    }

    if (!reason) {
      showPopup('A reason is required to document this adjustment in the ledger.', 'Reason Required', 'warn');
      return;
    }

    var btn = document.querySelector('#m-adjust-trust button[type="submit"], [onclick*="submitAdjustScore"]');
    withBtn(btn, { busy: 'Adjusting…', done: 'Adjusted', onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-adjust-trust'); } }, function () {
      return apiCall('POST', '/trust/students/' + sId + '/adjust', { delta: delta, reason: reason })
        .then(function (res) {
          openTrustStudentDrawer(sId);
          loadTrustStudents();
          loadTrustStats();
          return res;
        });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Something went wrong while adjusting the trust score', 'error', _dbErr);
    });
  }

  async function doResetStudentScore() {
    if (!_trustState.selectedStudent) return;
    var s = _trustState.selectedStudent.student;

    var reason = await showPrompt('Reset trust score to 100 for ' + s.fullName + '?\n\nPlease enter a reason for this audit event:', 'Admin reset trust score to 100', 'Reset Trust Score');
    if (reason === null) return;
    reason = reason.trim() || 'Admin reset trust score to 100';

    var btn = document.querySelector('[onclick*="doResetStudentScore"]');
    withBtn(btn, { busy: 'Resetting to 100…', done: 'Reset to 100' }, function () {
      return apiCall('POST', '/trust/students/' + s._id + '/reset', { reason: reason })
        .then(function (res) {
          showPopup(res.message || 'Trust score reset to 100.', 'Score Reset', 'success');
          openTrustStudentDrawer(s._id);
          loadTrustStudents();
          loadTrustStats();
          return res;
        });
    }).catch(function (err) {
      if (err.message && err.message.includes('Advisor consent is required')) {
        showPopup(err.message + '\n\nPlease ask the Class Advisor to log in and give consent under Device Verification.', 'Two-Person Rule', 'warn');
      } else {
        if (typeof dbToast === 'function') dbToast('The trust score wasn’t reset. Give it another try.', 'error');
      }
    });
  }

  async function doUnlockStudent() {
    if (!_trustState.selectedStudent) return;
    var s = _trustState.selectedStudent.student;

    var reason = await showPrompt('Unlock self-attendance for ' + s.fullName + '?\n\nPlease enter a reason:', 'Admin unlocked self-attendance', 'Unlock Attendance');
    if (reason === null) return;
    reason = reason.trim() || 'Admin unlocked self-attendance';

    var btn = document.getElementById('btn-drawer-unlock');
    withBtn(btn, { busy: 'Unlocking Self-Attendance…', done: 'Unlocked Self-Attendance' }, function () {
      return apiCall('POST', '/trust/students/' + s._id + '/unlock', { reason: reason })
        .then(function (res) {
          showPopup(res.message || 'Self-attendance unlocked.', 'Attendance Unlocked', 'success');
          openTrustStudentDrawer(s._id);
          loadTrustStudents();
          loadTrustStats();
          return res;
        });
    }).catch(function (err) {
      if (err.message && err.message.includes('Advisor consent is required')) {
        showPopup(err.message + '\n\nPlease ask the Class Advisor to give consent first.', 'Two-Person Rule', 'warn');
      } else {
        if (typeof dbToast === 'function') dbToast('Something went wrong while unlocking self-attendance. Check your connection and try again.', 'error');
      }
    });
  }

  function openRevokeDeviceModal(deviceTrackId) {
    var idEl = document.getElementById('revoke-device-id');
    var trackEl = document.getElementById('revoke-device-track');
    var reasonEl = document.getElementById('revoke-device-reason');

    if (idEl) idEl.value = deviceTrackId;
    if (trackEl) trackEl.value = deviceTrackId;
    if (reasonEl) reasonEl.value = '';

    if (typeof openModal_ === 'function') openModal_('m-revoke-device');
  }

  function submitRevokeDevice(event) {
    event.preventDefault();
    var devId = document.getElementById('revoke-device-id')?.value;
    var reason = document.getElementById('revoke-device-reason')?.value?.trim();

    if (!devId) return;
    if (!reason) {
      showPopup('Please provide a reason for revoking this device.', 'Reason Required', 'warn');
      return;
    }

    var btn = (event && event.target && event.target.querySelector)
      ? event.target.querySelector('button[type="submit"]')
      : document.querySelector('#m-revoke-device button[type="submit"]');
    withBtn(btn, { busy: 'Revoking…', done: 'Revoked', onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-revoke-device'); } }, function () {
      return apiCall('POST', '/devices/' + devId + '/revoke', { reason: reason })
        .then(function (res) {
          if (_trustState.selectedStudent) {
            openTrustStudentDrawer(_trustState.selectedStudent.student._id);
          }
          loadTrustStudents();
          loadTrustStats();
          return res;
        });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Couldn’t revoke the device', 'error', _dbErr);
    });
  }

  // ─
  //  REGISTRATION WINDOWS
  // ─
  function loadRegistrationWindows(opts) {
    var tbody = document.getElementById('trust-windows-tbody');
    if (tbody) tbody.innerHTML = _trustSkeletonRows(9, 5);

    return apiCall('GET', '/devices/windows').then(function (data) {
      var windows = data?.windows || [];
      _trustState.windows = windows;
      renderRegistrationWindowsTable(windows);
    }).catch(function (err) {
      console.error('Failed to load windows:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:#dc2626;">Unable to load registration windows right now.</td></tr>';
      if (opts && opts.rethrow) throw err;
    });
  }

  function renderRegistrationWindowsTable(windows) {
    var tbody = document.getElementById('trust-windows-tbody');
    if (!tbody) return;

    if (!windows || windows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--tmu);">No registration windows found. Click "Create Registration Window" to open one.</td></tr>';
      return;
    }

    var now = new Date();
    var html = windows.map(function (w) {
      var isCurrent = w.active && new Date(w.from) <= now && new Date(w.to) >= now;
      var statusHtml = isCurrent
        ? '<span style="background:#dcfce7;color:#15803d;padding:3px 8px;border-radius:12px;font-size:11.5px;font-weight:600;">ACTIVE NOW</span>'
        : (w.active ? '<span style="color:#d97706;font-weight:600;">SCHEDULED</span>' : '<span style="color:var(--tmu);">CLOSED</span>');

      var targetName = w.scope === 'class' ? (w.classId?.name || 'Class') : (w.deptId?.name ? w.deptId.name + ' (' + w.deptId.code + ')' : 'Entire Institution');

      var actionBtn = w.active
        ? '<button class="btn-sm btn-out" style="color:#dc2626;border-color:#fecaca;" onclick="doCloseWindow(\'' + w.windowTrackId + '\')">Close Window</button>'
        : '<span style="color:var(--tmu);">—</span>';

      return '<tr>' +
        '<td style="font-family:\'JetBrains Mono\',monospace;font-weight:600;">' + escapeHtml(w.windowTrackId) + '</td>' +
        '<td><span style="font-weight:600;text-transform:capitalize;">' + escapeHtml(w.scope) + '</span></td>' +
        '<td>' + escapeHtml(targetName) + '</td>' +
        '<td style="font-size:12px;">' + new Date(w.from).toLocaleString('en-IN') + '</td>' +
        '<td style="font-size:12px;">' + new Date(w.to).toLocaleString('en-IN') + '</td>' +
        '<td>' + statusHtml + '</td>' +
        '<td>' + escapeHtml(w.createdBy?.name || 'Admin') + '</td>' +
        '<td style="max-width:200px;font-size:12px;color:var(--tmu);">' + escapeHtml(w.note || '—') + '</td>' +
        '<td>' + actionBtn + '</td>' +
      '</tr>';
    }).join('');

    tbody.innerHTML = html;
  }

  function openCreateWindowModal() {
    populateDeptAndClassFilters();

    // Set default dates: now to 7 days from now
    var now = new Date();
    var later = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    var fromEl = document.getElementById('win-from');
    var toEl = document.getElementById('win-to');
    var noteEl = document.getElementById('win-note');
    var scopeEl = document.getElementById('win-scope');

    if (fromEl) fromEl.value = now.toISOString().slice(0, 16);
    if (toEl) toEl.value = later.toISOString().slice(0, 16);
    if (noteEl) noteEl.value = '';
    if (scopeEl) {
      scopeEl.value = 'department';
      onWindowScopeChange();
    }

    if (typeof openModal_ === 'function') openModal_('m-create-window');
  }

  function onWindowScopeChange() {
    var scope = document.getElementById('win-scope')?.value;
    var classFg = document.getElementById('win-class-fg');
    if (classFg) classFg.style.display = (scope === 'class') ? 'block' : 'none';
  }

  function onWindowDeptChange() {
    var deptId = document.getElementById('win-dept')?.value;
    var classes = _trustState.allClasses || ((typeof DB !== 'undefined' && DB.get) ? (DB.get('classes') || []) : []);
    updateClassDropdowns(classes, deptId);
  }

  function submitCreateWindow(event) {
    event.preventDefault();
    var scope = document.getElementById('win-scope')?.value;
    var deptId = document.getElementById('win-dept')?.value;
    var classId = document.getElementById('win-class')?.value;
    var from = document.getElementById('win-from')?.value;
    var to = document.getElementById('win-to')?.value;
    var note = document.getElementById('win-note')?.value?.trim();

    if (!from || !to) {
      showPopup('Please specify both start and end date/time.', 'Missing Dates', 'warn');
      return;
    }
    if (scope === 'class' && !classId) {
      showPopup('Please select a target class for class-scoped window.', 'Target Class Required', 'warn');
      return;
    }

    var body = {
      scope: scope,
      deptId: deptId || null,
      classId: scope === 'class' ? classId : null,
      from: from,
      to: to,
      note: note
    };

    var btn = event && event.target ? event.target.querySelector('[type="submit"]') : document.querySelector('#m-create-window [type="submit"]');
    withBtn(btn, {
      busy: 'Creating…',
      done: 'Created',
      doneMs: 700,
      onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-create-window'); }
    }, function () {
      return apiCall('POST', '/devices/windows', body)
        .then(function (res) {
          showPopup('Registration window created successfully!', 'Registration Window Created', 'success');
          loadRegistrationWindows();
          loadTrustStats();
          return res;
        });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Couldn’t create the registration window', 'error', _dbErr);
    });
  }

  async function doCloseWindow(windowId) {
    const ok = await showConfirm(
      'Are you sure you want to close registration window ' + windowId + '?\n\nAdvisors will no longer be able to generate tickets under this window.',
      'Close Registration Window',
      null,
      null,
      { danger: true, confirmText: 'Close Window' }
    );
    if (!ok) return;

    var btn = document.querySelector('[onclick*="doCloseWindow(\'' + windowId + '\')"]');
    withBtn(btn, { busy: 'Closing…', done: 'Closed' }, function () {
      return apiCall('DELETE', '/devices/windows/' + windowId)
        .then(function (res) {
          showPopup('Registration window closed.', 'Window Closed', 'info');
          loadRegistrationWindows();
          loadTrustStats();
          return res;
        });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('The registration window wasn’t closed', 'error', _dbErr);
    });
  }

  /** What two students of a sharing case have in common, in plain words: one label for each signal that has a value. */
  var CASE_SIGNALS = {
    installId: 'Same app install',
    keyThumbprint: 'Same security key',
    fingerprint: 'Same device fingerprint',
    ip: 'Same network address',
    sessionTrackId: 'Same class session'
  };
  function _caseSignals(c) {
    var found = (c && c.signals) || {};
    return Object.keys(CASE_SIGNALS).filter(function (key) { return found[key]; }).map(function (key) { return CASE_SIGNALS[key]; });
  }

  // ─
  //  QUEUES & REQUESTS
  // ─
  function loadTrustQueues(opts) {
    var statusSel = document.getElementById('trust-queue-filter-status');
    var status = statusSel ? statusSel.value : '';

    var url = '/devices/replacement-requests' + (status ? '?status=' + encodeURIComponent(status) : '');
    var tbody = document.getElementById('trust-queues-tbody');
    if (tbody) tbody.innerHTML = _trustSkeletonRows(9, 5);

    return apiCall('GET', url).then(function (data) {
      var reqs = data?.requests || [];
      _trustState.queues = reqs;

      // Update badge
      var badge = document.getElementById('trust-queue-badge');
      var pendingCount = reqs.filter(function (r) { return r.status === 'FORWARDED_TO_ADMIN'; }).length;
      if (badge) {
        badge.textContent = pendingCount;
        badge.style.display = pendingCount > 0 ? 'inline-block' : 'none';
      }

      renderTrustQueuesTable(reqs);
    }).catch(function (err) {
      console.error('Failed to load queues:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:#dc2626;">Unable to load queued requests right now.</td></tr>';
      if (opts && opts.rethrow) throw err;
    });
  }

  function renderTrustQueuesTable(reqs) {
    var tbody = document.getElementById('trust-queues-tbody');
    if (!tbody) return;

    if (!reqs || reqs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--tmu);">No queued requests found.</td></tr>';
      return;
    }

    var html = reqs.map(function (r) {
      var s = r.studentId || {};
      var statusColor = r.status === 'APPROVED' ? '#16a34a' : (r.status === 'REJECTED' ? '#dc2626' : '#d97706');

      var actionHtml = '—';
      if (r.status === 'FORWARDED_TO_ADMIN' || r.status === 'PENDING_ADVISOR') {
        actionHtml = '<div style="display:flex;gap:4px;">' +
          '<button class="btn-sm btn-pri" onclick="doIssueReplacementTicket(\'' + r.requestId + '\')" title="Issue 12-char ticket">Issue Ticket</button>' +
          '<button class="btn-sm btn-out" style="color:#dc2626;border-color:#fecaca;" onclick="doRejectReplacementRequest(\'' + r.requestId + '\')">Reject</button>' +
        '</div>';
      }

      var advReview = r.reviewedByAdvisor?.name ? r.reviewedByAdvisor.name + (r.reviewedByAdvisor.note ? ' ("' + r.reviewedByAdvisor.note + '")' : '') : '—';

      return '<tr>' +
        '<td style="font-family:\'JetBrains Mono\',monospace;font-weight:600;">' + escapeHtml(r.requestId) + '</td>' +
        '<td><span style="font-weight:600;">' + escapeHtml(r.type) + '</span></td>' +
        '<td>' +
          '<div style="font-weight:600;">' + escapeHtml(s.fullName || 'Student') + '</div>' +
          '<div style="font-size:11px;color:var(--tmu);font-family:\'JetBrains Mono\',monospace;">' + escapeHtml(s.registerNo || r.studentTrackId) + '</div>' +
        '</td>' +
        '<td>' + escapeHtml(r.deptId?.name || '') + '</td>' +
        '<td><span style="text-transform:capitalize;">' + escapeHtml(r.reason) + '</span>' + (r.note ? '<br><small style="color:var(--tmu);">' + escapeHtml(r.note) + '</small>' : '') + '</td>' +
        '<td><span style="font-weight:700;color:' + statusColor + ';">' + escapeHtml(r.status) + '</span></td>' +
        '<td style="font-size:11.5px;color:var(--tmu);">' + new Date(r.createdAt).toLocaleDateString() + '</td>' +
        '<td style="font-size:12px;color:var(--tmu);max-width:180px;">' + escapeHtml(advReview) + '</td>' +
        '<td>' + actionHtml + '</td>' +
      '</tr>';
    }).join('');

    tbody.innerHTML = html;
  }

  async function doIssueReplacementTicket(requestId) {
    const ok = await showConfirm(
      'Issue a device replacement ticket for request ' + requestId + '?\n\nThis will generate a new 12-character credential for the student phone.',
      'Issue Replacement Ticket'
    );
    if (!ok) return;

    var btn = document.querySelector('[onclick*="doIssueReplacementTicket(\'' + requestId + '\')"]');
    withBtn(btn, { busy: 'Issuing Ticket…', done: 'Issued Ticket' }, function () {
      return apiCall('POST', '/devices/replacement-requests/' + requestId + '/issue')
        .then(function (res) {
          showPopup('Ticket ID: ' + res.ticketId + '\n12-Char Credential: ' + res.credential + '\nStudent: ' + res.studentName + ' (' + res.registerNo + ')\nValid for: 10 minutes\n\nPlease give this credential to the student to enter on their new device.', 'Replacement Ticket Issued', 'success');
          loadTrustQueues();
          loadTrustStats();
          return res;
        });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Unable to issue the registration ticket right now', 'error', _dbErr);
    });
  }

  async function doRejectReplacementRequest(requestId) {
    var note = await showPrompt('Please enter a rejection reason for request ' + requestId + ':', 'Rejected by administrator', 'Reject Request');
    if (note === null) return;
    note = note.trim() || 'Rejected by administrator';

    var btn = document.querySelector('[onclick*="doRejectReplacementRequest(\'' + requestId + '\')"]');
    withBtn(btn, { busy: 'Rejecting…', done: 'Rejected' }, function () {
      return apiCall('POST', '/devices/replacement-requests/' + requestId + '/reject', { note: note })
        .then(function (res) {
          showPopup('Request rejected.', 'Request Rejected', 'info');
          loadTrustQueues();
          return res;
        });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Couldn’t reject the replacement request', 'error', _dbErr);
    });
  }

  // ─
  //  REGISTRATION HISTORY
  // ─
  function loadTrustHistory(opts) {
    var stageSel = document.getElementById('trust-history-filter-stage');
    var stage = stageSel ? stageSel.value : '';

    var url = '/devices/history' + (stage ? '?stage=' + encodeURIComponent(stage) : '');
    var tbody = document.getElementById('trust-history-tbody');
    if (tbody) tbody.innerHTML = _trustSkeletonRows(9, 5);

    return apiCall('GET', url).then(function (data) {
      var tickets = data?.tickets || [];
      _trustState.history = tickets;
      renderTrustHistoryTable(tickets);
    }).catch(function (err) {
      console.error('Failed to load history:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:#dc2626;">Unable to load registration history right now.</td></tr>';
      if (opts && opts.rethrow) throw err;
    });
  }

  function renderTrustHistoryTable(tickets) {
    var tbody = document.getElementById('trust-history-tbody');
    if (!tbody) return;

    if (!tickets || tickets.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--tmu);">No registration tickets recorded.</td></tr>';
      return;
    }

    var html = tickets.map(function (t) {
      var s = t.student || {};
      var stageColor = t.stage === 'VERIFIED' ? '#16a34a' : (t.stage === 'ISSUED' ? '#2563eb' : '#64748b');

      return '<tr>' +
        '<td style="font-family:\'JetBrains Mono\',monospace;font-weight:600;">' + escapeHtml(t.ticketId) + '</td>' +
        '<td>' +
          '<div style="font-weight:600;">' + escapeHtml(s.fullName || 'Student') + '</div>' +
          '<div style="font-size:11px;color:var(--tmu);font-family:\'JetBrains Mono\',monospace;">' + escapeHtml(s.registerNo || t.studentTrackId) + '</div>' +
        '</td>' +
        '<td>' + escapeHtml(t.deptName || '') + '</td>' +
        '<td><span style="text-transform:capitalize;">' + escapeHtml(t.kind) + '</span></td>' +
        '<td><span style="font-weight:700;color:' + stageColor + ';">' + escapeHtml(t.stage) + '</span></td>' +
        '<td style="font-family:\'JetBrains Mono\',monospace;font-size:11.5px;">' + escapeHtml(t.deviceTrackId || '—') + '</td>' +
        '<td style="font-size:12px;">' + escapeHtml(t.issuedBy?.name || 'Advisor') + '</td>' +
        '<td style="font-size:11.5px;color:var(--tmu);">' + new Date(t.createdAt).toLocaleString('en-IN') + '</td>' +
        '<td style="font-size:11.5px;color:var(--tmu);">' + (t.usedAt ? new Date(t.usedAt).toLocaleString('en-IN') : '—') + '</td>' +
      '</tr>';
    }).join('');

    tbody.innerHTML = html;
  }

  // ─
  //  ADMIN DISPUTES QUEUE & DECISION
  // ─
  function loadAdminDisputes(opts) {
    var statusSel = document.getElementById('trust-disp-filter-status');
    var status = statusSel ? statusSel.value : '';

    var url = '/trust/disputes' + (status ? '?status=' + encodeURIComponent(status) : '');
    var tbody = document.getElementById('trust-disputes-tbody');
    if (tbody) tbody.innerHTML = _trustSkeletonRows(8, 5);

    return apiCall('GET', url).then(function (data) {
      var disputes = data?.disputes || [];
      _trustState.disputes = disputes;
      renderAdminDisputesTable(disputes);
    }).catch(function (err) {
      console.error('Failed to load admin disputes:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:#dc2626;">Unable to load disputes queue right now.</td></tr>';
      if (opts && opts.rethrow) throw err;
    });
  }

  function renderAdminDisputesTable(disputes) {
    var tbody = document.getElementById('trust-disputes-tbody');
    if (!tbody) return;

    if (!disputes || disputes.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--tmu);">No disputes in this queue.</td></tr>';
      return;
    }

    var html = disputes.map(function (d) {
      var s = d.studentId || {};
      var statusColor = d.status === 'ACCEPTED' ? '#16a34a' : (d.status.startsWith('REJECTED') ? '#dc2626' : '#d97706');
      var statusBg = d.status === 'ACCEPTED' ? '#dcfce7' : (d.status.startsWith('REJECTED') ? '#fee2e2' : '#fef3c7');
      var statusBadge = '<span style="background:' + statusBg + ';color:' + statusColor + ';padding:2px 8px;border-radius:10px;font-size:11px;font-weight:700;">' + escapeHtml(d.status) + '</span>';

      var advAct = d.advisorReview?.action ? ('<b>' + escapeHtml(d.advisorReview.action) + '</b>' + (d.advisorReview.note ? '<br><small style="color:var(--tmu); font-size:11px;">"' + escapeHtml(d.advisorReview.note) + '"</small>' : '')) : '—';
      var dateStr = d.eventDate ? new Date(d.eventDate).toLocaleDateString() : '—';

      return '<tr>' +
        '<td style="font-family:\'JetBrains Mono\',monospace;font-weight:600;">' + escapeHtml(d.disputeTrackId) + '</td>' +
        '<td>' +
          '<div style="font-weight:600;">' + escapeHtml(d.studentName || s.fullName || 'Student') + '</div>' +
          '<div style="font-size:11px;color:var(--tmu);font-family:\'JetBrains Mono\',monospace;">' + escapeHtml(d.regNo || s.registerNo || d.studentTrackId) + '</div>' +
        '</td>' +
        '<td>' + escapeHtml(d.className || '') + (d.deptCode ? ' (' + escapeHtml(d.deptCode) + ')' : '') + '</td>' +
        '<td><div><b>' + escapeHtml(d.eventType) + '</b></div><div style="font-size:11px;color:var(--tmu);">' + dateStr + '</div></td>' +
        '<td style="color:#dc2626;font-weight:800;">-' + (d.pointsDeducted || 0) + '</td>' +
        '<td>' + statusBadge + '</td>' +
        '<td style="font-size:12px;max-width:200px;">' + advAct + '</td>' +
        '<td style="text-align:right;"><button class="btn-sm btn-pri" onclick="openAdminDisputeDrawer(\'' + d._id + '\')">Inspect &amp; Decide</button></td>' +
      '</tr>';
    }).join('');

    tbody.innerHTML = html;
  }

  // "PENDING_ADMIN" reads "Pending admin"
  function plainWord(v) { v = String(v || '').replace(/_/g, ' ').toLowerCase(); return v.charAt(0).toUpperCase() + v.slice(1); }

  function said(title, words, who) {
    return words ? '<section class="rec-part"><header><h4>' + title + '</h4></header><blockquote class="ts-said">' + escapeHtml(words) + (who ? '<small>' + escapeHtml(who) + '</small>' : '') + '</blockquote></section>' : '';
  }

  function openAdminDisputeDrawer(disputeId) {
    var dispute = (_trustState.disputes || []).find(function (d) { return String(d._id) === String(disputeId); });
    if (!dispute) return;

    var titleEl = document.getElementById('admin-disp-title');
    var bodyEl = document.getElementById('admin-disp-body');
    var actEl = document.getElementById('admin-disp-actions');
    if (!bodyEl || !actEl) return;

    if (titleEl) titleEl.textContent = 'Attendance dispute by ' + (dispute.studentName || 'a student');

    var snap = dispute.evidenceSnapshot || {}, devSnap = snap.deviceSnapshot || {}, points = Number(dispute.pointsDeducted) || 0;
    var teacher = dispute.teacherInvolved || {}, advisor = dispute.advisorReview || {};
    var html = window.MusterRec.pairs([
      { label: 'Student', value: dispute.studentName, sub: [dispute.regNo, dispute.className].filter(Boolean).join(', ') },
      { label: 'Number', value: dispute.disputeTrackId },
      { label: 'What happened', value: EVENTS[dispute.eventType] || dispute.eventType, sub: points ? points + (points === 1 ? ' point' : ' points') + ' taken away' : '' },
      { label: 'Day', value: day(dispute.eventDate) }
    ]) + said('The student says', dispute.reason) + said('The teacher says', teacher.statement, teacher.teacherName) + said('The class advisor says', advisor.note, advisor.advisorName) +
      '<section class="rec-part"><header><h4>What was recorded at that time</h4></header>' + window.MusterRec.pairs([
        { label: 'Class', value: (snap.attendanceSession && (snap.attendanceSession.sessionTrackId || (snap.attendanceSession.date && 'On ' + day(snap.attendanceSession.date)))) || 'Live class' },
        { label: 'Teacher check', value: plainWord(snap.teacherVerification && snap.teacherVerification.result) },
        { label: 'Device score', value: devSnap.deviceScoreAtMark !== undefined ? devSnap.deviceScoreAtMark + ' of 50' : '' },
        { label: 'Risk', value: plainWord(devSnap.riskLevelAtMark) },
        { label: 'Trust score', value: (snap.trustBefore || 100) + ' before, ' + (snap.trustAfter || 100) + ' after' },
        { label: 'Reasons', value: (snap.riskReasons || []).join(', ') || 'None' }
      ]) + '</section>';

    if (['PENDING_ADMIN', 'PENDING_ADVISOR'].includes(dispute.status)) {
      html += '<section class="rec-part"><header><h4>Your decision</h4></header>' +
        '<div class="fg"><label class="fl" for="admin-disp-note">Note for the student <span class="req">*</span></label><textarea class="fc" id="admin-disp-note" rows="3" placeholder="Why you accept or reject it" required></textarea></div>' +
        '<div class="fg"><label class="fl" for="admin-disp-new-score">New trust score (optional)</label><input type="number" class="fc" id="admin-disp-new-score" min="0" max="100" inputmode="numeric" aria-describedby="admin-disp-hint">' +
        '<p class="ts-hint" id="admin-disp-hint">Leave it empty to give back ' + (points === 1 ? 'the 1 point.' : 'the ' + points + ' points.') + '</p></div></section>';
      actEl.innerHTML = '<button type="button" class="btn-out" onclick="closeModalBg(\'m-admin-dispute-drawer\')">Cancel</button>' +
        '<button type="button" class="btn btn-danger" onclick="submitAdminDisputeDecision(\'' + dispute._id + '\', \'REJECT\')">Reject dispute</button>' +
        '<button type="button" class="btn-pri" onclick="submitAdminDisputeDecision(\'' + dispute._id + '\', \'ACCEPT\')">Accept and correct</button>';
    } else {
      html += '<div class="mp-note" style="margin-top:20px">This dispute is closed: ' + escapeHtml(plainWord(dispute.status).toLowerCase()) + '.</div>';
      actEl.innerHTML = '<button type="button" class="btn-out" onclick="closeModalBg(\'m-admin-dispute-drawer\')">Close</button>';
    }

    bodyEl.innerHTML = html;
    if (typeof openModal_ === 'function') openModal_('m-admin-dispute-drawer');
  }

  async function submitAdminDisputeDecision(disputeId, decision) {
    var note = document.getElementById('admin-disp-note')?.value?.trim();
    if (!note) {
      showPopup('Please provide a decision note explaining your rationale.', 'Decision Note Required', 'warn');
      return;
    }

    var scoreVal = document.getElementById('admin-disp-new-score')?.value;
    var newTrustScore = scoreVal ? Number(scoreVal) : null;

    var confirmMsg = decision === 'ACCEPT'
      ? 'Are you sure you want to ACCEPT this dispute?\n\nThis will automatically:\n• Correct attendance to Present\n• Restore trust points\n• Remove active locks\n• Award +2% one-time semester bonus\n• Record an institutional grievance'
      : 'Are you sure you want to REJECT this dispute?';

    const ok = await showConfirm(
      confirmMsg,
      decision === 'ACCEPT' ? 'Accept Attendance Dispute' : 'Reject Attendance Dispute',
      null,
      null,
      { danger: decision !== 'ACCEPT', confirmText: decision === 'ACCEPT' ? 'Accept Dispute' : 'Reject Dispute' }
    );
    if (!ok) return;

    var btn = document.querySelector('[onclick*="submitAdminDisputeDecision(\'' + disputeId + '\', \'' + decision + '\')"]');
    withBtn(btn, {
      busy: decision === 'ACCEPT' ? 'Accepting…' : 'Rejecting…',
      done: decision === 'ACCEPT' ? 'Accepted' : 'Rejected',
      doneMs: 700,
      onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-admin-dispute-drawer'); }
    }, function () {
      return apiCall('POST', '/trust/disputes/' + disputeId + '/decide', {
        decision: decision,
        note: note,
        newTrustScore: newTrustScore
      })
        .then(function (res) {
          showPopup(res.message || 'Dispute decision processed successfully!', 'Dispute Decision Processed', 'success');
          loadAdminDisputes();
          loadTrustStudents();
          loadTrustStats();
          return res;
        });
    })
      .catch(function () {
        if (typeof dbToast === 'function') dbToast(decision === 'ACCEPT' ? 'Your decision on this dispute wasn’t saved. Please try again.' : 'Saving your decision on this dispute didn’t work. Check your connection and try again.', 'error');
      });
  }

  // ─
  //  DEVICE SHARING & FRIEND-MARKING CASES
  // ─
  function loadDeviceShareCases(opts) {
    var statusSel = document.getElementById('trust-cases-filter-status');
    var status = statusSel ? statusSel.value : '';

    var url = '/trust/cases' + (status ? '?status=' + encodeURIComponent(status) : '');
    var tbody = document.getElementById('trust-cases-tbody');
    if (tbody) tbody.innerHTML = _trustSkeletonRows(8, 5);

    return apiCall('GET', url).then(function (data) {
      var cases = data?.cases || [];
      _trustState.cases = cases;
      renderDeviceShareCasesTable(cases);
    }).catch(function (err) {
      console.error('Failed to load device share cases:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:#dc2626;">Unable to load device share cases right now.</td></tr>';
      if (opts && opts.rethrow) throw err;
    });
  }

  function renderDeviceShareCasesTable(cases) {
    var tbody = document.getElementById('trust-cases-tbody');
    if (!tbody) return;

    if (!cases || cases.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--tmu);">No device sharing cases in this queue.</td></tr>';
      return;
    }

    var html = cases.map(function (c) {
      var statusColor = c.status === 'CONFIRMED' ? '#dc2626' : (c.status === 'DISMISSED' ? '#64748b' : '#d97706');
      var statusBg = c.status === 'CONFIRMED' ? '#fee2e2' : (c.status === 'DISMISSED' ? '#f1f5f9' : '#fef3c7');
      var statusBadge = '<span style="background:' + statusBg + ';color:' + statusColor + ';padding:2px 8px;border-radius:10px;font-size:11px;font-weight:700;">' + escapeHtml(c.status) + '</span>';

      var studentsHtml = (c.students || []).map(function (st) {
        var sObj = st.studentId || {};
        var sName = sObj.fullName || sObj.name || 'Student';
        var sReg = sObj.registerNo || st.studentTrackId || '—';
        return '<div style="margin-bottom:3px;"><span style="font-weight:600;">' + escapeHtml(sName) + '</span> <small style="color:var(--tmu);font-family:\'JetBrains Mono\',monospace;">(' + escapeHtml(sReg) + ')</small></div>';
      }).join('');

      var signalsHtml = _caseSignals(c).map(function (sig) {
        return '<span style="display:inline-block;background:#f1f5f9;color:#334155;padding:1px 6px;border-radius:6px;font-size:10.5px;font-family:\'JetBrains Mono\',monospace;margin:1px 2px;">' + escapeHtml(sig) + '</span>';
      }).join(' ');

      var srcBadge = c.detectionSource === 'REGISTRATION'
        ? '<span style="background:#e0e7ff;color:#3730a3;padding:2px 7px;border-radius:6px;font-size:11px;font-weight:600;">Registration</span>'
        : '<span style="background:#fef3c7;color:#92400e;padding:2px 7px;border-radius:6px;font-size:11px;font-weight:600;">Attendance</span>';

      var dateStr = c.createdAt ? new Date(c.createdAt).toLocaleDateString() : '—';

      var decisionSummary = '—';
      if (c.status === 'CONFIRMED') {
        decisionSummary = '<span style="font-size:11.5px;color:#dc2626;font-weight:600;">Penalized (-' + (c.penalties?.adjustmentPercentage || 5) + '%, ' + (c.penalties?.absentDaysApplied || 7) + 'd Abs, ' + (c.penalties?.lockDaysApplied || 15) + 'd Lock)</span>';
      } else if (c.status === 'DISMISSED') {
        decisionSummary = '<span style="font-size:11.5px;color:var(--tmu);">Dismissed by ' + escapeHtml(c.decision?.decidedBy?.name || 'Admin') + '</span>';
      } else {
        decisionSummary = '<span style="font-size:11.5px;color:#d97706;font-weight:600;">Pending Review</span>';
      }

      var actionText = c.status === 'OPEN' ? 'Review &amp; Penalize' : 'Inspect Details';

      return '<tr>' +
        '<td style="font-family:\'JetBrains Mono\',monospace;font-weight:600;">' + escapeHtml(c.caseId) + '</td>' +
        '<td>' + studentsHtml + '</td>' +
        '<td>' + srcBadge + '</td>' +
        '<td>' + signalsHtml + '</td>' +
        '<td style="font-size:11.5px;color:var(--tmu);">' + dateStr + '</td>' +
        '<td>' + statusBadge + '</td>' +
        '<td style="max-width:200px;">' + decisionSummary + '</td>' +
        '<td style="text-align:right;"><button class="btn-sm btn-pri" onclick="openDeviceShareCaseDrawer(\'' + c._id + '\')">' + actionText + '</button></td>' +
      '</tr>';
    }).join('');

    tbody.innerHTML = html;
  }

  function openDeviceShareCaseDrawer(caseId) {
    var c = (_trustState.cases || []).find(function (item) {
      return String(item._id) === String(caseId) || String(item.caseId) === String(caseId);
    });
    if (!c) return;

    var titleEl = document.getElementById('admin-case-title');
    var bodyEl = document.getElementById('admin-case-body');
    var actEl = document.getElementById('admin-case-actions');
    if (!bodyEl || !actEl) return;

    if (titleEl) titleEl.textContent = 'One device, two students';

    var devInfo = c.deviceInfo || {}, note = c.decision && c.decision.note;
    var html = window.MusterRec.pairs((c.students || []).map(function (st, n) {
      var who = st.studentId || {};
      return { label: n === 0 ? 'Used it first' : 'Used it later', value: who.fullName || who.name || 'Student', sub: [who.registerNo || st.studentTrackId, who.currentSemester ? 'semester ' + who.currentSemester : ''].filter(Boolean).join(', ') };
    }).concat([
      { label: 'Case', value: c.caseId, sub: c.deptId && c.deptId.name },
      { label: 'Found', value: c.createdAt ? new Date(c.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '', sub: c.detectionSource === 'REGISTRATION' ? 'when a phone was registered' : 'when attendance was marked' }
    ])) + '<section class="rec-part"><header><h4>What is the same</h4></header><div class="rd-flags">' + _caseSignals(c).map(function (x) { return '<span>' + escapeHtml(x) + '</span>'; }).join('') + '</div>' +
      window.MusterRec.pairs([
        { label: 'IP address', value: devInfo.ip },
        { label: 'Device mark', value: (devInfo.rawFingerprint || '').slice(0, 16) },
        { label: 'Browser', value: devInfo.userAgent },
        { label: 'Class', value: c.attendanceSessionId }
      ].filter(function (x) { return x.value; })) + '</section>';

    var close = '<button type="button" class="btn-out" onclick="closeModalBg(\'m-admin-case-drawer\')">';
    if (c.status === 'CONFIRMED') {
      var pen = c.penalties || {};
      html += '<div class="mp-note danger" style="margin-top:20px"><b>Friend marking was confirmed.</b> For both students the marks they made themselves in the last ' + (pen.absentDaysApplied || 7) + ' days became absent, ' +
        'self-attendance is locked for ' + (pen.lockDaysApplied || 15) + ' days, and ' + (pen.adjustmentPercentage || 5) + '% is taken off their attendance.' + (note ? ' Note: “' + escapeHtml(note) + '”' : '') + '</div>';
      actEl.innerHTML = close + 'Close</button>';
    } else if (c.status === 'DISMISSED') {
      html += '<div class="mp-note" style="margin-top:20px"><b>Closed without a penalty.</b>' + (note ? ' Note: “' + escapeHtml(note) + '”' : '') + '</div>';
      actEl.innerHTML = close + 'Close</button>';
    } else {
      html += '<section class="rec-part"><header><h4>Your decision</h4></header><div class="mp-two">' +
        '<div class="fg"><label class="fl" for="admin-case-absent-days">Days that become absent</label><input type="number" class="fc" id="admin-case-absent-days" value="7" min="1" max="60"><p class="ts-hint">Counted back from today. The usual is 7.</p></div>' +
        '<div class="fg"><label class="fl" for="admin-case-lock-days">Days without self-attendance</label><input type="number" class="fc" id="admin-case-lock-days" value="15" min="1" max="90"><p class="ts-hint">The usual is 15.</p></div></div>' +
        '<div class="fg"><label class="fl" for="admin-case-note">Note <span class="req">*</span></label><textarea class="fc" id="admin-case-note" rows="3" placeholder="Why you decide this. Both students can read it" required></textarea></div></section>';
      actEl.innerHTML = close + 'Cancel</button><button type="button" class="btn-out" onclick="submitDeviceShareDecision(\'' + c._id + '\', \'DISMISS\')">Close without a penalty</button>' +
        '<button type="button" class="btn btn-danger" onclick="submitDeviceShareDecision(\'' + c._id + '\', \'CONFIRM\')">Penalise both students</button>';
    }

    bodyEl.innerHTML = html;
    if (typeof openModal_ === 'function') openModal_('m-admin-case-drawer');
  }

  async function submitDeviceShareDecision(caseId, action) {
    var note = document.getElementById('admin-case-note')?.value?.trim();

    if (action === 'DISMISS') {
      if (!note) {
        note = await showPrompt('Please provide a dismissal note for case ' + caseId + ':', 'Dismissed by administrator', 'Dismiss Case');
        if (note === null) return;
        note = note.trim() || 'Dismissed by administrator';
      }

      const okDismiss = await showConfirm('Dismiss this device sharing case without penalties?', 'Dismiss Case');
      if (!okDismiss) return;

      var dismissBtn = document.querySelector('[onclick*="submitDeviceShareDecision(\'' + caseId + '\', \'DISMISS\')"]');
      withBtn(dismissBtn, {
        busy: 'Dismissing…',
        done: 'Dismissed',
        doneMs: 700,
        onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-admin-case-drawer'); }
      }, function () {
        return apiCall('POST', '/trust/cases/' + caseId + '/dismiss', { note: note })
          .then(function (res) {
            showPopup(res.message || 'Case dismissed.', 'Case Dismissed', 'info');
            loadDeviceShareCases();
            loadTrustStats();
            return res;
          });
      }).catch(function (_dbErr) {
        if (typeof dbToast === 'function') dbToast('Something went wrong while updating the case', 'error', _dbErr);
      });
      return;
    }

    if (action === 'CONFIRM') {
      if (!note) {
        showPopup('Please provide a decision note explaining your rationale before confirming penalties.', 'Decision Note Required', 'warn');
        return;
      }

      var absentDays = parseInt(document.getElementById('admin-case-absent-days')?.value || '7', 10);
      var lockDays = parseInt(document.getElementById('admin-case-lock-days')?.value || '15', 10);

      var confirmMsg = '⚠️ CONFIRM FRIEND-MARKING & EXECUTE PENALTIES?\n\n'
        + 'This will apply the following penalties to BOTH students:\n'
        + '1. Turn all self-marked attendance in the past ' + absentDays + ' days to ABSENT.\n'
        + '2. Lock self-attendance for ' + lockDays + ' days (cannot scan QR / Quick Pass).\n'
        + '3. Apply -5% attendance adjustment to semester attendance total.\n'
        + '4. Write immutable DEVICE_SHARED trust ledger events.\n\n'
        + 'Are you sure you want to proceed?';

      const okConfirm = await showConfirm(
        confirmMsg,
        'Confirm Friend-Marking Penalties',
        null,
        null,
        { danger: true, confirmText: 'Confirm Penalties' }
      );
      if (!okConfirm) return;

      var confirmBtn = document.querySelector('[onclick*="submitDeviceShareDecision(\'' + caseId + '\', \'CONFIRM\')"]');
      withBtn(confirmBtn, {
        busy: 'Penalizing…',
        done: 'Penalized',
        doneMs: 700,
        onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-admin-case-drawer'); }
      }, function () {
        return apiCall('POST', '/trust/cases/' + caseId + '/confirm', {
          absentDays: absentDays,
          lockDays: lockDays,
          reason: note
        })
          .then(function (res) {
            showPopup(res.message || 'Friend-marking penalties executed successfully!', 'Penalties Executed', 'warn');
            loadDeviceShareCases();
            loadTrustStudents();
            loadTrustStats();
            return res;
          });
      }).catch(function (_dbErr) {
        if (typeof dbToast === 'function') dbToast('Unable to update the case right now', 'error', _dbErr);
      });
    }
  }

  // ─
  //  WINDOW EXPORTS
  // ─
  window.initTrustDevicesModule = initTrustDevicesModule;
  window.refreshTrustModule = refreshTrustModule;
  window.switchTrustSubTab = switchTrustSubTab;
  window.debounceTrustStudentSearch = debounceTrustStudentSearch;
  window.loadTrustStudents = loadTrustStudents;
  window.openTrustStudentDrawer = openTrustStudentDrawer;
  window.switchDrawerTab = switchDrawerTab;
  window.MusterTrustView = { mount: mountTrustView };
  window.openAdjustScoreModal = openAdjustScoreModal;
  window.onAdjustDeltaInput = onAdjustDeltaInput;
  window.submitAdjustScore = submitAdjustScore;
  window.doResetStudentScore = doResetStudentScore;
  window.doUnlockStudent = doUnlockStudent;
  window.openRevokeDeviceModal = openRevokeDeviceModal;
  window.submitRevokeDevice = submitRevokeDevice;
  window.openCreateWindowModal = openCreateWindowModal;
  window.onWindowScopeChange = onWindowScopeChange;
  window.onWindowDeptChange = onWindowDeptChange;
  window.onTrustDeptFilterChange = onTrustDeptFilterChange;
  window.submitCreateWindow = submitCreateWindow;
  window.doCloseWindow = doCloseWindow;
  window.loadTrustQueues = loadTrustQueues;
  window.doIssueReplacementTicket = doIssueReplacementTicket;
  window.doRejectReplacementRequest = doRejectReplacementRequest;
  window.loadTrustHistory = loadTrustHistory;
  window.loadAdminDisputes = loadAdminDisputes;
  window.renderAdminDisputesTable = renderAdminDisputesTable;
  window.openAdminDisputeDrawer = openAdminDisputeDrawer;
  window.submitAdminDisputeDecision = submitAdminDisputeDecision;
  window.loadDeviceShareCases = loadDeviceShareCases;
  window.renderDeviceShareCasesTable = renderDeviceShareCasesTable;
  window.openDeviceShareCaseDrawer = openDeviceShareCaseDrawer;
  window.submitDeviceShareDecision = submitDeviceShareDecision;
  window.loadTrustSettingsSubTab = loadTrustSettingsSubTab;

})(window, document);

