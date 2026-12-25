/**
 * public/js/pages/controller.day.js
 * Today's timetable dashboard shared by the controller Overview (/hod) and Live Classes -> Now (/hod/live/now).
 * The dashboard itself is timetable.dashboard.js, shared with the Timetable page; this file gives it the data
 * this person may see (GET /api/controller/day-dashboard) and sends its buttons to this page's own screens.
 * Colours: css/controller.day.css (Muster green). Loaded after timetable.dashboard.js and before controller.screens.js.
 */
(function (global) {
  'use strict';

  var MOUNTS = ['ov-day', 'lv-day'];
  var _mountId = 'ov-day';
  var _request = 0;
  var state = {
    env: 'production',
    dashboardDate: '',
    dashboardData: null,
    get view() {
      return (global._activePage === 'overview' || global._activePage === 'live') ? 'dashboard' : '';
    }
  };

  function clearOtherMounts(activeId) {
    MOUNTS.forEach(function (id) {
      if (id === activeId) return;
      var el = document.getElementById(id);
      if (el && el.innerHTML) el.innerHTML = '';
    });
  }

  function resolveMount(mountId) {
    if (mountId && document.getElementById(mountId)) {
      _mountId = mountId;
    } else if (global._activePage === 'live' && document.getElementById('lv-day')) {
      _mountId = 'lv-day';
    } else {
      _mountId = 'ov-day';
    }
    return _mountId;
  }

  // Log entries can hold a code (NUDGE_FACULTY) and raw data; the full entry is in the department's Activity tab
  function inWords(entry) {
    var action = String(entry.action || '');
    if (/^[A-Z0-9_]+$/.test(action)) action = action.charAt(0) + action.slice(1).toLowerCase().replace(/_/g, ' ');
    return Object.assign({}, entry, { action: action, details: /^[{[]/.test(entry.details || '') ? '' : entry.details });
  }

  function fetchDay() {
    var mine = ++_request;
    var qs = ['_t=' + Date.now()];
    if (state.dashboardDate) qs.push('date=' + encodeURIComponent(state.dashboardDate));
    if (global.selectedDeptFilter) qs.push('deptId=' + encodeURIComponent(global.selectedDeptFilter));
    return global.CtrlHttp.request('/api/controller/day-dashboard?' + qs.join('&')).then(function (res) {
      if (mine !== _request) return false; // a newer date or department was asked for
      state.dashboardData = Object.assign({}, res.data, { eventTicker: (res.data.eventTicker || []).map(inWords) });
      return true;
    });
  }

  function draw() {
    var target = document.getElementById(_mountId);
    if (!target) return;
    clearOtherMounts(_mountId);
    target.innerHTML = global.WeftTimetableDashboard.viewHtml();
    global.WeftTimetableDashboard.bind();
  }

  function show() {
    var mountAtStart = _mountId;
    return fetchDay().then(function (fresh) {
      if (fresh && _mountId === mountAtStart) draw();
    }).catch(function (err) {
      if (err && err.name === 'AbortError') return;
      var target = document.getElementById(_mountId);
      if (!target) return;
      var retry = _mountId === 'lv-day'
        ? '<button type="button" class="cx-link" onclick="CtrlDay.load(\'lv-day\')">Try again</button>'
        : '<button type="button" class="cx-link" data-ov-retry>Try again</button>';
      target.innerHTML = '<div class="card cx-card"><div class="cx-empty">Couldn’t load today’s classes. ' + retry + '</div></div>';
    });
  }

  // Opening Overview or Live Classes -> Now always starts at today
  function load(mountId) {
    var id = resolveMount(mountId);
    var target = document.getElementById(id);
    if (!target) return Promise.resolve();
    state.dashboardDate = '';
    clearOtherMounts(id);
    if (!target.querySelector('#wf-page')) {
      target.innerHTML = (global.WeftTimetableDashboard && typeof global.WeftTimetableDashboard.skeletonHtml === 'function')
        ? global.WeftTimetableDashboard.skeletonHtml()
        : '';
    }
    return show();
  }

  function refresh(mountId) {
    var id = resolveMount(mountId);
    var target = document.getElementById(id);
    if (!target) return Promise.resolve();
    clearOtherMounts(id);
    if (!target.querySelector('#wf-page')) return show();
    return fetchDay().then(function (fresh) {
      if (fresh && _mountId === id) global.WeftTimetableDashboard.refresh();
    }).catch(function () { /* the next refresh tries again */ });
  }

  function go(page, tab) { return function () { global.nav(page, tab); }; }

  function toLiveCards() {
    if (global._activePage === 'live') {
      var hd = document.getElementById('lv-sessions-hd');
      if (hd) { hd.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    }
    global.nav('live');
  }

  function openRoom(d) {
    var rooms = (state.dashboardData || {}).roomsMap || {};
    var used = (rooms.occupiedNow || []).find(function (r) { return r.hallNo === d.r; });
    var closed = (rooms.maintenance || []).find(function (r) { return r.hallNo === d.r; });
    if (used) {
      dbToast(d.r + ': ' + [used.className, used.subject, used.teacher].filter(Boolean).join(', '), 'info');
    } else if (closed) {
      dbToast(d.r + ' is closed: ' + closed.statusReason, 'info');
    } else {
      dbToast(d.r + ' is free right now', 'info');
    }
  }

  global.dashFormatHeaderDate = function (iso) {
    return new Date((iso || global.todayIST()) + 'T00:00:00+05:30').toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', weekday: 'long', month: 'long', day: 'numeric' });
  };

  global.WeftTimetableBridge = {
    state: state,
    todayIST: global.todayIST,
    reloadCockpit: show,
    host: {
      shortcuts: false,
      freeLabel: 'See free rooms',
      tiles: [
        { act: 'cover', icon: 'user-x', title: 'Cover a period', sub: 'Assign a substitute' },
        { act: 'free', icon: 'search', title: 'Free rooms', sub: 'Open right now' },
        { act: 'inbox', icon: 'inbox', title: 'Inbox', sub: 'Requests to decide' },
        { act: 'timetables', icon: 'check-circle', title: 'Timetables', sub: 'Changes to approve' },
        { act: 'summary', icon: 'copy', title: 'Copy summary', sub: 'Today at a glance' },
        { act: 'classes', icon: 'calendar', title: 'Class view', sub: 'Every class today' }
      ],
      actions: {
        cover: toLiveCards,
        assign: toLiveCards,
        'move-room': toLiveCards,
        classes: toLiveCards,
        inbox: go('inbox'),
        timetables: function () { global.location.href = '/timetable/approvals'; },
        notifs: go('department', 'activity'),
        free: function () { global.WeftTimetableDashboard.showRooms(); },
        room: openRoom,
        class: function (d) { global.openClassDrawer(d.c); },
        slot: function (d) { global.openClassDrawer(d.k.split('-')[0]); }
      },
      nudge: function (alert) {
        if (!alert.sessionId) return Promise.reject(new Error('This class has no session today'));
        return global.CtrlHttp.request('/api/controller/sessions/' + encodeURIComponent(alert.sessionId) + '/nudge', { method: 'POST' });
      }
    }
  };

  global.CtrlDay = { load: load, refresh: refresh };
})(window);
