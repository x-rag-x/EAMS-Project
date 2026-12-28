/**
 * public/js/pages/admin.trust.js
 * Trust & Devices Admin Module (Redesigned)
 * Manages Student Device Registry, Trust Score Ledger, Two-Person Rules,
 * Registration Windows, Ticket History, and Unified Decision Queue.
 */

(function (window, document) {
  'use strict';

  var _trustState = {
    students: [],
    selectedStudent: null,
    windows: [],
    queues: [],
    disputes: [],
    cases: [],
    history: [],
    stats: { total: 0, normal: 0, monitor: 0, verify: 0, highRisk: 0, locked: 0, withDevice: 0 },
    decisionKind: 'all',
    decisionStage: 'mine',
    searchDebounceTimer: null,
    currentSubTab: 'queues',
    allDepts: null,
    allClasses: null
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
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function bandMeta(score, bandKey) {
    var k = String(bandKey || '').toLowerCase();
    if (!k) {
      k = score >= 80 ? 'normal' : (score >= 60 ? 'monitor' : (score >= 40 ? 'verify' : 'high_risk'));
    }
    if (k === 'normal') return { key: 'normal', label: 'Normal', ink: 'var(--gD)', bg: 'var(--gLt)' };
    if (k === 'monitor' || k === 'watch') return { key: 'monitor', label: 'Watch', ink: 'var(--warn)', bg: 'var(--warn-lt)' };
    if (k === 'verify') return { key: 'verify', label: 'Teacher check', ink: '#c2410c', bg: '#fff7ed' };
    return { key: 'high_risk', label: 'High risk', ink: 'var(--danger)', bg: 'var(--danger-lt)' };
  }

  function fmtShortDate(v) {
    if (!v) return '—';
    try {
      return new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    } catch (e) {
      return '—';
    }
  }

  function fmtShortDateTime(v) {
    if (!v) return '—';
    try {
      var d = new Date(v);
      return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ', ' +
        d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }).replace(' ', '').toLowerCase();
    } catch (e) {
      return '—';
    }
  }

  function day(v) {
    return v ? new Date(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  }

  function plainWord(v) {
    v = String(v || '').replace(/_/g, ' ').toLowerCase();
    return v ? (v.charAt(0).toUpperCase() + v.slice(1)) : '';
  }

  function _trustSkeletonRows(cols, rows) {
    var trs = [];
    for (var r = 0; r < (rows || 6); r++) {
      var tds = [];
      for (var c = 0; c < (cols || 7); c++) {
        var w = c === 0 ? '70%' : (50 + ((r + c) % 3) * 14) + '%';
        tds.push('<td><div class="ui-skeleton ui-skeleton-td" style="width:' + w + ';"></div></td>');
      }
      trs.push('<tr class="ui-skeleton-tr" aria-hidden="true">' + tds.join('') + '</tr>');
    }
    return trs.join('');
  }

  // ── Init & Refresh ──
  function initTrustDevicesModule() {
    updateDeptLabel();
    populateDeptAndClassFilters();
    loadTrustStats();
    switchTrustSubTab(_trustState.currentSubTab || 'queues');
  }

  function refreshTrustModule() {
    var btn = document.getElementById('trust-refresh-btn');
    populateDeptAndClassFilters();
    loadTrustStats();
    var run = function () {
      var tab = _trustState.currentSubTab;
      if (tab === 'students') return loadTrustStudents({ rethrow: true });
      if (tab === 'windows' || tab === 'history') {
        return Promise.all([loadRegistrationWindows({ rethrow: true }), loadTrustHistory({ rethrow: true })]);
      }
      if (tab === 'settings') return loadTrustSettingsSubTab();
      return loadAllDecisionQueues({ rethrow: true });
    };
    if (typeof withBtn === 'function' && btn) {
      return withBtn(btn, { busy: 'Refreshing…', done: 'Refreshed' }, run).catch(function (_dbErr) {
        if (typeof dbToast === 'function') dbToast('Couldn’t refresh Trust & Devices', 'error', _dbErr);
      });
    }
    return run();
  }

  function updateDeptLabel() {
    var lbl = document.getElementById('trust-dept-label');
    if (!lbl) return;
    var isSudo = isCurrentUserSudo();
    var myDept = getCurrentUserDeptInfo();
    if (!isSudo && myDept.name) {
      lbl.textContent = myDept.name;
    } else {
      var deptSel = document.getElementById('trust-filter-dept');
      if (deptSel && deptSel.value && deptSel.selectedIndex > 0) {
        lbl.textContent = deptSel.options[deptSel.selectedIndex].text.replace(/\s*\([^)]*\)\s*$/, '');
      } else {
        lbl.textContent = 'All departments';
      }
    }
  }

  function populateDeptAndClassFilters() {
    var deptSel = document.getElementById('trust-filter-dept');
    var winDeptSel = document.getElementById('win-dept');
    var deptFg = document.getElementById('trust-dept-fg');

    var isSudo = isCurrentUserSudo();
    var myDept = getCurrentUserDeptInfo();

    var depts = (typeof DB !== 'undefined' && DB.get) ? (DB.get('depts') || []) : [];
    var classes = (typeof DB !== 'undefined' && DB.get) ? (DB.get('classes') || []) : [];

    if (deptFg) deptFg.style.display = (!isSudo && myDept.id) ? 'none' : 'flex';

    function renderDepts(deptList) {
      var progDepts = (deptList || []).filter(function (d) {
        var cat = String((d && d.category) || 'programme').toLowerCase();
        return cat !== 'supporting' && cat !== 'service';
      });
      if (deptSel) {
        var curDept = deptSel.value || '';
        deptSel.innerHTML = '<option value="">All Departments</option>' +
          progDepts.map(function (d) {
            var sel = String(d._id) === String(curDept) ? ' selected' : '';
            return '<option value="' + escapeHtml(d._id) + '"' + sel + '>' + escapeHtml(d.name) + (d.code ? ' (' + escapeHtml(d.code) + ')' : '') + '</option>';
          }).join('');
      }
      if (winDeptSel) {
        if (!isSudo && myDept.id) {
          winDeptSel.innerHTML = '<option value="' + escapeHtml(myDept.id) + '">' + escapeHtml(myDept.name || 'My Department') + '</option>';
          winDeptSel.disabled = true;
        } else {
          winDeptSel.disabled = false;
          var curWinDept = winDeptSel.value || '';
          winDeptSel.innerHTML = '<option value="">Select Department</option>' +
            progDepts.map(function (d) {
              var sel = String(d._id) === String(curWinDept) ? ' selected' : '';
              return '<option value="' + escapeHtml(d._id) + '"' + sel + '>' + escapeHtml(d.name) + (d.code ? ' (' + escapeHtml(d.code) + ')' : '') + '</option>';
            }).join('');
        }
      }
      updateDeptLabel();
    }

    if (depts.length) renderDepts(depts);

    var activeDeptId = (!isSudo && myDept.id) ? myDept.id : (deptSel ? deptSel.value : '');
    if (classes.length) updateClassDropdowns(classes, activeDeptId);

    Promise.all([
      apiCall('GET', '/classes').catch(function () { return []; }),
      apiCall('GET', '/departments').catch(function () { return []; })
    ]).then(function (results) {
      var fetchedClasses = Array.isArray(results[0]) ? results[0] : ((results[0] && results[0].data) || []);
      var fetchedDepts = Array.isArray(results[1]) ? results[1] : ((results[1] && results[1].data) || []);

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

    var filtered = (classes || []).slice();
    if (targetDeptId) {
      filtered = filtered.filter(function (c) {
        var cDeptId = c.deptId ? (c.deptId._id ? String(c.deptId._id) : String(c.deptId)) : '';
        return cDeptId === String(targetDeptId);
      });
    }
    filtered.sort(function (a, b) {
      return (a.name || '').localeCompare(b.name || '');
    });

    function buildOpts(curVal) {
      return filtered.map(function (c) {
        var label = c.name || '';
        if (c.section && label.toLowerCase().indexOf(c.section.toLowerCase()) === -1) {
          label += ' (' + c.section + ')';
        }
        var isSel = String(c._id) === String(curVal) ? ' selected' : '';
        return '<option value="' + escapeHtml(c._id) + '"' + isSel + '>' + escapeHtml(label) + '</option>';
      }).join('');
    }

    if (classSel) classSel.innerHTML = '<option value="">All classes</option>' + buildOpts(classSel.value);
    if (winClassSel) winClassSel.innerHTML = '<option value="">Select Target Class</option>' + buildOpts(winClassSel.value);
  }

  function onTrustDeptFilterChange() {
    var deptSel = document.getElementById('trust-filter-dept');
    var selectedDeptId = deptSel ? deptSel.value : '';
    var classes = _trustState.allClasses || ((typeof DB !== 'undefined' && DB.get) ? (DB.get('classes') || []) : []);
    updateClassDropdowns(classes, selectedDeptId);
    updateDeptLabel();
    loadTrustStats();
    loadTrustStudents();
  }

  // ── Subtab Switching (maps legacy 'history' route to Registration view) ──
  function switchTrustSubTab(tabName) {
    var resolved = (tabName === 'history') ? 'windows' : tabName;
    if (['queues', 'students', 'windows', 'settings'].indexOf(resolved) === -1) resolved = 'queues';
    _trustState.currentSubTab = tabName;

    ['queues', 'students', 'windows', 'settings'].forEach(function (t) {
      var btn = document.getElementById('trust-tab-btn-' + t);
      var view = document.getElementById('trust-subtab-' + t);
      if (btn) btn.classList.toggle('act', t === resolved);
      if (view) view.style.display = (t === resolved) ? 'block' : 'none';
    });

    // Header primary action swaps cleanly on Rules tab
    var refreshBtn = document.getElementById('trust-refresh-btn');
    var createBtn = document.getElementById('btn-create-window-top');
    var hubLink = document.getElementById('btn-trust-settings-hub');
    if (refreshBtn) refreshBtn.textContent = (resolved === 'settings') ? 'Reload' : 'Refresh';
    if (createBtn) createBtn.style.display = (resolved === 'settings') ? 'none' : '';
    if (hubLink) hubLink.style.display = (resolved === 'settings') ? 'inline-flex' : 'none';

    if (resolved === 'students') {
      loadTrustStudents();
    } else if (resolved === 'windows') {
      loadRegistrationWindows();
      loadTrustHistory();
      if (tabName === 'history') {
        var histSec = document.getElementById('trust-history-section');
        if (histSec && histSec.scrollIntoView) {
          setTimeout(function () { histSec.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 60);
        }
      }
    } else if (resolved === 'queues') {
      loadAllDecisionQueues();
    } else if (resolved === 'settings') {
      loadTrustSettingsSubTab();
    }
  }

  // ── KPI Stats & Spread Bar ──
  function applyStatsToDom(st) {
    _trustState.stats = st;
    var map = {
      'trust-stat-total': st.total,
      'trust-stat-normal': st.normal,
      'trust-stat-watch': st.monitor,
      'trust-stat-check': st.verify,
      'trust-stat-risk': st.highRisk,
      'trust-stat-locked': st.locked,
      'trust-stat-devices': st.withDevice,
      'tr-tile-all': st.total,
      'tr-tile-normal': st.normal,
      'tr-tile-monitor': st.monitor,
      'tr-tile-verify': st.verify,
      'tr-tile-risk': st.highRisk
    };
    Object.keys(map).forEach(function (id) {
      var node = document.getElementById(id);
      if (node && map[id] !== undefined && map[id] !== null) node.textContent = map[id];
    });

    var segs = [
      ['trust-seg-normal', st.normal],
      ['trust-seg-watch', st.monitor],
      ['trust-seg-check', st.verify],
      ['trust-seg-risk', st.highRisk]
    ];
    segs.forEach(function (pair) {
      var el = document.getElementById(pair[0]);
      if (!el) return;
      var val = Number(pair[1] || 0);
      el.hidden = val <= 0;
      el.style.flex = String(val > 0 ? val : 0);
    });
  }

  function loadTrustStats() {
    var deptSel = document.getElementById('trust-filter-dept');
    var deptQ = (deptSel && deptSel.value) ? ('&deptId=' + encodeURIComponent(deptSel.value)) : '';

    apiCall('GET', '/trust/students?limit=1' + deptQ).then(function (data) {
      if (!data) return;
      var stats = data.stats || {};
      var total = typeof stats.total === 'number' ? stats.total : (typeof data.total === 'number' ? data.total : 0);
      var locked = typeof stats.locked === 'number' ? stats.locked : 0;
      var normal = typeof stats.normal === 'number' ? stats.normal : 0;
      var withDevice = typeof stats.withDevice === 'number' ? stats.withDevice : 0;

      if (typeof stats.monitor === 'number' && typeof stats.verify === 'number' && typeof stats.highRisk === 'number') {
        applyStatsToDom({
          total: total, normal: normal, monitor: stats.monitor, verify: stats.verify,
          highRisk: stats.highRisk, locked: locked, withDevice: withDevice
        });
        return;
      }

      // Compute band counts cleanly without changing backend
      Promise.all([
        apiCall('GET', '/trust/students?limit=1&band=monitor' + deptQ).catch(function () { return {}; }),
        apiCall('GET', '/trust/students?limit=1&band=verify' + deptQ).catch(function () { return {}; }),
        apiCall('GET', '/trust/students?limit=1&band=disabled' + deptQ).catch(function () { return {}; })
      ]).then(function (res) {
        applyStatsToDom({
          total: total,
          normal: normal,
          monitor: Number((res[0] && res[0].total) || 0),
          verify: Number((res[1] && res[1].total) || 0),
          highRisk: Number((res[2] && res[2].total) || 0),
          locked: locked,
          withDevice: withDevice
        });
      });
    }).catch(function (err) {
      console.warn('Could not load trust stats:', err);
    });

    apiCall('GET', '/devices/windows').then(function (data) {
      var windows = (data && data.windows) || [];
      _trustState.windows = windows;
      updateRegistrationCallout(windows);
    }).catch(function () {});
  }

  function updateRegistrationCallout(windows) {
    var now = new Date();
    var open = (windows || []).filter(function (w) {
      return w.active && new Date(w.from) <= now && new Date(w.to) >= now;
    });
    var elWin = document.getElementById('trust-stat-windows');
    if (elWin) elWin.textContent = open.length;

    var box = document.getElementById('trust-reg-callout');
    var tEl = document.getElementById('trust-reg-callout-title');
    var lEl = document.getElementById('trust-reg-callout-line');
    var mEl = document.getElementById('trust-reg-callout-meta');
    if (!box || !tEl || !lEl || !mEl) return;

    if (open.length > 0) {
      var first = open[0];
      var target = first.scope === 'class'
        ? ((first.classId && first.classId.name) || 'Class')
        : ((first.deptId && (first.deptId.code || first.deptId.name)) || 'Whole institution');
      box.classList.remove('is-closed');
      tEl.textContent = 'Registration is open';
      lEl.textContent = target + ' · closes ' + fmtShortDateTime(first.to);
      mEl.textContent = open.length === 1 ? '1 window open now' : (open.length + ' windows open now');
    } else {
      var sched = (windows || []).filter(function (w) { return w.active && new Date(w.from) > now; });
      box.classList.add('is-closed');
      tEl.textContent = sched.length ? 'Registration scheduled' : 'No registration open';
      lEl.textContent = sched.length ? ('Next opens ' + fmtShortDateTime(sched[0].from)) : 'Open a window when students register';
      mEl.textContent = 'View windows and history';
    }
  }

  // ── TAB 1: UNIFIED "TO DECIDE" QUEUE ──
  function stageParams(stage) {
    if (stage === 'mine') {
      return { req: 'FORWARDED_TO_ADMIN', disp: 'PENDING_ADMIN', cs: 'OPEN' };
    }
    if (stage === 'advisor') {
      return { req: 'PENDING_ADVISOR', disp: 'PENDING_ADVISOR', cs: 'OPEN' };
    }
    if (stage === 'decided') {
      return { req: '', disp: '', cs: '' };
    }
    return { req: '', disp: '', cs: '' };
  }

  function loadAllDecisionQueues(opts) {
    var stage = _trustState.decisionStage || 'mine';
    var sp = stageParams(stage);

    var reqSel = document.getElementById('trust-queue-filter-status');
    var dispSel = document.getElementById('trust-disp-filter-status');
    var csSel = document.getElementById('trust-cases-filter-status');
    if (reqSel) reqSel.value = sp.req;
    if (dispSel) dispSel.value = sp.disp;
    if (csSel) csSel.value = sp.cs;

    var list = document.getElementById('trust-decision-list');
    if (list) {
      list.setAttribute('aria-busy', 'true');
      list.innerHTML = '<li class="tr-empty">Loading decisions…</li>';
    }

    return Promise.all([
      loadTrustQueues(opts),
      loadAdminDisputes(opts),
      loadDeviceShareCases(opts)
    ]).then(function () {
      renderDecisionList();
    });
  }

  function setTrustDecisionFilter(kind) {
    _trustState.decisionKind = kind || 'all';
    document.querySelectorAll('#trust-subtab-queues [data-tr-kind]').forEach(function (btn) {
      var on = btn.getAttribute('data-tr-kind') === _trustState.decisionKind;
      btn.classList.toggle('act', on);
      btn.setAttribute('aria-pressed', String(on));
    });
    renderDecisionList();
  }

  function onTrustDecisionStageChange() {
    var sel = document.getElementById('trust-decision-stage');
    _trustState.decisionStage = (sel && sel.value) || 'mine';
    loadAllDecisionQueues();
  }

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

  function filterByDecisionStage(items, type) {
    var stage = _trustState.decisionStage || 'mine';
    if (stage === 'all') return items;
    if (stage === 'decided') {
      return items.filter(function (it) {
        if (type === 'share') return it.status === 'CONFIRMED' || it.status === 'DISMISSED';
        if (type === 'dispute') return it.status === 'ACCEPTED' || String(it.status).indexOf('REJECTED') === 0;
        return it.status === 'APPROVED' || it.status === 'REJECTED';
      });
    }
    if (stage === 'advisor') {
      return items.filter(function (it) {
        if (type === 'share') return it.status === 'OPEN';
        return it.status === 'PENDING_ADVISOR';
      });
    }
    return items.filter(function (it) {
      if (type === 'share') return it.status === 'OPEN';
      if (type === 'dispute') return it.status === 'PENDING_ADMIN';
      return it.status === 'FORWARDED_TO_ADMIN';
    });
  }

  function buildDecisionItems() {
    var shares = filterByDecisionStage(_trustState.cases || [], 'share').map(function (c) {
      var names = (c.students || []).map(function (st) {
        var o = st.studentId || {};
        return o.fullName || o.name || st.studentTrackId || 'Student';
      });
      var title = names.length >= 2
        ? (names[0] + ' and ' + names[1] + (c.detectionSource === 'REGISTRATION' ? ' offered one phone for registration' : ' marked attendance from one phone'))
        : 'One phone used for multiple students';
      var meta = [c.caseId, (c.deptId && (c.deptId.code || c.deptId.name)) || '', fmtShortDateTime(c.createdAt)].filter(Boolean).join(' · ');
      return {
        type: 'share',
        kind: 'Shared phone',
        title: title,
        meta: meta,
        facts: _caseSignals(c),
        stake: (c.students ? c.students.length : 2) + ' students',
        sortAt: c.createdAt ? new Date(c.createdAt).getTime() : 0,
        id: c._id,
        status: c.status
      };
    });

    var disputes = filterByDecisionStage(_trustState.disputes || [], 'dispute').map(function (d) {
      var pts = Number(d.pointsDeducted) || 0;
      var evTxt = EVENTS[d.eventType] || plainWord(d.eventType);
      var title = (d.studentName || 'Student') + ' disputes: ' + evTxt;
      var meta = [d.disputeTrackId, d.className || '', fmtShortDate(d.eventDate)].filter(Boolean).join(' · ');
      var facts = [];
      if (d.advisorReview && d.advisorReview.action) facts.push('Advisor: ' + plainWord(d.advisorReview.action));
      var ds = d.evidenceSnapshot && d.evidenceSnapshot.deviceSnapshot;
      if (ds && ds.deviceScoreAtMark !== undefined) facts.push('Device score ' + ds.deviceScoreAtMark + ' of 50');
      if (d.status === 'ACCEPTED') facts.push('Accepted');
      else if (String(d.status).indexOf('REJECTED') === 0) facts.push('Rejected');
      return {
        type: 'dispute',
        kind: 'Dispute',
        title: title,
        meta: meta,
        facts: facts,
        stake: pts ? ('−' + pts + ' points') : 'Review',
        sortAt: d.createdAt ? new Date(d.createdAt).getTime() : 0,
        id: d._id,
        status: d.status
      };
    });

    var phones = filterByDecisionStage(_trustState.queues || [], 'phone').map(function (r) {
      var s = r.studentId || {};
      var who = s.fullName || r.studentTrackId || 'Student';
      var title = who + ' asks to register another phone' + (r.reason ? ' (' + String(r.reason).toLowerCase() + ')' : '');
      var meta = [r.requestId, (r.deptId && (r.deptId.code || r.deptId.name)) || '', fmtShortDate(r.createdAt)].filter(Boolean).join(' · ');
      var facts = [];
      if (r.type) facts.push(plainWord(r.type));
      if (r.reviewedByAdvisor && r.reviewedByAdvisor.name) facts.push('Forwarded by advisor');
      if (r.status === 'APPROVED') facts.push('Approved');
      else if (r.status === 'REJECTED') facts.push('Rejected');
      return {
        type: 'phone',
        kind: 'Phone change',
        title: title,
        meta: meta,
        facts: facts,
        stake: 'New phone',
        sortAt: r.createdAt ? new Date(r.createdAt).getTime() : 0,
        id: r.requestId,
        status: r.status
      };
    });

    return { shares: shares, disputes: disputes, phones: phones };
  }

  function renderDecisionList() {
    var list = document.getElementById('trust-decision-list');
    var groups = buildDecisionItems();
    var allItems = [].concat(groups.shares, groups.disputes, groups.phones).sort(function (a, b) {
      return b.sortAt - a.sortAt;
    });

    var cntMap = {
      'tr-cnt-all': allItems.length,
      'tr-cnt-share': groups.shares.length,
      'tr-cnt-dispute': groups.disputes.length,
      'tr-cnt-phone': groups.phones.length
    };
    Object.keys(cntMap).forEach(function (id) {
      var n = document.getElementById(id);
      if (n) n.textContent = cntMap[id];
    });

    // Update top tab badge when viewing "Waiting for me"
    if ((_trustState.decisionStage || 'mine') === 'mine') {
      var cEl = document.getElementById('trust-queue-count');
      var bEl = document.getElementById('trust-queue-badge');
      if (cEl) cEl.textContent = allItems.length;
      if (bEl) bEl.textContent = allItems.length;
    }

    if (!list) return;
    list.removeAttribute('aria-busy');

    var filter = _trustState.decisionKind || 'all';
    var visible = allItems.filter(function (r) { return filter === 'all' || r.type === filter; });

    if (!visible.length) {
      list.innerHTML = '<li class="tr-empty">Nothing waiting here right now.</li>';
      return;
    }

    list.innerHTML = visible.map(function (r) {
      var factsHtml = (r.facts || []).map(function (f) {
        return '<span class="tr-fact">' + escapeHtml(f) + '</span>';
      }).join('');
      var actsHtml = '';
      if (r.type === 'share') {
        actsHtml = '<button type="button" class="tr-btn act-out" onclick="openDeviceShareCaseDrawer(\'' + escapeHtml(r.id) + '\')">' + (r.status === 'OPEN' ? 'Review case' : 'View case') + '</button>';
      } else if (r.type === 'dispute') {
        var isOpenD = r.status === 'PENDING_ADMIN' || r.status === 'PENDING_ADVISOR';
        actsHtml = '<button type="button" class="tr-btn act-out" onclick="openAdminDisputeDrawer(\'' + escapeHtml(r.id) + '\')">' + (isOpenD ? 'Decide' : 'View') + '</button>';
      } else {
        var isOpenP = r.status === 'FORWARDED_TO_ADMIN' || r.status === 'PENDING_ADVISOR';
        actsHtml = isOpenP
          ? '<button type="button" class="tr-btn dg-txt" onclick="doRejectReplacementRequest(\'' + escapeHtml(r.id) + '\')">Reject</button>' +
            '<button type="button" class="tr-btn act-out" onclick="doIssueReplacementTicket(\'' + escapeHtml(r.id) + '\')">Issue ticket</button>'
          : '<span class="tr-badge ' + (r.status === 'APPROVED' ? 'ok' : 'mut') + '">' + escapeHtml(plainWord(r.status)) + '</span>';
      }

      return '<li class="tr-row">' +
        '<span class="tr-kind is-' + r.type + '">' + escapeHtml(r.kind) + '</span>' +
        '<div class="tr-row-main">' +
          '<div class="tr-row-title">' + escapeHtml(r.title) + '</div>' +
          '<div class="tr-row-meta tr-mono">' + escapeHtml(r.meta) + '</div>' +
          (factsHtml ? '<div class="tr-facts">' + factsHtml + '</div>' : '') +
        '</div>' +
        '<div class="tr-stake is-' + r.type + '">' + escapeHtml(r.stake) + '</div>' +
        '<div class="tr-row-acts">' + actsHtml + '</div>' +
      '</li>';
    }).join('');
  }

  // ── TAB 2: STUDENTS ──
  function selectTrustBandTile(band) {
    var sel = document.getElementById('trust-filter-band');
    if (sel) sel.value = band || '';
    document.querySelectorAll('#trust-band-tiles .tr-band-tile').forEach(function (tile) {
      tile.setAttribute('aria-pressed', String((tile.getAttribute('data-band') || '') === (band || '')));
    });
    loadTrustStudents();
  }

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

    var tbody = document.getElementById('trust-students-tbody');
    if (tbody) tbody.innerHTML = _trustSkeletonRows(7, 6);

    return apiCall('GET', '/trust/students?' + params.join('&')).then(function (data) {
      if (!data || !data.students) {
        if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="tr-empty">No student trust records found.</td></tr>';
        renderTrustStudentsPager(0, 1, 1, limit);
        return;
      }
      _trustState.students = data.students;
      _trustState.studentTotal = typeof data.total === 'number' ? data.total : data.students.length;
      _trustState.studentPages = typeof data.pages === 'number' ? data.pages : 1;
      _trustState.studentPage = typeof data.page === 'number' ? data.page : page;
      renderTrustStudentsTable(data.students);
      renderTrustStudentsPager(_trustState.studentTotal, _trustState.studentPage, _trustState.studentPages, limit);
    }).catch(function (err) {
      console.error('Failed to load trust students:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="tr-empty" style="color:var(--danger);">Unable to load student trust records right now.</td></tr>';
      if (opts && opts.rethrow) throw err;
    });
  }

  function renderTrustStudentsTable(students) {
    var tbody = document.getElementById('trust-students-tbody');
    if (!tbody) return;

    if (!students || students.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="tr-empty">No students match these filters.</td></tr>';
      return;
    }

    var phone = window.MusterPhone;
    var shown = phone ? phone.part('trust-students', students, function () { renderTrustStudentsTable(_trustState.students); }) : students;

    var html = shown.map(function (s) {
      var score = Number(s.trustScore || 0);
      var bm = bandMeta(score, s.band);
      var pct = Math.max(0, Math.min(100, score)) + '%';

      var lockHtml = s.isLocked
        ? '<span style="color:var(--danger);font-weight:500;" title="' + escapeHtml(s.lockReason || 'Locked') + '">Locked' + (s.lockedUntil ? ' until ' + fmtShortDate(s.lockedUntil) : '') + '</span>'
        : '<span style="color:var(--gD);font-weight:500;">Can mark</span>';

      var deviceHtml = '<span style="color:var(--tmu);">No phone</span>';
      if (s.deviceStatus === 'TRUSTED') {
        deviceHtml = escapeHtml((s.device && (s.device.model || s.device.browser)) || 'Registered phone');
      } else if (s.deviceStatus === 'PENDING') {
        deviceHtml = '<span style="color:var(--warn);">Waiting</span>';
      } else if (s.deviceStatus === 'REVOKED') {
        deviceHtml = '<span style="color:var(--danger);">Removed</span>';
      }

      var consentHtml = (s.advisorConsent && s.advisorConsent.consented) ? 'Agreed' : '—';

      return '<tr>' +
        '<td><div class="tr-stu-name">' + escapeHtml(s.fullName) + '</div><div class="tr-stu-reg">' + escapeHtml(s.registerNo || s.username) + '</div></td>' +
        '<td>' + escapeHtml(s.class || s.deptCode || '—') + '</td>' +
        '<td class="tr-score-cell">' +
          '<div class="tr-score-row">' +
            '<b class="tr-score-num" style="color:' + bm.ink + ';">' + score + '</b>' +
            '<span class="tr-score-track"><span class="tr-score-fill" style="width:' + pct + ';background:' + bm.ink + ';"></span></span>' +
          '</div>' +
          '<div class="tr-score-band" style="color:' + bm.ink + ';">' + bm.label + '</div>' +
        '</td>' +
        '<td>' + lockHtml + '</td>' +
        '<td>' + deviceHtml + '</td>' +
        '<td style="color:var(--tmu);">' + consentHtml + '</td>' +
        '<td><button type="button" class="tr-btn sm" onclick="openTrustStudentDrawer(\'' + escapeHtml(s._id) + '\')">Open</button></td>' +
      '</tr>';
    }).join('');

    var more = phone ? phone.moreButton('trust-students') : '';
    if (more) html += '<tr class="phn-row-more"><td colspan="7">' + more + '</td></tr>';
    tbody.innerHTML = html;
  }

  function renderTrustStudentsPager(total, page, pages, limit) {
    var pager = document.getElementById('trust-students-pager');
    if (!pager) return;
    if (!total) {
      pager.style.display = 'none';
      pager.innerHTML = '';
      return;
    }
    var start = (page - 1) * limit + 1;
    var end = Math.min(total, page * limit);
    pager.style.display = 'flex';
    pager.innerHTML = '<span>Showing ' + start + '–' + end + ' of ' + total + ' students</span>' +
      (pages > 1
        ? '<span class="tr-pager-btns">' +
            '<button type="button" class="tr-btn sm" id="trust-page-prev"' + (page <= 1 ? ' disabled' : '') + '>Previous</button>' +
            '<button type="button" class="tr-btn sm" id="trust-page-next"' + (page >= pages ? ' disabled' : '') + '>Next</button>' +
          '</span>'
        : '');
    var prevBtn = document.getElementById('trust-page-prev');
    var nextBtn = document.getElementById('trust-page-next');
    if (prevBtn && page > 1) prevBtn.addEventListener('click', function () { loadTrustStudents({ page: page - 1 }); });
    if (nextBtn && page < pages) nextBtn.addEventListener('click', function () { loadTrustStudents({ page: page + 1 }); });
  }

  // ── Student Trust View (also mounted inside #m-stu-detail) ──
  var BANDS = {
    normal: ['Normal', 'var(--gD)', 'var(--gLt)'],
    monitor: ['Watch', 'var(--warn)', 'var(--warn-lt)'],
    verify: ['Teacher check', '#c2410c', '#fff7ed'],
    disabled: ['High risk', 'var(--danger)', 'var(--danger-lt)'],
    high_risk: ['High risk', 'var(--danger)', 'var(--danger-lt)'],
    restricted: ['High risk', 'var(--danger)', 'var(--danger-lt)']
  };
  var EVENTS = {
    INITIAL: 'First score', UNINFORMED_ABSENCE: 'Absent without informing', FREQUENT_ABSENCE: 'Often absent',
    TEACHER_DENIED: 'A teacher refused the mark', DEVICE_SHARED: 'Phone shared with another student',
    ADMIN_ADJUST: 'Changed by an admin', ADMIN_RESET: 'Set back to 100',
    LEAVE_APPROVED_REVERSAL: 'Leave approved, points given back',
    DISPUTE_ACCEPTED_CORRECTION: 'Dispute accepted, corrected',
    LOCK: 'Self-attendance locked', UNLOCK: 'Self-attendance unlocked'
  };
  var DEVICE_STATUS = { PENDING: 'Waiting', TRUSTED: 'Registered', REVOKED: 'Removed', REPLACED: 'Replaced', FAILED: 'Failed' };
  var trustHost = null;

  function trustViewHtml(data) {
    var s = data.student;
    var band = BANDS[String(s.band || 'normal').toLowerCase()] || BANDS.restricted;
    var ok = s.advisorConsent && s.advisorConsent.consented;
    var button = function (id, icon, text, run) {
      return '<button type="button" class="stx-btn"' + (id ? ' id="' + id + '"' : '') + ' onclick="' + run + '()"><re-icon icon="' + icon + '" size="15"></re-icon> ' + text + '</button>';
    };
    return '<div class="tv-top" style="--tv:' + band[1] + ';--tv-bg:' + band[2] + '">' +
      '<div class="tv-score"><b id="trust-drawer-score">' + Number(s.trustScore) + '</b><span>of 100</span></div>' +
      '<span class="tv-band" id="trust-drawer-band">' + band[0] + '</span>' +
      '<div class="tv-lock" id="trust-drawer-lock-status">' + (s.isLocked
        ? '<b>Self-attendance is locked' + (s.lockedUntil ? ' until ' + day(s.lockedUntil) : '') + '</b>' + (s.lockReason ? '<small>' + escapeHtml(s.lockReason) + '</small>' : '')
        : 'Can mark their own attendance') + '</div></div>' +
      '<div class="tv-acts">' +
        (s.isLocked ? button('btn-drawer-unlock', 'lock-open', 'Unlock self-attendance', 'doUnlockStudent') : '') +
        button('', 'sliders', 'Adjust score', 'openAdjustScoreModal') +
        button('', 'rotate-ccw', 'Reset to 100', 'doResetStudentScore') +
      '</div>' +
      '<div class="mp-note' + (ok ? '' : ' info') + '" id="trust-drawer-consent-box" style="margin-bottom:16px">' + (ok
        ? 'The class advisor, ' + escapeHtml((s.advisorConsent.by && s.advisorConsent.by.name) || 'name not known') + ', agreed on ' + day(s.advisorConsent.at) + (s.advisorConsent.note ? ': “' + escapeHtml(s.advisorConsent.note) + '”' : '') + '. A Super Admin can now reset the score or unlock attendance.'
        : 'A Super Admin needs the agreement of the class advisor before a reset or an unlock. A Sudo Admin does not.') + '</div>' +
      '<section class="stx-box" id="drawer-tab-devices"><h4>Devices</h4>' + devicesHtml(data.devices || []) + '</section>' +
      '<section class="stx-box" id="drawer-tab-ledger"><h4>Score history</h4>' + ledgerHtml(data.ledger || []) + '</section>';
  }

  function mountTrustView(el, studentId) {
    trustHost = el;
    return apiCall('GET', '/trust/students/' + encodeURIComponent(studentId)).then(function (data) {
      if (!data || !data.student || trustHost !== el) return data;
      _trustState.selectedStudent = data;
      el.innerHTML = trustViewHtml(data);
      return data;
    }).catch(function (err) {
      console.error('Failed to load student trust detail:', err);
      if (typeof dbToast === 'function') dbToast('We couldn’t load the student’s trust details just now.', 'error');
    });
  }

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
      document.getElementById('trust-drawer-sub').textContent = [s.registerNo, s.classId && s.classId.name, s.deptId && s.deptId.code].filter(Boolean).join(' · ');
    });
  }

  function switchDrawerTab(tabName) {
    var part = document.getElementById(tabName === 'devices' ? 'drawer-tab-devices' : 'drawer-tab-ledger');
    if (part) part.scrollIntoView({ block: 'start' });
  }

  function ledgerHtml(events) {
    if (!events.length) return '<p class="stx-none">No changes yet. Every student starts with 100.</p>';
    return events.map(function (e) {
      var delta = Number(e.delta) || 0;
      return '<div class="stx-item tv-item"><span><b>' + escapeHtml(EVENTS[e.type] || e.type) + '</b><small>' + escapeHtml(e.reason) + '</small><small>' +
        escapeHtml((e.actor && e.actor.name) || 'System') + ' · ' + escapeHtml(new Date(e.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })) + ' <span class="tv-id">' + escapeHtml(e.eventId) + '</span></small></span>' +
        '<span><b class="' + (delta < 0 ? 'neg' : 'pos') + '">' + (delta > 0 ? '+' : '') + delta + '</b><small>' + Number(e.before) + ' to ' + Number(e.after) + '</small></span></div>';
    }).join('');
  }

  function devicesHtml(devices) {
    if (!devices.length) return '<p class="stx-none">No registered device.</p>';
    return devices.map(function (d) {
      var info = d.info || {}, on = d.status === 'TRUSTED';
      return '<div class="stx-item tv-item"><span><b>' + escapeHtml([info.model, info.browser, info.os].filter(Boolean).join(', ') || 'Phone') + '</b><small>' +
        [d.verifiedAt ? 'Registered ' + fmtShortDate(d.verifiedAt) : '', d.lastSeenAt ? 'last used ' + fmtShortDate(d.lastSeenAt) : ''].filter(Boolean).join(', ') + '</small><small class="tv-id">' + escapeHtml(d.deviceTrackId) + '</small></span>' +
        '<span><span class="stx-pill">' + escapeHtml(DEVICE_STATUS[d.status] || d.status) + '</span>' + (on ? '<button type="button" class="stx-btn danger" onclick="openRevokeDeviceModal(\'' + escapeHtml(d.deviceTrackId) + '\')">Remove device</button>' : '') + '</span></div>';
    }).join('');
  }

  // ── Admin Actions: Adjust, Reset, Unlock, Revoke ──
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
    var sId = document.getElementById('adjust-student-id') && document.getElementById('adjust-student-id').value;
    var deltaEl = document.getElementById('adjust-delta');
    var reason = document.getElementById('adjust-reason') && document.getElementById('adjust-reason').value.trim();
    if (!sId || !deltaEl) return;

    var inputVal = parseInt(deltaEl.value, 10);
    if (isNaN(inputVal)) { showPopup('Please enter a valid score (0–100).', 'Invalid Score', 'warn'); return; }
    inputVal = Math.max(0, Math.min(100, inputVal));
    deltaEl.value = inputVal;

    var originalScore = deltaEl.dataset.originalScore !== undefined ? parseInt(deltaEl.dataset.originalScore, 10) : 100;
    if (isNaN(originalScore)) originalScore = 100;
    var delta = inputVal - originalScore;

    if (delta === 0) {
      showPopup('The student trust score is already ' + originalScore + '. Enter a different score to adjust.', 'No Change', 'warn');
      return;
    }
    if (!reason) {
      showPopup('A reason is required to document this adjustment in the score history.', 'Reason Required', 'warn');
      return;
    }

    var btn = document.querySelector('#m-adjust-trust button[type="submit"]');
    withBtn(btn, { busy: 'Saving…', done: 'Saved', onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-adjust-trust'); } }, function () {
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
    var reason = await showPrompt('Reset trust score to 100 for ' + s.fullName + '?\n\nTwo-person rule: A Super Admin needs the class advisor’s agreement first. A Sudo Admin does not.\n\nReason:', 'Admin reset trust score to 100', 'Reset the score to 100?');
    if (reason === null) return;
    reason = reason.trim() || 'Admin reset trust score to 100';

    var btn = document.querySelector('[onclick*="doResetStudentScore"]');
    withBtn(btn, { busy: 'Resetting…', done: 'Reset to 100' }, function () {
      return apiCall('POST', '/trust/students/' + s._id + '/reset', { reason: reason })
        .then(function (res) {
          showPopup(res.message || 'Trust score reset to 100.', 'Score Reset', 'success');
          openTrustStudentDrawer(s._id);
          loadTrustStudents();
          loadTrustStats();
          return res;
        });
    }).catch(function (err) {
      if (err.message && err.message.indexOf('Advisor consent is required') !== -1) {
        showPopup(err.message + '\n\nPlease ask the Class Advisor to agree first under Device Verification.', 'Two-Person Rule', 'warn');
      } else if (typeof dbToast === 'function') {
        dbToast('The trust score wasn’t reset. Give it another try.', 'error');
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
    withBtn(btn, { busy: 'Unlocking…', done: 'Unlocked' }, function () {
      return apiCall('POST', '/trust/students/' + s._id + '/unlock', { reason: reason })
        .then(function (res) {
          showPopup(res.message || 'Self-attendance unlocked.', 'Attendance Unlocked', 'success');
          openTrustStudentDrawer(s._id);
          loadTrustStudents();
          loadTrustStats();
          return res;
        });
    }).catch(function (err) {
      if (err.message && err.message.indexOf('Advisor consent is required') !== -1) {
        showPopup(err.message + '\n\nPlease ask the Class Advisor to give consent first.', 'Two-Person Rule', 'warn');
      } else if (typeof dbToast === 'function') {
        dbToast('Could not unlock self-attendance right now.', 'error');
      }
    });
  }

  function openRevokeDeviceModal(deviceTrackId) {
    if (document.getElementById('revoke-device-id')) document.getElementById('revoke-device-id').value = deviceTrackId;
    if (document.getElementById('revoke-device-track')) document.getElementById('revoke-device-track').value = deviceTrackId;
    if (document.getElementById('revoke-device-reason')) document.getElementById('revoke-device-reason').value = '';
    if (typeof openModal_ === 'function') openModal_('m-revoke-device');
  }

  function submitRevokeDevice(event) {
    event.preventDefault();
    var devId = document.getElementById('revoke-device-id') && document.getElementById('revoke-device-id').value;
    var reason = document.getElementById('revoke-device-reason') && document.getElementById('revoke-device-reason').value.trim();
    if (!devId) return;
    if (!reason) { showPopup('Please provide a reason for removing this device.', 'Reason Required', 'warn'); return; }

    var btn = document.querySelector('#m-revoke-device button[type="submit"]');
    withBtn(btn, { busy: 'Removing…', done: 'Removed', onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-revoke-device'); } }, function () {
      return apiCall('POST', '/devices/' + devId + '/revoke', { reason: reason })
        .then(function (res) {
          if (_trustState.selectedStudent) openTrustStudentDrawer(_trustState.selectedStudent.student._id);
          loadTrustStudents();
          loadTrustStats();
          return res;
        });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Couldn’t remove the device', 'error', _dbErr);
    });
  }

  // ── TAB 3: REGISTRATION (Windows this week + Ticket history) ──
  function loadRegistrationWindows(opts) {
    var wrap = document.getElementById('trust-week-grid-wrap');
    if (wrap) wrap.innerHTML = '<div class="tr-empty">Loading windows…</div>';

    return apiCall('GET', '/devices/windows').then(function (data) {
      var windows = (data && data.windows) || [];
      _trustState.windows = windows;
      updateRegistrationCallout(windows);
      renderRegistrationWindowsTable(windows);
    }).catch(function (err) {
      console.error('Failed to load windows:', err);
      if (wrap) wrap.innerHTML = '<div class="tr-empty" style="color:var(--danger);">Unable to load registration windows right now.</div>';
      if (opts && opts.rethrow) throw err;
    });
  }

  function renderRegistrationWindowsTable(windows) {
    var wrap = document.getElementById('trust-week-grid-wrap');
    var extraWrap = document.getElementById('trust-windows-extra');
    if (!wrap) return;

    if (!windows || windows.length === 0) {
      wrap.innerHTML = '<div class="tr-empty">No registration windows yet. Click “Open registration” to create one.</div>';
      if (extraWrap) { extraWrap.hidden = true; extraWrap.innerHTML = ''; }
      return;
    }

    var now = new Date();
    var startOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var dow = (startOfWeek.getDay() + 6) % 7; // Mon=0..Sun=6
    startOfWeek.setDate(startOfWeek.getDate() - dow);
    startOfWeek.setHours(0, 0, 0, 0);
    var endOfWeek = new Date(startOfWeek.getTime() + 7 * 86400000);

    var dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    var headerCells = '<span></span>';
    for (var i = 0; i < 7; i++) {
      var d = new Date(startOfWeek.getTime() + i * 86400000);
      var isToday = d.toDateString() === now.toDateString();
      headerCells += '<span class="tr-day-hd' + (isToday ? ' is-today' : '') + '">' + dayNames[i] + ' ' + d.getDate() + '</span>';
    }
    headerCells += '<span></span>';

    var inWeek = [];
    var outside = [];
    windows.forEach(function (w) {
      var wf = new Date(w.from);
      var wt = new Date(w.to);
      if (wt >= startOfWeek && wf < endOfWeek) inWeek.push(w);
      else outside.push(w);
    });

    function targetLabel(w) {
      return w.scope === 'class'
        ? ((w.classId && w.classId.name) || 'Class')
        : ((w.deptId && w.deptId.name) ? w.deptId.name : 'Whole department');
    }

    var rowsHtml = inWeek.map(function (w, idx) {
      var gridRow = 2 + idx;
      var wf = new Date(w.from);
      var wt = new Date(w.to);
      var isOpen = w.active && wf <= now && wt >= now;
      var isSched = w.active && wf > now;
      var cStart = Math.max(0, Math.floor((wf - startOfWeek) / 86400000));
      var cEnd = Math.min(7, Math.max(cStart + 1, Math.ceil((wt - startOfWeek) / 86400000)));
      var colStart = 2 + cStart;
      var colEnd = Math.min(9, 2 + cEnd);
      var spanCols = Math.max(1, colEnd - colStart);
      var continuesAfter = wt >= endOfWeek;
      var stateWord = isOpen ? 'open now' : (isSched ? 'scheduled' : 'closed');
      var barCls = isOpen ? 'is-open' : (isSched ? 'is-sched' : 'is-closed');
      var who = (w.createdBy && w.createdBy.name) || 'Admin';
      var rangeTxt = fmtShortDateTime(w.from) + ' → ' + fmtShortDateTime(w.to);
      var fullTip = [rangeTxt, w.note || '', 'by ' + who].filter(Boolean).join(' · ');
      var barLabel;
      if (spanCols <= 1) {
        barLabel = (isOpen ? 'Open' : (isSched ? 'Sched' : 'Closed')) + (continuesAfter ? ' →' : '');
      } else if (spanCols === 2) {
        barLabel = fmtShortDate(w.from) + (continuesAfter ? ' →' : (' – ' + fmtShortDate(w.to)));
      } else {
        barLabel = fullTip;
      }

      var actionHtml = w.active
        ? '<button type="button" class="tr-btn sm dg-out tr-win-act" style="grid-row:' + gridRow + ';" onclick="doCloseWindow(\'' + escapeHtml(w.windowTrackId) + '\')">Close window</button>'
        : '<span class="tr-win-act" style="grid-row:' + gridRow + ';color:var(--tmu);font-size:12.5px;">By ' + escapeHtml(who) + '</span>';

      return '<div class="tr-win-lbl" style="grid-column:1;grid-row:' + gridRow + ';" title="' + escapeHtml(targetLabel(w) + ' · ' + fullTip) + '">' +
          '<b>' + escapeHtml(targetLabel(w)) + '</b>' +
          '<div class="tr-win-id">' + escapeHtml(w.windowTrackId) + ' · ' + stateWord + '</div>' +
          '<div class="tr-win-time">' + escapeHtml(rangeTxt) + '</div>' +
        '</div>' +
        '<div class="tr-win-bar ' + barCls + (spanCols <= 1 ? ' is-narrow' : '') + '" style="grid-column:' + colStart + ' / ' + colEnd + ';grid-row:' + gridRow + ';" title="' + escapeHtml(fullTip) + '"><span class="tr-win-bar-txt">' + escapeHtml(barLabel) + '</span></div>' +
        actionHtml;
    }).join('');

    if (inWeek.length > 0) {
      wrap.innerHTML = '<div class="tr-week-grid">' + headerCells + rowsHtml + '</div>';
    } else {
      wrap.innerHTML = '<div class="tr-empty">No windows scheduled during this week.</div>';
    }

    if (extraWrap) {
      if (!outside.length) {
        extraWrap.hidden = true;
        extraWrap.innerHTML = '';
      } else {
        extraWrap.hidden = false;
        extraWrap.innerHTML = outside.slice(0, 12).map(function (w) {
          var wf = new Date(w.from);
          var isSched = w.active && wf > now;
          var badgeCls = isSched ? 'warn' : (w.active ? 'ok' : 'mut');
          var badgeLbl = isSched ? 'Scheduled' : (w.active ? 'Active' : 'Closed');
          var who = (w.createdBy && w.createdBy.name) || 'Admin';
          return '<div class="tr-win-extra-row">' +
            '<span class="tr-badge ' + badgeCls + '">' + badgeLbl + '</span>' +
            '<span class="tr-win-txt"><b>' + escapeHtml(w.windowTrackId) + ' · ' + escapeHtml(targetLabel(w)) + '</b>, ' +
              escapeHtml(fmtShortDateTime(w.from)) + ' to ' + escapeHtml(fmtShortDateTime(w.to)) + ' · by ' + escapeHtml(who) +
              (w.note ? ' · “' + escapeHtml(w.note) + '”' : '') + '</span>' +
            (w.active ? '<button type="button" class="tr-btn sm dg-out" onclick="doCloseWindow(\'' + escapeHtml(w.windowTrackId) + '\')">Close window</button>' : '') +
          '</div>';
        }).join('');
      }
    }
  }

  function openCreateWindowModal() {
    populateDeptAndClassFilters();
    var now = new Date();
    var later = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    if (document.getElementById('win-from')) document.getElementById('win-from').value = collegeTime(now);
    if (document.getElementById('win-to')) document.getElementById('win-to').value = collegeTime(later);
    if (document.getElementById('win-note')) document.getElementById('win-note').value = '';
    if (document.getElementById('win-scope')) {
      document.getElementById('win-scope').value = 'department';
      onWindowScopeChange();
    }
    if (typeof openModal_ === 'function') openModal_('m-create-window');
  }

  function onWindowScopeChange() {
    var scope = document.getElementById('win-scope') && document.getElementById('win-scope').value;
    var classFg = document.getElementById('win-class-fg');
    if (classFg) classFg.style.display = (scope === 'class') ? 'block' : 'none';
  }

  function onWindowDeptChange() {
    var deptId = document.getElementById('win-dept') && document.getElementById('win-dept').value;
    var classes = _trustState.allClasses || ((typeof DB !== 'undefined' && DB.get) ? (DB.get('classes') || []) : []);
    updateClassDropdowns(classes, deptId);
  }

  function submitCreateWindow(event) {
    event.preventDefault();
    var scope = document.getElementById('win-scope') && document.getElementById('win-scope').value;
    var deptId = document.getElementById('win-dept') && document.getElementById('win-dept').value;
    var classId = document.getElementById('win-class') && document.getElementById('win-class').value;
    var from = document.getElementById('win-from') && document.getElementById('win-from').value;
    var to = document.getElementById('win-to') && document.getElementById('win-to').value;
    var note = document.getElementById('win-note') && document.getElementById('win-note').value.trim();

    if (!from || !to) { showPopup('Please specify both start and end date/time.', 'Missing Dates', 'warn'); return; }
    if (scope === 'class' && !classId) { showPopup('Please select a target class.', 'Target Class Required', 'warn'); return; }

    var body = { scope: scope, deptId: deptId || null, classId: scope === 'class' ? classId : null, from: from, to: to, note: note };
    var btn = document.querySelector('#m-create-window [type="submit"]');
    withBtn(btn, {
      busy: 'Opening…',
      done: 'Opened',
      doneMs: 700,
      onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-create-window'); }
    }, function () {
      return apiCall('POST', '/devices/windows', body).then(function (res) {
        if (typeof dbToast === 'function') dbToast('Registration window opened.', 'success');
        loadRegistrationWindows();
        loadTrustStats();
        return res;
      });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Couldn’t create the registration window', 'error', _dbErr);
    });
  }

  async function doCloseWindow(windowId) {
    var ok = await showConfirm(
      'Close registration window ' + windowId + '?\n\nAdvisors will no longer be able to issue tickets under this window.',
      'Close registration window',
      null, null,
      { danger: true, confirmText: 'Close window' }
    );
    if (!ok) return;

    var btn = document.querySelector('[onclick*="doCloseWindow(\'' + windowId + '\')"]');
    withBtn(btn, { busy: 'Closing…', done: 'Closed' }, function () {
      return apiCall('DELETE', '/devices/windows/' + windowId).then(function (res) {
        loadRegistrationWindows();
        loadTrustStats();
        return res;
      });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('The registration window wasn’t closed', 'error', _dbErr);
    });
  }

  // ── Ticket History ──
  function selectTrustHistoryStage(stage) {
    var sel = document.getElementById('trust-history-filter-stage');
    if (sel) sel.value = stage || '';
    document.querySelectorAll('#trust-history-chips .tr-chip').forEach(function (chip) {
      var on = (chip.getAttribute('data-stage') || '') === (stage || '');
      chip.classList.toggle('act', on);
      chip.setAttribute('aria-pressed', String(on));
    });
    loadTrustHistory();
  }

  function loadTrustHistory(opts) {
    var stageSel = document.getElementById('trust-history-filter-stage');
    var stage = stageSel ? stageSel.value : '';
    var url = '/devices/history' + (stage ? '?stage=' + encodeURIComponent(stage) : '');
    var tbody = document.getElementById('trust-history-tbody');
    if (tbody) tbody.innerHTML = _trustSkeletonRows(9, 5);

    return apiCall('GET', url).then(function (data) {
      var tickets = (data && data.tickets) || [];
      _trustState.history = tickets;
      renderTrustHistoryTable(tickets);
    }).catch(function (err) {
      console.error('Failed to load history:', err);
      if (tbody) tbody.innerHTML = '<tr><td colspan="9" class="tr-empty" style="color:var(--danger);">Unable to load ticket history right now.</td></tr>';
      if (opts && opts.rethrow) throw err;
    });
  }

  function renderTrustHistoryTable(tickets) {
    var tbody = document.getElementById('trust-history-tbody');
    if (!tbody) return;
    if (!tickets || tickets.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" class="tr-empty">No registration tickets recorded.</td></tr>';
      return;
    }

    var badgeMap = { VERIFIED: 'ok', ISSUED: 'info', LOCKED: 'bad', EXPIRED: 'mut', CANCELLED: 'mut' };
    tbody.innerHTML = tickets.map(function (t) {
      var s = t.student || {};
      var bCls = badgeMap[t.stage] || 'mut';
      return '<tr>' +
        '<td class="tr-mono" style="font-size:12px;">' + escapeHtml(t.ticketId) + '</td>' +
        '<td><div class="tr-stu-name">' + escapeHtml(s.fullName || 'Student') + '</div><div class="tr-stu-reg">' + escapeHtml(s.registerNo || t.studentTrackId) + '</div></td>' +
        '<td>' + escapeHtml(t.deptName || '—') + '</td>' +
        '<td>' + escapeHtml(plainWord(t.kind)) + '</td>' +
        '<td><span class="tr-badge ' + bCls + '">' + escapeHtml(plainWord(t.stage)) + '</span></td>' +
        '<td class="tr-mono" style="font-size:11px;">' + escapeHtml(t.deviceTrackId || '—') + '</td>' +
        '<td>' + escapeHtml((t.issuedBy && t.issuedBy.name) || 'Advisor') + '</td>' +
        '<td style="color:var(--tmu);">' + escapeHtml(fmtShortDateTime(t.createdAt)) + '</td>' +
        '<td style="color:var(--tmu);">' + escapeHtml(t.usedAt ? fmtShortDateTime(t.usedAt) : '—') + '</td>' +
      '</tr>';
    }).join('');
  }

  // ── Queues, Disputes & Shared-Phone Fetchers ──
  function loadTrustQueues(opts) {
    var statusSel = document.getElementById('trust-queue-filter-status');
    var status = statusSel ? statusSel.value : '';
    var url = '/devices/replacement-requests' + (status ? '?status=' + encodeURIComponent(status) : '');
    return apiCall('GET', url).then(function (data) {
      _trustState.queues = (data && data.requests) || [];
      if (_trustState.currentSubTab === 'queues') renderDecisionList();
    }).catch(function (err) {
      console.error('Failed to load queues:', err);
      if (opts && opts.rethrow) throw err;
    });
  }

  function loadAdminDisputes(opts) {
    var statusSel = document.getElementById('trust-disp-filter-status');
    var status = statusSel ? statusSel.value : '';
    var url = '/trust/disputes' + (status ? '?status=' + encodeURIComponent(status) : '');
    return apiCall('GET', url).then(function (data) {
      _trustState.disputes = (data && data.disputes) || [];
      if (_trustState.currentSubTab === 'queues') renderDecisionList();
    }).catch(function (err) {
      console.error('Failed to load admin disputes:', err);
      if (opts && opts.rethrow) throw err;
    });
  }

  function loadDeviceShareCases(opts) {
    var statusSel = document.getElementById('trust-cases-filter-status');
    var status = statusSel ? statusSel.value : '';
    var url = '/trust/cases' + (status ? '?status=' + encodeURIComponent(status) : '');
    return apiCall('GET', url).then(function (data) {
      _trustState.cases = (data && data.cases) || [];
      if (_trustState.currentSubTab === 'queues') renderDecisionList();
    }).catch(function (err) {
      console.error('Failed to load device share cases:', err);
      if (opts && opts.rethrow) throw err;
    });
  }

  function renderAdminDisputesTable() { renderDecisionList(); }
  function renderDeviceShareCasesTable() { renderDecisionList(); }

  // ── Replacement Ticket Actions & Ticket Ready Modal ──
  function showTicketReadyModal(res) {
    var modal = document.getElementById('m-ticket-ready');
    if (!modal) {
      showPopup('Ticket ID: ' + res.ticketId + '\nCode: ' + res.credential + '\nStudent: ' + res.studentName + '\nValid for: 10 minutes', 'Ticket ready', 'success');
      return;
    }
    document.getElementById('ticket-ready-title').textContent = 'Ticket ready for ' + (res.studentName || 'student');
    document.getElementById('ticket-ready-sub').textContent = [res.ticketId, res.registerNo || '', 'valid for 10 minutes'].filter(Boolean).join(' · ');
    document.getElementById('ticket-ready-code').textContent = res.credential || '—';
    var copyBtn = document.getElementById('ticket-ready-copy-btn');
    if (copyBtn) {
      copyBtn.textContent = 'Copy code';
      copyBtn.onclick = function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(res.credential || '').then(function () {
            copyBtn.textContent = 'Copied!';
            setTimeout(function () { copyBtn.textContent = 'Copy code'; }, 1400);
          }).catch(function () {});
        }
      };
    }
    modal.classList.add('open');
  }

  async function doIssueReplacementTicket(requestId) {
    var ok = await showConfirm(
      'Issue a replacement ticket for ' + requestId + '?\n\nThis generates a one-time 12-character code valid for 10 minutes.',
      'Issue replacement ticket'
    );
    if (!ok) return;

    var btn = document.querySelector('[onclick*="doIssueReplacementTicket(\'' + requestId + '\')"]');
    withBtn(btn, { busy: 'Issuing…', done: 'Issued' }, function () {
      return apiCall('POST', '/devices/replacement-requests/' + requestId + '/issue').then(function (res) {
        showTicketReadyModal(res);
        loadAllDecisionQueues();
        loadTrustStats();
        return res;
      });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Unable to issue the registration ticket right now', 'error', _dbErr);
    });
  }

  async function doRejectReplacementRequest(requestId) {
    var note = await showPrompt('Why is ' + requestId + ' being rejected?', 'Rejected by administrator', 'Reject ' + requestId + '?');
    if (note === null) return;
    note = note.trim() || 'Rejected by administrator';

    var btn = document.querySelector('[onclick*="doRejectReplacementRequest(\'' + requestId + '\')"]');
    withBtn(btn, { busy: 'Rejecting…', done: 'Rejected' }, function () {
      return apiCall('POST', '/devices/replacement-requests/' + requestId + '/reject', { note: note }).then(function (res) {
        if (typeof dbToast === 'function') dbToast('Request rejected.', 'info');
        loadAllDecisionQueues();
        return res;
      });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Couldn’t reject the replacement request', 'error', _dbErr);
    });
  }

  // ── Review Pop-ups: Dispute & Shared Phone ──
  function said(title, words, who) {
    return words ? '<section class="rec-part"><header><h4>' + escapeHtml(title) + (who ? ' · ' + escapeHtml(who) : '') + '</h4></header><blockquote class="ts-said">' + escapeHtml(words) + '</blockquote></section>' : '';
  }

  function openAdminDisputeDrawer(disputeId) {
    var dispute = (_trustState.disputes || []).find(function (d) { return String(d._id) === String(disputeId); });
    if (!dispute) return;
    var titleEl = document.getElementById('admin-disp-title');
    var bodyEl = document.getElementById('admin-disp-body');
    var actEl = document.getElementById('admin-disp-actions');
    if (!bodyEl || !actEl) return;

    if (titleEl) titleEl.textContent = 'Dispute by ' + (dispute.studentName || 'student');

    var snap = dispute.evidenceSnapshot || {}, devSnap = snap.deviceSnapshot || {}, points = Number(dispute.pointsDeducted) || 0;
    var teacher = dispute.teacherInvolved || {}, advisor = dispute.advisorReview || {};
    var html = window.MusterRec.pairs([
      { label: 'Number', value: dispute.disputeTrackId },
      { label: 'Day', value: day(dispute.eventDate) },
      { label: 'What happened', value: EVENTS[dispute.eventType] || dispute.eventType },
      { label: 'Points', value: points ? ('−' + points + ' points') : '—' }
    ]) + said('The student says', dispute.reason) + said('The teacher says', teacher.statement, teacher.teacherName) + said('The class advisor says', advisor.note, advisor.advisorName) +
      '<section class="rec-part"><header><h4>Recorded at that time</h4></header>' + window.MusterRec.pairs([
        { label: 'Teacher check', value: plainWord(snap.teacherVerification && snap.teacherVerification.result) },
        { label: 'Device score', value: devSnap.deviceScoreAtMark !== undefined ? devSnap.deviceScoreAtMark + ' of 50' : '' },
        { label: 'Risk', value: plainWord(devSnap.riskLevelAtMark) },
        { label: 'Class', value: (snap.attendanceSession && snap.attendanceSession.sessionTrackId) || 'Live class' },
        { label: 'Trust score', value: (snap.trustBefore || 100) + ' to ' + (snap.trustAfter || 100) },
        { label: 'Reasons', value: (snap.riskReasons || []).join(', ') || 'None' }
      ]) + '</section>';

    if (dispute.status === 'PENDING_ADMIN' || dispute.status === 'PENDING_ADVISOR') {
      html += '<section class="rec-part"><header><h4>Your decision</h4></header>' +
        '<div class="fg"><label class="fl" for="admin-disp-note">Note for the student (required) <span class="req">*</span></label><textarea class="fc" id="admin-disp-note" rows="2" placeholder="Why you accept or reject it" required></textarea></div>' +
        '<div class="fg"><label class="fl" for="admin-disp-new-score">New trust score (optional)</label><input type="number" class="fc" id="admin-disp-new-score" min="0" max="100" inputmode="numeric" placeholder="Empty gives back ' + points + ' points"></div>' +
        '<div class="mp-note" style="margin-top:8px;">Accepting marks present, gives the points back, removes the lock, adds a one-time 2% bonus and records a grievance.</div></section>';
      actEl.innerHTML = '<button type="button" class="btn-out" onclick="closeModalBg(\'m-admin-dispute-drawer\')">Cancel</button>' +
        '<button type="button" class="btn btn-danger" onclick="submitAdminDisputeDecision(\'' + escapeHtml(dispute._id) + '\', \'REJECT\')">Reject dispute</button>' +
        '<button type="button" class="btn-pri" onclick="submitAdminDisputeDecision(\'' + escapeHtml(dispute._id) + '\', \'ACCEPT\')">Accept and correct</button>';
    } else {
      html += '<div class="mp-note" style="margin-top:20px">This dispute is closed: ' + escapeHtml(plainWord(dispute.status).toLowerCase()) + '.</div>';
      actEl.innerHTML = '<button type="button" class="btn-out" onclick="closeModalBg(\'m-admin-dispute-drawer\')">Close</button>';
    }

    bodyEl.innerHTML = html;
    if (typeof openModal_ === 'function') openModal_('m-admin-dispute-drawer');
  }

  async function submitAdminDisputeDecision(disputeId, decision) {
    var note = document.getElementById('admin-disp-note') && document.getElementById('admin-disp-note').value.trim();
    if (!note) { showPopup('Please provide a note for the student.', 'Note Required', 'warn'); return; }
    var scoreVal = document.getElementById('admin-disp-new-score') && document.getElementById('admin-disp-new-score').value;
    var newTrustScore = scoreVal ? Number(scoreVal) : null;

    var ok = await showConfirm(
      decision === 'ACCEPT'
        ? 'Accept this dispute?\n\nThis marks present, restores trust points, removes active locks, adds a one-time 2% bonus, and records a grievance.'
        : 'Reject this dispute?',
      decision === 'ACCEPT' ? 'Accept and correct' : 'Reject dispute',
      null, null,
      { danger: decision !== 'ACCEPT', confirmText: decision === 'ACCEPT' ? 'Accept dispute' : 'Reject dispute' }
    );
    if (!ok) return;

    var btn = document.querySelector('[onclick*="submitAdminDisputeDecision(\'' + disputeId + '\', \'' + decision + '\')"]');
    withBtn(btn, {
      busy: decision === 'ACCEPT' ? 'Accepting…' : 'Rejecting…',
      done: decision === 'ACCEPT' ? 'Accepted' : 'Rejected',
      doneMs: 700,
      onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-admin-dispute-drawer'); }
    }, function () {
      return apiCall('POST', '/trust/disputes/' + disputeId + '/decide', { decision: decision, note: note, newTrustScore: newTrustScore })
        .then(function (res) {
          showPopup(res.message || 'Dispute decision saved.', 'Dispute updated', 'success');
          loadAllDecisionQueues();
          loadTrustStudents();
          loadTrustStats();
          return res;
        });
    }).catch(function () {
      if (typeof dbToast === 'function') dbToast('Your decision on this dispute wasn’t saved. Please try again.', 'error');
    });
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

    if (titleEl) titleEl.textContent = 'One phone, two students';

    var devInfo = c.deviceInfo || {}, note = c.decision && c.decision.note;
    var stuBoxes = '<div class="tr-two-students">' + (c.students || []).map(function (st, n) {
      var who = st.studentId || {};
      return '<div class="tr-stu-box"><span>' + (n === 0 ? 'Used it first' : 'Used it later') + '</span>' +
        '<b>' + escapeHtml(who.fullName || who.name || 'Student') + '</b>' +
        escapeHtml([who.registerNo || st.studentTrackId, who.currentSemester ? 'semester ' + who.currentSemester : ''].filter(Boolean).join(' · ')) + '</div>';
    }).join('') + '</div>';

    var sigs = _caseSignals(c);
    var sigHtml = sigs.length ? ('<div class="tr-sig-pills">' + sigs.map(function (x) { return '<span>' + escapeHtml(x) + '</span>'; }).join('') + '</div>') : '';

    var html = '<div class="tr-mono" style="color:var(--tmu);font-size:12px;margin-bottom:12px;">' + escapeHtml(c.caseId) + ' · found ' + escapeHtml(fmtShortDateTime(c.createdAt)) + '</div>' +
      stuBoxes +
      '<section class="rec-part"><header><h4>What is the same</h4></header>' + sigHtml +
      window.MusterRec.pairs([
        { label: 'IP address', value: devInfo.ip },
        { label: 'Device mark', value: (devInfo.rawFingerprint || '').slice(0, 16) },
        { label: 'Browser', value: devInfo.userAgent },
        { label: 'Class', value: c.attendanceSessionId }
      ].filter(function (x) { return x.value; })) + '</section>';

    var close = '<button type="button" class="btn-out" onclick="closeModalBg(\'m-admin-case-drawer\')">';
    if (c.status === 'CONFIRMED') {
      var pen = c.penalties || {};
      html += '<div class="mp-note danger" style="margin-top:20px"><b>Penalties applied.</b> ' + (pen.absentDaysApplied || 7) + ' days set absent, self-attendance locked for ' + (pen.lockDaysApplied || 15) + ' days, and ' + (pen.adjustmentPercentage || 5) + '% taken off attendance.' + (note ? ' Note: “' + escapeHtml(note) + '”' : '') + '</div>';
      actEl.innerHTML = close + 'Close</button>';
    } else if (c.status === 'DISMISSED') {
      html += '<div class="mp-note" style="margin-top:20px"><b>Closed without a penalty.</b>' + (note ? ' Note: “' + escapeHtml(note) + '”' : '') + '</div>';
      actEl.innerHTML = close + 'Close</button>';
    } else {
      html += '<section class="rec-part"><header><h4>Your decision</h4></header><div class="mp-two">' +
        '<div class="fg"><label class="fl" for="admin-case-absent-days">Days that become absent</label><input type="number" class="fc" id="admin-case-absent-days" value="7" min="1" max="60"></div>' +
        '<div class="fg"><label class="fl" for="admin-case-lock-days">Days without self-attendance</label><input type="number" class="fc" id="admin-case-lock-days" value="15" min="1" max="90"></div></div>' +
        '<div class="fg"><label class="fl" for="admin-case-note">Note (both students can read it) <span class="req">*</span></label><textarea class="fc" id="admin-case-note" rows="3" placeholder="Why you decide this" required></textarea></div>' +
        '<div class="mp-note danger" style="margin-top:8px;">Penalising marks both students absent for those days, locks self-attendance and takes 5% off their attendance.</div></section>';
      actEl.innerHTML = close + 'Cancel</button>' +
        '<button type="button" class="btn-out" onclick="submitDeviceShareDecision(\'' + escapeHtml(c._id) + '\', \'DISMISS\')">Close without a penalty</button>' +
        '<button type="button" class="btn btn-danger" onclick="submitDeviceShareDecision(\'' + escapeHtml(c._id) + '\', \'CONFIRM\')">Penalise both students</button>';
    }

    bodyEl.innerHTML = html;
    if (typeof openModal_ === 'function') openModal_('m-admin-case-drawer');
  }

  async function submitDeviceShareDecision(caseId, action) {
    var note = document.getElementById('admin-case-note') && document.getElementById('admin-case-note').value.trim();

    if (action === 'DISMISS') {
      if (!note) {
        note = await showPrompt('Note for closing this case without a penalty:', 'Dismissed by administrator', 'Close case');
        if (note === null) return;
        note = note.trim() || 'Dismissed by administrator';
      }
      var okDismiss = await showConfirm('Close this shared-phone case without penalties?', 'Close without penalty');
      if (!okDismiss) return;

      var dismissBtn = document.querySelector('[onclick*="submitDeviceShareDecision(\'' + caseId + '\', \'DISMISS\')"]');
      withBtn(dismissBtn, {
        busy: 'Closing…', done: 'Closed', doneMs: 700,
        onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-admin-case-drawer'); }
      }, function () {
        return apiCall('POST', '/trust/cases/' + caseId + '/dismiss', { note: note }).then(function (res) {
          loadAllDecisionQueues();
          loadTrustStats();
          return res;
        });
      }).catch(function (_dbErr) {
        if (typeof dbToast === 'function') dbToast('Something went wrong while updating the case', 'error', _dbErr);
      });
      return;
    }

    if (!note) { showPopup('Please write a note before penalising both students.', 'Note Required', 'warn'); return; }
    var absentDays = parseInt((document.getElementById('admin-case-absent-days') && document.getElementById('admin-case-absent-days').value) || '7', 10);
    var lockDays = parseInt((document.getElementById('admin-case-lock-days') && document.getElementById('admin-case-lock-days').value) || '15', 10);

    var okConfirm = await showConfirm(
      'Penalise both students?\n\n• Past ' + absentDays + ' days self-marked attendance → Absent\n• Lock self-attendance for ' + lockDays + ' days\n• −5% semester attendance adjustment',
      'Penalise both students', null, null,
      { danger: true, confirmText: 'Penalise both' }
    );
    if (!okConfirm) return;

    var confirmBtn = document.querySelector('[onclick*="submitDeviceShareDecision(\'' + caseId + '\', \'CONFIRM\')"]');
    withBtn(confirmBtn, {
      busy: 'Penalising…', done: 'Penalised', doneMs: 700,
      onDone: function () { if (typeof closeModalBg === 'function') closeModalBg('m-admin-case-drawer'); }
    }, function () {
      return apiCall('POST', '/trust/cases/' + caseId + '/confirm', { absentDays: absentDays, lockDays: lockDays, reason: note }).then(function (res) {
        showPopup(res.message || 'Penalties applied.', 'Case confirmed', 'warn');
        loadAllDecisionQueues();
        loadTrustStudents();
        loadTrustStats();
        return res;
      });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('Unable to update the case right now', 'error', _dbErr);
    });
  }

  // ── TAB 4: RULES ──
  function loadTrustSettingsSubTab() {
    var c = document.getElementById('trust-embedded-settings-container');
    if (!c) return Promise.resolve();
    c.innerHTML = '<div class="tr-card tr-card-pad"><div class="tr-empty">Loading rules…</div></div>';

    return apiCall('GET', '/settings').then(function (data) {
      var dev = (data && data.device) || {};
      var tr = (data && data.trust) || {};
      var bands = tr.bands || { normal: 80, monitor: 60, verify: 40 };
      var w = tr.deviceWeights || { key: 25, match: 10, location: 10, campusIp: 5, spoofPenalty: 10 };
      var on = tr.enabled !== false;
      var reqDev = dev.requireRegisteredDevice !== false;

      c.innerHTML =
        '<section class="tr-card tr-card-pad" style="margin-bottom:20px;">' +
          '<div class="tr-rules-hd">' +
            '<h2 class="tr-card-h2">The trust score</h2>' +
            '<span class="tr-badge ' + (on ? 'ok' : 'warn') + '">' + (on ? 'Score checks are on' : 'Score checks are off') + ' · everyone starts at ' + escapeHtml(tr.startScore || 100) + '</span>' +
          '</div>' +
          '<div class="tr-band-scale">' +
            '<div class="tr-bs-seg"><b>High risk</b><div>Cannot mark their own attendance</div></div>' +
            '<div class="tr-bs-seg"><b>Teacher check</b><div>A teacher must confirm the mark</div></div>' +
            '<div class="tr-bs-seg"><b>Watch</b><div>Can mark, is monitored</div></div>' +
            '<div class="tr-bs-seg"><b>Normal</b><div>Full self-marking</div></div>' +
          '</div>' +
          '<div class="tr-bs-ticks"><span>0</span><span>' + escapeHtml(bands.verify || 40) + '</span><span>' + escapeHtml(bands.monitor || 60) + '</span><span class="tr-bs-ticks-end"><span>' + escapeHtml(bands.normal || 80) + '</span><span>100</span></span></div>' +
          '<h3 class="tr-rules-subh">What takes points away</h3>' +
          '<div class="tr-pen-grid">' +
            '<div class="tr-pen-card"><div class="tr-pen-val">−' + escapeHtml(tr.uninformedAbsencePenalty !== undefined ? tr.uninformedAbsencePenalty : 2) + '</div><div class="tr-pen-t">Absent without informing</div></div>' +
            '<div class="tr-pen-card"><div class="tr-pen-val">−' + escapeHtml(tr.frequentAbsencePenalty || 2) + '</div><div class="tr-pen-t">Often absent</div><div class="tr-pen-d">After more than ' + escapeHtml(tr.frequentAbsenceThreshold || 6) + ' days</div></div>' +
            '<div class="tr-pen-card"><div class="tr-pen-val">−' + escapeHtml(tr.teacherDeniedPenalty || 40) + '</div><div class="tr-pen-t">A teacher refused the mark</div><div class="tr-pen-d">Also locks for ' + escapeHtml(tr.teacherDeniedLockDays || 2) + ' days</div></div>' +
          '</div>' +
        '</section>' +
        '<div class="tr-rules-split">' +
          '<section class="tr-card tr-card-pad tr-rules-left">' +
            '<h2 class="tr-card-h2">Device score, out of 50</h2>' +
            '<div class="tr-card-note">Worked out each time attendance is marked.</div>' +
            '<div class="tr-weight-bar" role="img" aria-label="Device score weights">' +
              '<div style="flex:' + Number(w.key || 25) + '"></div>' +
              '<div style="flex:' + Number(w.match || 10) + '"></div>' +
              '<div style="flex:' + Number(w.location || 10) + '"></div>' +
              '<div style="flex:' + Number(w.campusIp || 5) + '"></div>' +
            '</div>' +
            '<div class="tr-kv-row"><span>Signed with the phone’s security key</span><b>+' + escapeHtml(w.key || 25) + '</b></div>' +
            '<div class="tr-kv-row"><span>Same app install and fingerprint</span><b>+' + escapeHtml(w.match || 10) + '</b></div>' +
            '<div class="tr-kv-row"><span>GPS inside the classroom radius</span><b>+' + escapeHtml(w.location || 10) + '</b></div>' +
            '<div class="tr-kv-row"><span>Campus Wi-Fi or IP address</span><b>+' + escapeHtml(w.campusIp || 5) + '</b></div>' +
            '<div class="tr-kv-row is-neg"><span>Spoofing detected</span><b>−' + escapeHtml(w.spoofPenalty || 10) + '</b></div>' +
          '</section>' +
          '<section class="tr-card tr-card-pad tr-rules-right">' +
            '<h2 class="tr-card-h2" style="margin-bottom:8px;">Registering a phone</h2>' +
            '<div class="tr-kv-row"><span>A registered phone is required</span><b class="' + (reqDev ? 'is-on' : 'is-off') + '">' + (reqDev ? 'On' : 'Off') + '</b></div>' +
            '<div class="tr-kv-row"><span>Student stays signed in</span><b>' + escapeHtml(dev.studentSessionDays || 15) + ' days</b></div>' +
            '<div class="tr-kv-row"><span>Registration ticket lasts</span><b>' + escapeHtml(dev.credentialTtlMin || 10) + ' min · ' + escapeHtml(dev.credentialMaxAttempts || 5) + ' tries</b></div>' +
            '<div class="tr-kv-row"><span>6-digit check code lasts</span><b>' + escapeHtml(dev.verifyCodeTtlMin || 5) + ' min · ' + escapeHtml(dev.verifyCodeMaxAttempts || 3) + ' tries</b></div>' +
            '<div class="tr-kv-row"><span>Phone change requests</span><b>' + escapeHtml(dev.replacementRequestsPerDay || 3) + ' per student a day</b></div>' +
          '</section>' +
        '</div>';
      c.removeAttribute('aria-busy');
      return data;
    }).catch(function () {
      c.innerHTML = '<div class="tr-card tr-card-pad"><div class="tr-empty" style="color:var(--danger);">Unable to load trust policies right now.</div></div>';
    });
  }

  // ── Window Exports ──
  window.initTrustDevicesModule = initTrustDevicesModule;
  window.refreshTrustModule = refreshTrustModule;
  window.switchTrustSubTab = switchTrustSubTab;
  window.setTrustDecisionFilter = setTrustDecisionFilter;
  window.onTrustDecisionStageChange = onTrustDecisionStageChange;
  window.selectTrustBandTile = selectTrustBandTile;
  window.selectTrustHistoryStage = selectTrustHistoryStage;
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
