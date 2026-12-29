/**
 * public/js/pages/controller.screens.js
 * Screens and behaviour shared by the rebuilt Controller page (/hod): the Overview, the Shortage switch, the HOD
 * list, the staff panel, and the one tab bar / More menu every screen uses.
 * Loaded after controller.page.js, whose state (_inboxItems, selectedDeptFilter) and helpers it reads.
 */
(function (global) {
  'use strict';

  var esc = global.escapeHtml;
  var byId = function (id) { return document.getElementById(id); };
  var _shortView = 'list';

  function get(path) {
    var qs = '_t=' + Date.now() + (global.selectedDeptFilter ? '&deptId=' + encodeURIComponent(global.selectedDeptFilter) : '');
    return global.CtrlHttp.request('/api/controller/' + path + (path.indexOf('?') === -1 ? '?' : '&') + qs);
  }

  function put(id, html) { var el = byId(id); if (el) el.innerHTML = html; }

  function failed(id, what) {
    put(id, '<div class="cx-empty">Couldn’t load ' + what + '. <button type="button" class="cx-link" data-ov-retry>Try again</button></div>');
  }

  function shortDate(value) {
    var d = /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? new Date(value + 'T00:00:00+05:30') : new Date(value);
    return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  }

  function waitedFor(createdAt) {
    var hours = Math.floor((Date.now() - new Date(createdAt).getTime()) / 3600000);
    if (!createdAt || isNaN(hours) || hours < 1) return 'Just in';
    return hours < 48 ? hours + (hours === 1 ? ' hour' : ' hours') : Math.floor(hours / 24) + ' days';
  }

  // ── Overview ──
  function loadOverview() {
    ['ov-waiting', 'ov-coming', 'ov-worst'].forEach(function (id) {
      if (byId(id)) global.CtrlSkeleton.list(byId(id), 4);
    });
    global.CtrlDay.load();
    global.CtrlSkeleton.numbers('ov-nums', 3);
    global.CtrlSkeleton.chart('chart-bars-wrap');
    global.loadInboxData();
    loadNumbers();
    loadWorst();
    loadComing();
    loadNextSemester();
    get('dashboard').then(function (d) { global.renderTrendChart(d.trendChart || []); })
      .catch(function () { failed('chart-bars-wrap', 'the last 7 days'); });
  }

  // Called by loadInboxData, so Overview and Inbox always show the same queue.
  function renderWaiting(error) {
    if (!byId('ov-waiting')) return;
    if (error) return failed('ov-waiting', 'your inbox');
    var rank = function (i) { return i.isEscalated ? 0 : i.isUrgent ? 1 : 2; };
    var items = (global._inboxItems || []).slice().sort(function (a, b) {
      return rank(a) - rank(b) || new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
    }).slice(0, 5);
    var total = Number((global._inboxCounts || {}).all) || 0;
    byId('ov-waiting-note').textContent = total > items.length ? items.length + ' of ' + total : '';
    put('ov-waiting', items.length ? items.map(function (i) {
      return '<button type="button" class="ov-row" data-ov-item="' + esc(String(i.id || i._id)) + '">' +
        '<span class="ov-row-main"><strong>' + esc(i.title) + '</strong><span>' + esc(i.subtitle || i.badge || '') + '</span></span>' +
        '<span class="ov-row-end' + (i.isEscalated || i.isUrgent ? ' is-bad' : '') + '">' + waitedFor(i.createdAt) + '</span></button>';
    }).join('') : '<div class="cx-empty">Nothing is waiting for you.</div>');
  }

  function loadNumbers() {
    Promise.all([get('board'), get('department-scorecard')]).then(function (res) {
      var k = res[0].kpis || {};
      var short = (res[1].departments || []).reduce(function (n, d) { return n + (d.defaulterCount || 0); }, 0);
      var num = function (value, label, page, tab, bad) {
        return '<button type="button" class="cx-num' + (bad ? ' is-bad' : '') + '" data-go="' + page + '" data-go-tab="' + tab + '">' +
          '<span class="cx-num-v">' + value + '</span><span class="cx-num-l">' + label + '</span></button>';
      };
      put('ov-nums',
        num(Number(k.totalSessions) || 0, 'Classes today', 'live', '') +
        num(k.presentPct != null ? Number(k.presentPct) + '%' : '—', 'Present today', 'attendance', 'summary') +
        num(short, 'Students short of ' + (Number(res[1].threshold) || 75) + '%', 'attendance', 'shortage'));
    }).catch(function () {
      failed('ov-nums', 'today’s numbers');
    });
  }

  function worstRow(attrs, name, detail, pct, min) {
    return '<button type="button" class="ov-row" ' + attrs + '><span class="ov-row-main"><strong>' + esc(name) + '</strong><span>' + esc(detail) + '</span></span>' +
      '<span class="ov-row-end' + (pct != null && pct < min ? ' is-bad' : '') + '">' + (pct == null ? 'Not marked' : Number(pct) + '%') + '</span></button>';
  }

  function loadWorst() {
    var byDept = global.isCtrlPrincipal() && !global.selectedDeptFilter;
    byId('ov-worst-title').textContent = byDept ? 'Departments, lowest attendance first' : 'Classes with the lowest attendance this week';
    if (byDept) {
      get('department-scorecard').then(function (d) {
        var list = (d.departments || []).slice().sort(function (a, b) {
          return (a.todayAttendancePct == null ? 101 : a.todayAttendancePct) - (b.todayAttendancePct == null ? 101 : b.todayAttendancePct);
        }).slice(0, 6);
        put('ov-worst', list.length ? list.map(function (x) {
          return worstRow('data-ov-dept="' + esc(x.deptId) + '"', x.deptName, x.defaulterCount + ' short of attendance, ' + x.pendingApprovals + ' waiting', x.todayAttendancePct, d.threshold);
        }).join('') : '<div class="cx-empty">No departments yet.</div>');
      }).catch(function () { failed('ov-worst', 'the departments'); });
      return;
    }
    get('attendance/overview?range=weekly').then(function (d) {
      var list = d.lowestRankings || [];
      put('ov-worst', list.length ? list.map(function (c) {
        return worstRow(c.classId ? 'data-ov-class="' + esc(String(c.classId)) + '"' : 'data-go="attendance" data-go-tab="summary"', c.name, c.held + (c.held === 1 ? ' period marked' : ' periods marked'), c.pct, d.threshold || 75);
      }).join('') : '<div class="cx-empty">No attendance marked this week.</div>');
    }).catch(function () { failed('ov-worst', 'the classes'); });
  }

  function loadComing() {
    Promise.all([get('timetable-overview'), get('delegation-overview')]).then(function (res) {
      var rows = (res[0].commits || []).filter(function (c) { return c.goLiveAt || c.effectiveDateKey; }).map(function (c) {
        return { at: c.goLiveAt || c.effectiveDateKey, title: 'Timetable goes live: ' + (c.classPreview || c.workspaceName || c.message),
          sub: c.isPendingApproval ? 'Not approved yet' : 'Approved', href: '/timetable/approvals' };
      }).concat((res[1].delegations || []).filter(function (d) { return d.to; }).map(function (d) {
        return { at: d.to, title: d.holderName + ' stops acting as ' + (d.role === 'hod' ? 'HOD, ' + d.key : d.role), sub: 'Since ' + shortDate(d.from), page: 'department', tab: 'delegations' };
      })).filter(function (r) { return new Date(r.at).getTime() > Date.now() - 86400000; })
        .sort(function (a, b) { return new Date(a.at) - new Date(b.at); }).slice(0, 5);
      put('ov-coming', rows.length ? rows.map(function (r) {
        if (r.href) {
          return '<a class="ov-row" href="' + esc(r.href) + '"><span class="ov-row-main"><strong>' + esc(r.title) + '</strong><span>' + esc(r.sub) + '</span></span>' +
            '<span class="ov-row-end">' + esc(shortDate(r.at)) + '</span></a>';
        }
        return '<button type="button" class="ov-row" data-go="' + r.page + '" data-go-tab="' + r.tab + '"><span class="ov-row-main"><strong>' + esc(r.title) + '</strong><span>' + esc(r.sub) + '</span></span>' +
          '<span class="ov-row-end">' + esc(shortDate(r.at)) + '</span></button>';
      }).join('') : '<div class="cx-empty">Nothing is scheduled.</div>');
    }).catch(function () { failed('ov-coming', 'what is coming up'); });
  }

  // ── Attendance: Shortage has two lists ──
  function showShortage(view) {
    _shortView = view === 'exam' ? 'exam' : 'list';
    document.querySelectorAll('[data-short]').forEach(function (b) { b.classList.toggle('act', b.getAttribute('data-short') === _shortView); });
    document.querySelectorAll('[data-short-view]').forEach(function (v) { v.style.display = v.getAttribute('data-short-view') === _shortView ? '' : 'none'; });
  }

  function loadShortage() {
    showShortage(_shortView);
    if (_shortView === 'exam') global.loadExamEligibility();
    else global.loadDefaultersData();
  }

  // ── Departments (Principal) ──
  function loadHods() {
    if (global.CtrlSkeleton) global.CtrlSkeleton.tableRows('hod-matrix-tbody', 5, 5);
    get('dashboard').then(function (d) {
      if ((d.hodMatrix || []).length) global.renderHodMatrix(d.hodMatrix);
      else put('hod-matrix-tbody', '<tr><td colspan="5" class="text-center">No departments yet.</td></tr>');
    }).catch(function () { put('hod-matrix-tbody', '<tr><td colspan="5" class="text-center">Couldn’t load the HODs. Open the tab again to retry.</td></tr>'); });
  }

  // ── Staff panel: same right-hand panel as classes ──
  function openTeacher(trackId) {
    var t = global.staffMember(trackId);
    if (!t) {
      return global.loadStaffDirectory().then(function () { if (global.staffMember(trackId)) openTeacher(trackId); });
    }
    var lim = global.staffLimits(t);
    var load = global.staffWorkload(t);
    var lb = t.leaveBalance || {};
    var pair = function (label, value) { return '<div><dt>' + label + '</dt><dd>' + esc(String(value == null || value === '' ? '—' : value)) + '</dd></div>'; };
    byId('staff-panel-title').textContent = t.fullName || 'Staff member';
    byId('staff-panel-sub').textContent = [t.designation, (t.deptCode && t.deptCode !== '—') ? t.deptCode : t.department].filter(Boolean).join(', ');
    put('staff-panel-body',
      '<h3>Details</h3><dl class="cx-dl">' + pair('Employee no.', t.employeeNo) + pair('Email', t.email) + pair('Roles', global.staffRoles(t).join(', ')) +
        pair('Periods marked today', Number(t.todayPeriodsMarked) || 0) + '</dl>' +
      (t.leaveBalance ? '<h3>Workload' + (t.hasWorkloadOverride ? ' <span class="cx-tag">Own limit</span>' : '') + '</h3><dl class="cx-dl">' +
        pair('Hours a week now', load.text + (load.note ? ' (' + load.note.toLowerCase() + ')' : '')) + pair('Hours a week allowed', lim.min + ' to ' + lim.max) + pair('Hours a day, at most', lim.day) + '</dl>' +
      '<h3>Leave this year' + (t.hasLeaveOverride ? ' <span class="cx-tag">Edited</span>' : '') + '</h3><dl class="cx-dl">' +
        pair('Total for the year', lb.annualLeaveQuota) + pair('Taken', lb.takenDays) + (lb.waitingDays ? pair('Waiting for approval', lb.waitingDays) : '') +
        pair('Left', lb.remainingLeaves) + pair('Casual left', lb.casualLeave || 0) +
        pair('Medical left', lb.medicalLeave || 0) + pair('Earned left', lb.earnedLeave || 0) + '</dl>' : ''));
    put('staff-panel-acts', t.leaveBalance && global.CtrlAccess.can('editStaffLimits') ? '<button type="button" class="btn btn-pri" data-staff-edit="' + esc(t.trackId) + '">Edit limits</button>' : '');
        global.openModal('staff-panel');
    return Promise.resolve();
  }

  function openStudentRow(row) {
    var id = row.getAttribute('data-student');
    if (id) global.openStudentRecordModal(id);
  }

  // The card of the coming semester: days left, and for each class what is still missing.
  var ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
  function nextClass(c) {
    var ready = !c.problems.length;
    var chosen = [c.hallNo ? 'Hall ' + c.hallNo : '', c.reps ? c.reps + (c.reps === 1 ? ' class rep' : ' class reps') : ''].filter(Boolean).join(', ');
    return '<li><b>' + esc(c.name) + '</b><span>' + (ready ? '<em class="is-ok">Ready</em>' : c.problems.map(function (p) { return '<em class="is-bad">' + esc(p.message) + '</em>'; }).join('')) +
      c.warnings.map(function (w) { return '<em>' + esc(w) + '</em>'; }).join('') + (chosen ? '<em>' + esc(chosen) + '</em>' : '') + '</span>' +
      '<button type="button" class="btn btn-sec" data-next-plan="' + esc(c.classId) + '" aria-label="Hall and reps of ' + esc(c.name) + '">Hall and reps</button></li>';
  }
  function nextBatch(b, all) {
    var ready = b.classes.filter(function (c) { return !c.problems.length; }).length;
    var line = b.blocked ? 'The change did not run. Attendance is refused until it does.'
      : !b.booked ? 'The date is planned, the change is not booked yet.'
        : b.closesAt ? 'Muster closes on ' + new Date(b.closesAt).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }) + '.' : '';
    var days = b.daysLeft === 0 ? 'today' : b.daysLeft + (b.daysLeft === 1 ? ' day left' : ' days left');
    var lines = b.classes.slice().sort(function (x, y) { return y.problems.length - x.problems.length; }).map(nextClass).join('');
    return '<div class="ov-next-batch"><h3>' + esc(b.batch) + ' to semester ' + ROMAN[b.semester] + '<small>' + esc(shortDate(b.startDate)) + ', ' + days + '</small></h3>' +
      '<p class="' + (b.blocked ? 'is-bad' : '') + '">' + ready + ' of ' + b.classes.length + (b.classes.length === 1 ? ' class' : ' classes') + ' ready. ' + esc(line) + (all && ready < b.classes.length ? ' <a class="cx-link" href="/timetable/workspaces">Open timetable</a>' : '') + '</p>' + (all ? '<ul>' + lines + '</ul>' : '') + '</div>';
  }
  function loadNextSemester() {
    var dept = global.selectedDeptFilter;
    global.apiCall('GET', '/class-terms' + (dept ? '?deptId=' + encodeURIComponent(dept) : '')).then(function (res) {
      var all = !global.isCtrlPrincipal() || Boolean(dept); // for the whole college only the numbers
      byId('ov-next').hidden = !res.data.coming.length;
      put('ov-next-list', res.data.coming.map(function (b) { return nextBatch(b, all); }).join(''));
    }).catch(function () { byId('ov-next').hidden = false; failed('ov-next-list', 'the next semester'); });
  }

  function closeTeacher() { global.closeModal('staff-panel'); }

  // The last sidebar item is "My Department" for an HOD and "Departments" for the Principal.
  function applyRole() {
    var name = global.isCtrlPrincipal() ? 'Departments' : 'My Department';
    ['department-title', 'sb-department-label'].forEach(function (id) { var el = byId(id); if (el) el.textContent = name; });
  }

  // ── Events ──
  document.addEventListener('click', function (e) {
    var hit = function (sel) { return e.target.closest(sel); };
    var menu = hit('details.cx-more');
    document.querySelectorAll('details.cx-more[open]').forEach(function (d) {
      if (d !== menu || hit('.cx-mi')) d.open = false;
    });

    var el;
    if ((el = hit('.cx-tab[data-tab]'))) global.nav(el.closest('.ctrl-page').id.slice(3), el.getAttribute('data-tab'));
    else if ((el = hit('[data-short]'))) { showShortage(el.getAttribute('data-short')); loadShortage(); }
    else if ((el = hit('[data-ov-item]'))) { global._selectedInboxId = el.getAttribute('data-ov-item'); global.nav('inbox'); }
    else if (hit('[data-ov-open-inbox]')) global.nav('inbox');
    else if (hit('[data-ov-retry]')) loadOverview();
    else if ((el = hit('[data-next-plan]'))) global.MusterClassPlan.open(el.getAttribute('data-next-plan'), { onSaved: loadNextSemester });
    else if ((el = hit('[data-ov-class]'))) global.openClassDrawer(el.getAttribute('data-ov-class'));
    else if ((el = hit('[data-ov-dept]'))) {
      var select = byId('global-dept-select');
      select.value = el.getAttribute('data-ov-dept');
      global.onGlobalDeptChange(select.value);
    }
    else if ((el = hit('[data-go]'))) global.nav(el.getAttribute('data-go'), el.getAttribute('data-go-tab') || undefined);
    // A click anywhere on a student's row opens their record, except on the row's own buttons and boxes.
    else if ((el = hit('[data-student]')) && !hit('button, a, input, select, label')) openStudentRow(el);
    else if ((el = hit('[data-staff-open]'))) openTeacher(el.getAttribute('data-staff-open'));
    else if ((el = hit('[data-staff-edit]'))) { closeTeacher(); global.openTeacherMgmtModal(el.getAttribute('data-staff-edit')); }
    else if (hit('#staff-panel-close')) closeTeacher();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      document.querySelectorAll('details.cx-more[open]').forEach(function (d) { d.open = false; });
      
    }
    if (e.key === 'Enter' && e.target.matches && e.target.matches('[data-student]')) openStudentRow(e.target);
    // Left and right arrows move between the tabs of a screen.
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && e.target.matches && e.target.matches('.cx-tab')) {
      var tabs = Array.from(e.target.parentElement.querySelectorAll('.cx-tab')).filter(function (t) { return t.offsetParent; });
      var next = tabs[(tabs.indexOf(e.target) + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      next.click();
    }
  });

  document.addEventListener('change', function (e) {
    if (e.target.id === 'rpt-picker') global.switchReportTab(e.target.value);
  });

  global.CtrlScreens = {
    get: get, applyRole: applyRole, loadOverview: loadOverview, refreshOverview: function () { loadNumbers(); global.CtrlDay.refresh(); }, renderWaiting: renderWaiting, showShortage: showShortage,
    loadShortage: loadShortage, loadHods: loadHods, openTeacher: openTeacher
  };
})(window);
