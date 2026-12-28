/**
 * public/js/pages/control.roster.js
 * Attendance Roster Page Controller (AttReg Part 1)
 * Admin-only day view and period forensics:
 * - Cascading selectors: Dept -> Class -> Date
 * - Full-day matrix view (default)
 * - Forensic period detail view (joined to LoginHistory & device trust)
 * - Interactive student drawer with trust breakdown
 * - URL deep linking without local storage
 */

(function () {
  'use strict';

  var rosterState = {
    departments: [],
    classes: [],
    selectedDeptId: '',
    selectedClassId: '',
    selectedDate: '',
    selectedPeriod: null, // null = full day matrix, 1..N = period forensics
    searchQuery: '',
    activeFilter: 'all', // all, absent, low-trust, shared-device, unmarked
    rosterData: null,
    loading: false
  };

  function getTodayIST() {
    var now = new Date();
    var y = now.getFullYear();
    var m = String(now.getMonth() + 1).padStart(2, '0');
    var d = String(now.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function readUrlParams() {
    var p = window.MusterRoute.legacyParams();
    return {
      classId: p.get('classId') || '',
      date: p.get('date') || '',
      period: p.get('period') ? parseInt(p.get('period'), 10) : null
    };
  }

  function updateUrlParams() {
    if (!window.history || !window.history.replaceState) return;
    var url = window.MusterRoute.legacyUrl();
    var curTab = url.searchParams.get('tab');
    if (curTab && curTab !== 'roster') return;

    if (curTab === 'roster') {
      url.searchParams.set('tab', 'roster');
    }

    var classObj = (rosterState.classes || []).find(function (c) {
      return String(c.id) === String(rosterState.selectedClassId) ||
             String(c.trackId) === String(rosterState.selectedClassId) ||
             String(c.name) === String(rosterState.selectedClassId);
    });
    var trackIdToSet = classObj ? (classObj.trackId || classObj.name || classObj.id) : rosterState.selectedClassId;
    if (trackIdToSet) url.searchParams.set('classId', trackIdToSet);
    else url.searchParams.delete('classId');

    if (rosterState.selectedDate) url.searchParams.set('date', rosterState.selectedDate);
    else url.searchParams.delete('date');

    if (rosterState.selectedPeriod) url.searchParams.set('period', rosterState.selectedPeriod);
    else url.searchParams.delete('period');

    window.MusterRouter.legacy(url, { replace: true });
  }

  function rosterInit() {
    var curTab = (window.MusterRoute.legacyUrl()).searchParams.get('tab');
    var urlP = readUrlParams();
    rosterState.selectedClassId = urlP.classId;
    rosterState.selectedDate = urlP.date || getTodayIST();
    rosterState.selectedPeriod = urlP.period;

    loadRosterOptions().then(function () {
      var pgEl = document.getElementById('pg-roster');
      var isRosterActive = curTab === 'roster' || (pgEl && pgEl.classList.contains('act'));
      if (rosterState.selectedClassId && rosterState.selectedDate && isRosterActive) {
        fetchRoster();
      }
    });

    bindEvents();
  }

  function bindEvents() {
    var searchEl = document.getElementById('roster-search');
    if (searchEl && !searchEl._bound) {
      searchEl._bound = true;
      searchEl.addEventListener('input', function (e) {
        rosterState.searchQuery = e.target.value.toLowerCase().trim();
        renderRosterTable();
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === '/' && document.activeElement !== searchEl && document.getElementById('pg-roster').classList.contains('act')) {
          e.preventDefault();
          searchEl.focus();
        }
      });
    }
  }

  function loadRosterOptions() {
    var isTeacherPortal = typeof window !== 'undefined' && window.location && window.location.pathname && (window.MusterRoute ? window.MusterRoute.isTeacherPortal(window.location.pathname) : /(^|\/)teacher(\.html)?$/i.test(window.location.pathname));
    var url = '/attendance-records/roster/options' + (isTeacherPortal ? '?scope=advisor' : '');
    return apiCall('GET', url)
      .then(function (res) {
        if (!res || !res.ok) return;
        rosterState.departments = res.data.departments || [];
        rosterState.classes = res.data.classes || [];

        renderDeptSelector();
        renderClassSelector();

        var dateInput = document.getElementById('roster-date-input');
        if (dateInput) {
          dateInput.value = rosterState.selectedDate;
          dateInput.onchange = function (e) {
            rosterState.selectedDate = e.target.value;
            updateUrlParams();
            fetchRoster();
          };
        }
      })
      .catch(function (err) {
        console.error('Failed to load roster options:', err);
        rosterState.departments = [];
        rosterState.classes = [];
        renderDeptSelector();
        renderClassSelector();
        if (typeof dbToast === 'function') dbToast('Couldn’t load the class list. Please try again.', 'error');
      });
  }

  function renderDeptSelector() {
    var sel = document.getElementById('roster-dept-sel');
    if (!sel) return;
    var isTeacherPortal = typeof window !== 'undefined' && window.location && window.location.pathname && (window.MusterRoute ? window.MusterRoute.isTeacherPortal(window.location.pathname) : /(^|\/)teacher(\.html)?$/i.test(window.location.pathname));
    var depts = rosterState.departments || [];

    var html = '';
    if (depts.length === 0) {
      html += '<option value="">No Departments</option>';
    } else if (!isTeacherPortal && depts.length > 1) {
      html += '<option value="">All Departments</option>';
    } else if (isTeacherPortal && depts.length > 1) {
      html += '<option value="">All Advised Departments</option>';
    }

    depts.forEach(function (d) {
      html += '<option value="' + escapeHtml(d.id) + '">' + escapeHtml(d.name) + ' (' + escapeHtml(d.code) + ')</option>';
    });
    sel.innerHTML = html;

    if (depts.length === 0) {
      rosterState.selectedDeptId = '';
      sel.value = '';
      sel.disabled = true;
      sel.title = 'No departments available';
    } else if (depts.length === 1) {
      rosterState.selectedDeptId = depts[0].id;
      sel.value = depts[0].id;
      sel.disabled = true;
      sel.title = 'Scoped to your advised department (' + depts[0].name + ')';
    } else if (rosterState.selectedDeptId && depts.some(function (d) { return d.id === rosterState.selectedDeptId; })) {
      sel.value = rosterState.selectedDeptId;
      sel.disabled = false;
      sel.title = '';
    } else {
      sel.value = '';
      rosterState.selectedDeptId = '';
      sel.disabled = false;
      sel.title = '';
    }

    sel.onchange = function (e) {
      rosterState.selectedDeptId = e.target.value;
      renderClassSelector();
      if (rosterState.selectedClassId) {
        updateUrlParams();
        fetchRoster();
      }
    };
  }

  function renderClassSelector() {
    var sel = document.getElementById('roster-class-sel');
    if (!sel) return;
    var filtered = rosterState.classes;
    if (rosterState.selectedDeptId) {
      filtered = filtered.filter(function (c) {
        return c.deptId === rosterState.selectedDeptId;
      });
    }

    var html = '';
    if (filtered.length === 0) {
      html += '<option value="">No Classes Available</option>';
    } else if (filtered.length > 1) {
      html += '<option value="">Select Class...</option>';
    }
    filtered.forEach(function (c) {
      var label = c.name + ' · ' + (c.batch || '') + ' · Sem ' + (c.sem || '');
      var optVal = c.trackId || c.name || c.id;
      html += '<option value="' + escapeHtml(optVal) + '">' + escapeHtml(label) + '</option>';
    });
    sel.innerHTML = html;
    sel.disabled = filtered.length === 0;

    var matchClass = filtered.find(function(c) {
      return (c.trackId && c.trackId === rosterState.selectedClassId) ||
             (c.id && c.id === rosterState.selectedClassId) ||
             (c.name && c.name === rosterState.selectedClassId);
    });
    if (matchClass) {
      rosterState.selectedClassId = matchClass.trackId || matchClass.name || matchClass.id;
      sel.value = rosterState.selectedClassId;
    } else if (filtered.length > 0) {
      rosterState.selectedClassId = filtered[0].trackId || filtered[0].name || filtered[0].id;
      sel.value = rosterState.selectedClassId;
      var curTab = (window.MusterRoute.legacyUrl()).searchParams.get('tab');
      if (curTab === 'roster') updateUrlParams();
    } else {
      rosterState.selectedClassId = '';
      var bodyEl = document.getElementById('roster-content-area');
      if (bodyEl) {
        bodyEl.innerHTML = '<div style="padding:60px 20px;text-align:center;background:#fff;border-radius:12px;border:1px dashed var(--br);color:var(--tmu);"><re-icon icon="calendar" size="32" style="margin-bottom:10px;opacity:0.5;"></re-icon><div style="font-size:15px;font-weight:600;color:var(--td);margin-bottom:4px;">No Advised Classes Available</div><div style="font-size:12.5px;">Attendance Roster displays classes where you are assigned as Class Advisor.</div></div>';
      }
    }

    sel.onchange = function (e) {
      rosterState.selectedClassId = e.target.value;
      updateUrlParams();
      fetchRoster();
    };

    bindAdvisorClassHoverTip(sel, filtered.length);
  }

  var _advisorTipEl = null;
  var _advisorTipTimer = 0;

  function isTeacherPortalView() {
    return Boolean(
      typeof window !== 'undefined' &&
      window.location &&
      window.location.pathname &&
      (window.MusterRoute ? window.MusterRoute.isTeacherPortal(window.location.pathname) : /(^|\/)teacher(\.html)?$/i.test(window.location.pathname))
    );
  }

  function hideAdvisorClassTip(anchor) {
    if (_advisorTipTimer) {
      clearTimeout(_advisorTipTimer);
      _advisorTipTimer = 0;
    }
    if (_advisorTipEl) {
      _advisorTipEl.classList.remove('is-open');
    }
    if (anchor && anchor.getAttribute) {
      var prev = anchor.getAttribute('aria-describedby') || '';
      if (prev.indexOf('roster-class-tip') !== -1) {
        var next = prev.split(/\s+/).filter(function (id) { return id && id !== 'roster-class-tip'; }).join(' ');
        if (next) anchor.setAttribute('aria-describedby', next);
        else anchor.removeAttribute('aria-describedby');
      }
    }
  }

  function ensureAdvisorClassTip() {
    if (_advisorTipEl && _advisorTipEl.isConnected) return _advisorTipEl;
    var el = document.createElement('div');
    el.id = 'roster-class-tip';
    el.className = 'cs-tip';
    el.setAttribute('role', 'tooltip');
    el.dataset.tone = 'info';

    var hd = document.createElement('span');
    hd.className = 'cs-tip-hd';
    var ic = document.createElement('span');
    ic.className = 'cs-tip-lock';
    ic.setAttribute('aria-hidden', 'true');
    ic.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>';
    var title = document.createElement('strong');
    title.textContent = 'Class Advisor Classes';
    hd.appendChild(ic);
    hd.appendChild(title);

    var body = document.createElement('span');
    body.className = 'cs-tip-body';
    body.textContent = 'Only your class (class advisor) classes are listed here.';

    var foot = document.createElement('span');
    foot.className = 'cs-tip-foot';

    el.appendChild(hd);
    el.appendChild(body);
    el.appendChild(foot);
    document.body.appendChild(el);
    _advisorTipEl = el;
    return el;
  }

  function positionAdvisorClassTip(anchor) {
    if (!_advisorTipEl || !anchor || !anchor.isConnected) return;
    var r = anchor.getBoundingClientRect();
    if (!r.width || !r.height) return hideAdvisorClassTip(anchor);
    var gap = 10;
    var edge = 8;
    var vw = document.documentElement.clientWidth;
    var vh = document.documentElement.clientHeight;
    var centre = r.left + r.width / 2;
    var tipW = _advisorTipEl.offsetWidth || 280;
    var tipH = _advisorTipEl.offsetHeight || 78;
    var left = Math.max(edge, Math.min(centre - tipW / 2, vw - tipW - edge));
    var showAbove = r.bottom + gap + tipH > vh - edge && r.top - gap - tipH >= edge;
    var top = showAbove ? (r.top - tipH - gap) : (r.bottom + gap);
    _advisorTipEl.classList.toggle('is-above', showAbove);
    _advisorTipEl.style.left = left + 'px';
    _advisorTipEl.style.top = Math.max(edge, top) + 'px';
    _advisorTipEl.style.setProperty('--cs-tip-arrow', Math.max(14, Math.min(tipW - 14, centre - left)) + 'px');
  }

  function showAdvisorClassTip(anchor) {
    if (!isTeacherPortalView() || !anchor || anchor.disabled || !anchor.isConnected) return;
    var tip = ensureAdvisorClassTip();
    var count = Number(anchor.getAttribute('data-advisor-count') || 0);
    var foot = tip.querySelector('.cs-tip-foot');
    if (foot) {
      foot.textContent = count > 0
        ? (count + (count === 1 ? ' class assigned to you' : ' classes assigned to you'))
        : '';
    }
    positionAdvisorClassTip(anchor);
    tip.classList.add('is-open');
    var prev = anchor.getAttribute('aria-describedby') || '';
    if (prev.split(/\s+/).indexOf('roster-class-tip') === -1) {
      anchor.setAttribute('aria-describedby', (prev ? prev + ' ' : '') + 'roster-class-tip');
    }
  }

  function bindAdvisorClassHoverTip(sel, count) {
    if (!sel) return;
    if (!isTeacherPortalView()) {
      sel.removeAttribute('data-advisor-count');
      hideAdvisorClassTip(sel);
      return;
    }
    sel.setAttribute('data-advisor-count', String(count || 0));
    if (sel._advisorTipBound) return;
    sel._advisorTipBound = true;

    sel.addEventListener('mouseenter', function () {
      if (sel.disabled) return;
      if (_advisorTipTimer) clearTimeout(_advisorTipTimer);
      _advisorTipTimer = setTimeout(function () {
        _advisorTipTimer = 0;
        showAdvisorClassTip(sel);
      }, 110);
    });
    sel.addEventListener('mouseleave', function () { hideAdvisorClassTip(sel); });
    sel.addEventListener('mousedown', function () { hideAdvisorClassTip(sel); });
    sel.addEventListener('change', function () { hideAdvisorClassTip(sel); });
    sel.addEventListener('blur', function () { hideAdvisorClassTip(sel); });
    window.addEventListener('scroll', function () { hideAdvisorClassTip(sel); }, true);
    window.addEventListener('resize', function () { hideAdvisorClassTip(sel); });
  }

  function fetchRoster() {
    if (!rosterState.selectedClassId || !rosterState.selectedDate) return;
    rosterState.loading = true;
    renderLoadingState();

    var url = '/attendance-records/roster?classId=' + encodeURIComponent(rosterState.selectedClassId) +
      '&date=' + encodeURIComponent(rosterState.selectedDate);

    if (rosterState.selectedPeriod) {
      url += '&period=' + encodeURIComponent(rosterState.selectedPeriod);
    }

    apiCall('GET', url)
      .then(function (res) {
        rosterState.loading = false;
        if (!res || !res.ok) throw new Error(res.error || 'Failed to fetch roster');
        rosterState.rosterData = res.data;
        renderRosterUI();
      })
      .catch(function (err) {
        rosterState.loading = false;
        console.error('Roster fetch error:', err);
        renderErrorState('Unable to load the class roster right now.');
      });
  }

  function renderLoadingState() {
    var bodyEl = document.getElementById('roster-content-area');
    if (!bodyEl) return;
    bodyEl.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.page(4, 6) : '<div class="ui-skeleton-list"></div>';
  }

  function renderErrorState(msg) {
    var bodyEl = document.getElementById('roster-content-area');
    if (!bodyEl) return;
    bodyEl.innerHTML = '<div style="padding:40px 20px;text-align:center;background:#fff;border-radius:12px;border:1px solid #fee2e2;color:#991b1b;"><div style="font-size:16px;font-weight:700;margin-bottom:6px;"><re-icon icon="alert-triangle"></re-icon> Unable to Load Roster</div><div style="font-size:13px;color:#7f1d1d;">' + escapeHtml(msg) + '</div></div>';
  }

  function renderRosterUI() {
    var data = rosterState.rosterData;
    var bodyEl = document.getElementById('roster-content-area');
    if (!data || !bodyEl) return;

    var html = '';

    // KPI Stats Cards
    var enrolled = data.strength ? data.strength.enrolled : (data.students || []).length;
    var hasDiscrepancy = data.strength && data.strength.hasDiscrepancy;
    var markedMax = data.strength ? data.strength.markedMax : 0;

    var presentTotal = 0;
    var absentTotal = 0;
    var leaveTotal = 0;

    (data.periods || []).forEach(function (p) {
      if (p.stats) {
        presentTotal += (p.stats.present || 0);
        absentTotal += (p.stats.absent || 0);
        leaveTotal += ((p.stats.od || 0) + (p.stats.leave || 0));
      }
    });

    var periodsCount = (data.periods || []).filter(function (p) { return p.stats && p.stats.total > 0; }).length || 1;
    var avgPresent = Math.round(presentTotal / periodsCount);
    var avgAbsent = Math.round(absentTotal / periodsCount);

    var lastSavedStr = data.lastSaved
      ? new Date(data.lastSaved).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
      : 'Not recorded';

    var cal = data.calendar || { dayType: 'working', isHoliday: false };
    var dayTypeStr = cal.dayType || 'working';
    var dayTypeKey = String(dayTypeStr).toLowerCase();
    var isOffDay = Boolean(cal.isHoliday || ['holiday', 'vacation', 'leave', 'declared_holiday'].indexOf(dayTypeKey) !== -1);
    var hasAnyMarks = Boolean(data.lastSaved) || presentTotal > 0 || absentTotal > 0 || leaveTotal > 0;
    var offLabel = dayTypeKey === 'vacation' ? 'Vacation' : (dayTypeKey === 'leave' ? 'Leave' : 'Holiday');
    var dateDisplay = data.date || rosterState.date || '';
    try {
      if (dateDisplay) {
        var dObj = new Date(dateDisplay + 'T00:00:00');
        if (!isNaN(dObj.getTime())) {
          dateDisplay = dObj.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
        }
      }
    } catch (_) {}

    if (isOffDay && !hasAnyMarks) {
      var offDesc = dayTypeKey === 'working'
        ? 'No classes or attendance are scheduled for this day.'
        : ('Marked as ' + offLabel + ' in the academic calendar. No classes or attendance are scheduled.');
      html += '<div class="att-leave-page" role="status" aria-live="polite">';
      html += '<div class="att-leave-icon" aria-hidden="true"><re-icon icon="calendar-x" size="36"></re-icon></div>';
      html += '<span class="att-leave-pill">Academic ' + escapeHtml(offLabel) + '</span>';
      html += '<h2 class="att-leave-title">' + escapeHtml(offLabel) + '</h2>';
      if (dateDisplay) {
        html += '<div class="att-leave-date">' + escapeHtml(dateDisplay) + '</div>';
      }
      html += '<p class="att-leave-sub">' + escapeHtml(offDesc) + '</p>';
      html += '<div class="att-leave-meta">';
      html += '<span><re-icon icon="users" size="13"></re-icon> ' + escapeHtml(data.class.name) + (data.class.dept ? ' · ' + escapeHtml(data.class.dept) : '') + ' (' + enrolled + ' students)</span>';
      html += '</div>';
      html += '</div>';
      bodyEl.innerHTML = html;
      return;
    }

    // ── Modern Muster KPI Strip ──
    var attPct = enrolled > 0 ? Math.round((avgPresent / enrolled) * 100) : 0;
    var absPct = enrolled > 0 ? Math.round((avgAbsent / enrolled) * 100) : 0;
    var isWorking = !cal.isHoliday;
    var activePeriodsCount = (data.periods || []).filter(function (p) { return p && p.method !== 'Unscheduled'; }).length;

    html += '<div class="att-kpi-strip ro-kpi-grid">';

    html += '<div class="ro-kpi-card">';
    html += '  <div class="ro-kpi-ic is-green" aria-hidden="true"><re-icon icon="users" size="18"></re-icon></div>';
    html += '  <div class="ro-kpi-meta">';
    html += '    <span class="ro-kpi-val">' + enrolled + (hasDiscrepancy ? ' <span class="ro-kpi-warn" title="Attendance was marked for ' + markedMax + ' students (snapshot differs from current roster)">⚠ ' + markedMax + '</span>' : '') + '</span>';
    html += '    <span class="ro-kpi-lbl">Class Strength</span>';
    html += '    <span class="ro-kpi-sub" title="' + escapeHtml(data.class.name + (data.class.dept ? ' · ' + data.class.dept : '')) + '">' + escapeHtml(data.class.name) + '</span>';
    html += '  </div>';
    html += '</div>';

    html += '<div class="ro-kpi-card">';
    html += '  <div class="ro-kpi-ic is-ok" aria-hidden="true"><re-icon icon="check-circle" size="18"></re-icon></div>';
    html += '  <div class="ro-kpi-meta">';
    html += '    <span class="ro-kpi-val is-ok">' + avgPresent + '</span>';
    html += '    <span class="ro-kpi-lbl">Avg Present</span>';
    html += '    <span class="ro-kpi-sub">' + attPct + '% attendance</span>';
    html += '  </div>';
    html += '</div>';

    html += '<div class="ro-kpi-card">';
    html += '  <div class="ro-kpi-ic is-red" aria-hidden="true"><re-icon icon="x-circle" size="18"></re-icon></div>';
    html += '  <div class="ro-kpi-meta">';
    html += '    <span class="ro-kpi-val is-red">' + avgAbsent + '</span>';
    html += '    <span class="ro-kpi-lbl">Avg Absent</span>';
    html += '    <span class="ro-kpi-sub">' + absPct + '% absence</span>';
    html += '  </div>';
    html += '</div>';

    html += '<div class="ro-kpi-card">';
    html += '  <div class="ro-kpi-ic is-blue" aria-hidden="true"><re-icon icon="calendar" size="18"></re-icon></div>';
    html += '  <div class="ro-kpi-meta">';
    html += '    <span class="ro-kpi-val is-text">' + escapeHtml(dayTypeStr) + '</span>';
    html += '    <span class="ro-kpi-lbl">Day Status</span>';
    html += '    <span class="ro-kpi-sub">' + (isWorking ? 'Regular Timetable' : 'Academic Holiday') + '</span>';
    html += '  </div>';
    html += '</div>';

    html += '<div class="ro-kpi-card">';
    html += '  <div class="ro-kpi-ic is-sage" aria-hidden="true"><re-icon icon="clock" size="18"></re-icon></div>';
    html += '  <div class="ro-kpi-meta">';
    html += '    <span class="ro-kpi-val is-mono">' + escapeHtml(lastSavedStr) + '</span>';
    html += '    <span class="ro-kpi-lbl">Last Saved</span>';
    html += '    <span class="ro-kpi-sub">IST Clock</span>';
    html += '  </div>';
    html += '</div>';

    html += '</div>';

    if (isOffDay && hasAnyMarks) {
      html += '<div class="att-leave-banner" role="status"><re-icon icon="calendar-x" size="15"></re-icon><span>This date is marked as <strong>' + escapeHtml(offLabel) + '</strong> in the calendar, but recorded attendance exists below.</span></div>';
    }

    // ── Schedule & Period Sessions Card ──
    html += '<section class="ro-section-card">';
    html += '  <div class="ro-section-hd">';
    html += '    <div class="ro-section-title-wrap">';
    html += '      <span class="ro-section-title">Schedule &amp; Period Sessions</span>';
    html += '      <span class="ro-count-pill">' + activePeriodsCount + ' / ' + (data.periods || []).length + ' scheduled</span>';
    html += '    </div>';
    html += '    <button type="button" class="ro-matrix-btn' + (rosterState.selectedPeriod === null ? ' act' : '') + '" onclick="window.toggleRosterPeriod(null)">';
    html += '      <span class="ro-dot" aria-hidden="true"></span> Full-Day Matrix';
    html += '    </button>';
    html += '  </div>';

    html += '  <div class="att-period-strip ro-period-grid">';
    (data.periods || []).forEach(function (p) {
      var isAct = rosterState.selectedPeriod === p.number;
      var methodClass = 'method-' + (p.method || 'manual').toLowerCase().replace(/[^a-z0-9]/g, '-');
      var isSpanCont = Boolean(p.span > 1 && p.isSpanContinuation);
      var metaParts = [];
      if (p.teacher && p.teacher.name) metaParts.push(escapeHtml(p.teacher.name));
      if (p.room) metaParts.push('Rm ' + escapeHtml(p.room));
      if (p.markedAt) {
        metaParts.push(new Date(p.markedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }));
      } else if (p.span > 1) {
        metaParts.push(isSpanCont ? ('Cont. of P' + p.spanRootPeriod) : (p.span + ' Periods'));
      }
      var teacherInfo = metaParts.length ? metaParts.join(' · ') : '—';
      var subjName = (p.subject && p.subject.name) ? p.subject.name : ('Period ' + p.number);

      html += '<button type="button" class="att-period-chip ro-pcard' + (isAct ? ' act' : '') + (p.method === 'Unscheduled' ? ' is-idle' : '') + '" onclick="window.toggleRosterPeriod(' + p.number + ')">';
      html += '  <div class="ro-pcard-top">';
      html += '    <span class="ro-pnum">P' + p.number + '</span>';
      html += '    <span class="att-pchip-method ro-pmethod ' + methodClass + '">' + escapeHtml(p.method) + '</span>';
      html += '  </div>';
      html += '  <div class="att-pchip-sub ro-psub" title="' + escapeHtml(subjName) + '">' + escapeHtml(subjName) + '</div>';
      html += '  <div class="att-pchip-teacher ro-pmeta" title="' + escapeHtml(teacherInfo) + '">' + teacherInfo + '</div>';
      html += '</button>';
    });
    html += '  </div>';
    html += '</section>';

    // ── Filter Toolbar + Matrix Card ──
    html += '<section class="ro-table-card">';
    html += '  <div class="ro-table-toolbar">';
    html += '    <div class="ro-seg-filters" role="tablist" aria-label="Filter students">';
    var chips = [
      { id: 'all', label: 'All Students' },
      { id: 'absent', label: 'Absent' },
      { id: 'low-trust', label: 'Low Trust (<50)' },
      { id: 'shared-device', label: 'Shared Device' },
      { id: 'unmarked', label: 'Not Marked' }
    ];
    chips.forEach(function (c) {
      var isAct = rosterState.activeFilter === c.id;
      html += '<button type="button" role="tab" aria-selected="' + (isAct ? 'true' : 'false') + '" class="ro-seg-btn' + (isAct ? ' act' : '') + '" onclick="window.setRosterFilter(\'' + c.id + '\')">' + escapeHtml(c.label) + '</button>';
    });
    html += '    </div>';
    html += '    <div class="ro-legend" aria-hidden="true">';
    html += '      <span><i class="ro-lg is-p">P</i> Present</span>';
    html += '      <span><i class="ro-lg is-a">A</i> Absent</span>';
    html += '      <span><i class="ro-lg is-l">L</i> Leave/OD</span>';
    html += '      <span><i class="ro-lg is-d">–</i> Unmarked</span>';
    html += '    </div>';
    html += '  </div>';
    html += '  <div id="roster-table-container"></div>';
    html += '</section>';

    bodyEl.innerHTML = html;
    renderRosterTable();
  }

  function renderRosterTable() {
    var container = document.getElementById('roster-table-container');
    var data = rosterState.rosterData;
    if (!container || !data) return;

    var students = (data.students || []).filter(function (s) {
      // Search query filter
      if (rosterState.searchQuery) {
        var q = rosterState.searchQuery;
        var nameMatch = (s.name || '').toLowerCase().includes(q);
        var regMatch = (s.regNo || '').toLowerCase().includes(q);
        if (!nameMatch && !regMatch) return false;
      }

      // Category chip filter
      if (rosterState.activeFilter === 'absent') {
        if (rosterState.selectedPeriod) return s.status === 'AB' || s.status === 'A';
        return (s.cells || '').includes('A');
      }
      if (rosterState.activeFilter === 'low-trust') {
        return s.trust && s.trust.score !== null && s.trust.score < 50;
      }
      if (rosterState.activeFilter === 'shared-device') {
        return s.device && s.device.isShared;
      }
      if (rosterState.activeFilter === 'unmarked') {
        if (rosterState.selectedPeriod) return s.status === '–';
        return (s.cells || '').includes('–');
      }
      return true;
    });

    if (students.length === 0) {
      container.innerHTML = '<div style="padding:40px;text-align:center;color:var(--tmu);background:#fff;border-radius:12px;border:1px solid var(--br);">No students found matching current filters.</div>';
      return;
    }

    var isPeriodMode = Boolean(rosterState.selectedPeriod);
    var html = '<div class="att-roster-wrap"><table class="att-roster-table"><thead><tr>';

    // Headers
    html += '<th class="att-col-sticky-1">#</th>';
    html += '<th class="att-col-sticky-2">Reg No</th>';
    html += '<th class="att-col-sticky-3" style="text-align:left;">Student Name</th>';

    if (!isPeriodMode) {
      // Full Day Matrix Headers
      var pCount = (data.periods || []).length || data.periodsPerDay || 7;
      for (var p = 1; p <= pCount; p++) {
        html += '<th style="width:38px;">P' + p + '</th>';
      }
      html += '<th style="width:70px;">Day %</th>';
    } else {
      // Period Forensic Headers
      html += '<th style="width:65px;">Status</th>';
      html += '<th style="width:85px;">Marked At</th>';
      html += '<th style="width:90px;">Method</th>';
      html += '<th>Device Fingerprint</th>';
      html += '<th style="width:90px;">Device Trust</th>';
      html += '<th>Login Session</th>';
    }
    html += '</tr></thead><tbody>';

    // Rows
    students.forEach(function (st, idx) {
      html += '<tr style="cursor:pointer;" onclick="window.openStudentDrawer(\'' + escapeHtml(st.trackId) + '\')">';
      html += '<td class="att-col-sticky-1">' + (idx + 1) + '</td>';
      html += '<td class="att-col-sticky-2"><strong>' + escapeHtml(st.regNo) + '</strong></td>';
      html += '<td class="att-col-sticky-3" style="text-align:left;font-weight:500;">' + escapeHtml(st.name) + '</td>';

      if (!isPeriodMode) {
        // Full Day Matrix Cells
        var cells = st.cells || '';
        for (var c = 0; c < cells.length; c++) {
          var glyph = cells[c];
          var cellClass = 'att-glyph-dash';
          var pillCls = 'is-d';
          if (glyph === 'P') { cellClass = 'att-glyph-p'; pillCls = 'is-p'; }
          else if (glyph === 'A') { cellClass = 'att-glyph-ab'; pillCls = 'is-a'; }
          else if (glyph === 'L' || glyph === 'O') { cellClass = 'att-glyph-l'; pillCls = 'is-l'; }
          html += '<td class="' + cellClass + '"><span class="ro-cell-pill ' + pillCls + '">' + escapeHtml(glyph) + '</span></td>';
        }
        var pctHtml = (st.dayPct === null || st.dayPct === undefined || !isFinite(st.dayPct))
          ? '<td><span class="ro-pct is-na">—</span></td>'
          : '<td><span class="ro-pct ' + (st.dayPct < 75 ? 'is-low' : (st.dayPct < 85 ? 'is-mid' : 'is-ok')) + '">' + st.dayPct + '%</span></td>';
        html += pctHtml;
      } else {
        // Forensic Details Cells
        var stPillCls = st.status === 'P' ? 'is-p' : ((st.status === 'AB' || st.status === 'A') ? 'is-a' : 'is-d');
        html += '<td><span class="ro-cell-pill ' + stPillCls + '">' + escapeHtml(st.status) + '</span></td>';

        var timeStr = st.markedAt
          ? new Date(st.markedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
          : '—';
        html += '<td style="font-family:\'JetBrains Mono\',monospace;font-size:11px;">' + timeStr + '</td>';

        var mClass = 'method-' + (st.method || 'manual').toLowerCase().replace(/[^a-z0-9]/g, '-');
        html += '<td><span class="att-pchip-method ' + mClass + '">' + escapeHtml(st.method) + '</span></td>';

        // Device
        var devInfo = '—';
        if (st.device && st.device.id) {
          devInfo = escapeHtml(st.device.type || 'Phone') + ' · ' + escapeHtml(st.device.browser || 'Browser') + ' · ' + escapeHtml(st.device.ip || '');
          if (st.device.isShared) {
            devInfo += ' <span style="color:#dc2626;font-weight:700;">⚠ Shared</span>';
          }
        }
        html += '<td style="text-align:left;font-size:11px;">' + devInfo + '</td>';

        // Trust badge
        var tScore = st.trust ? st.trust.score : null;
        var tBand = st.trust ? st.trust.band : 'na';
        var tBadge = '<span class="trust-badge trust-' + tBand + '">';
        if (tScore !== null) tBadge += '▮ ' + tScore;
        else tBadge += 'N/A';
        tBadge += '</span>';
        html += '<td>' + tBadge + '</td>';

        // Login session
        var sessInfo = '—';
        if (st.loginSession && st.loginSession.sessionId) {
          sessInfo = '<span style="font-family:\'JetBrains Mono\',monospace;font-size:10px;">' + escapeHtml(st.loginSession.sessionId.slice(-8)) + '</span>';
          if (st.loginSession.address) {
            sessInfo += ' <span style="color:var(--tmu);font-size:10.5px;">(' + escapeHtml(st.loginSession.address) + ')</span>';
          }
        }
        html += '<td style="text-align:left;font-size:11px;">' + sessInfo + '</td>';
      }

      html += '</tr>';
    });

    html += '</tbody></table></div>';
    container.innerHTML = html;
  }

  // ── Forensic Student Drawer ──
  function openStudentDrawer(studentTrackId) {
    if (!studentTrackId || !rosterState.selectedClassId || !rosterState.selectedDate) return;

    var overlay = document.getElementById('roster-drawer-overlay');
    var bodyEl = document.getElementById('roster-drawer-content');
    if (!overlay || !bodyEl) return;

    document.getElementById('roster-drawer-title').textContent = 'Student attendance';
    document.getElementById('roster-drawer-sub').textContent = '';
    openModal(overlay);
    bodyEl.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.modal(5) : '<div class="ui-skeleton-list"></div>';

    var url = '/attendance-records/roster/student?classId=' + encodeURIComponent(rosterState.selectedClassId) +
      '&date=' + encodeURIComponent(rosterState.selectedDate) +
      '&studentTrackId=' + encodeURIComponent(studentTrackId);

    apiCall('GET', url)
      .then(function (res) {
        if (!res || !res.ok) throw new Error(res.error || 'Failed to load dossier');
        renderDrawerData(res.data);
      })
      .catch(function (err) {
        console.error('Drawer error:', err);
        bodyEl.innerHTML = '<div class="mp-note danger">Couldn’t load the student details. Please try again.</div>';
        if (typeof dbToast === 'function') dbToast('Couldn’t load the student details', 'error', err);
      });
  }

  function renderDrawerData(data) {
    var bodyEl = document.getElementById('roster-drawer-content');
    var titleEl = document.getElementById('roster-drawer-title');
    var subEl = document.getElementById('roster-drawer-sub');
    if (!bodyEl) return;

    if (titleEl) titleEl.textContent = data.student.name;
    if (subEl) subEl.textContent = data.student.regNo + ' · ' + data.class.name + ' · ' + data.date;

    var periods = data.periods || [];
    bodyEl.innerHTML = MusterStudentDay.html(periods);
  }

  function closeStudentDrawer() {
    var overlay = document.getElementById('roster-drawer-overlay');
    if (overlay && overlay.classList.contains('open')) closeModal(overlay);
  }

  // ── Global Handlers Attached to Window ──
  window.toggleRosterPeriod = function (pNum) {
    rosterState.selectedPeriod = pNum;
    updateUrlParams();
    fetchRoster();
  };

  window.setRosterFilter = function (filterId) {
    rosterState.activeFilter = filterId;
    renderRosterTable();
  };

  window.openStudentDrawer = openStudentDrawer;
  window.closeStudentDrawer = closeStudentDrawer;
  window.fetchRoster = fetchRoster;

  // Expose
  window.rosterInit = rosterInit;
})();
