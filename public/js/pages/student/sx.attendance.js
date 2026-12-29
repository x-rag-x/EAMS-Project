/**
 * public/js/pages/student/sx.attendance.js
 * Attendance page: four tiles, GitHub-style graph of the academic year (up to today, never beyond),
 * streaks, and month-by-month cards. One response (GET /api/student/attendance/summary) feeds everything,
 * so the tiles, the graph and the months always agree.
 */
(function () {
  'use strict';
  var SX = window.StudentSx;
  var esc = SX.esc;
  var root = null, data = null, loadError = '', inflight = false;
  var DOW_LABELS = ['', 'Mon', '', 'Wed', '', 'Fri', ''];

  var I = function (d, w) { return '<svg width="' + (w || 22) + '" height="' + (w || 22) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; };
  var ICON = {
    ok: I('<circle cx="12" cy="12" r="9"></circle><path d="M8 12l3 3 5-6"></path>'),
    no: I('<circle cx="12" cy="12" r="9"></circle><path d="M15 9l-6 6M9 9l6 6"></path>'),
    hour: I('<path d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9"></path>'),
    grid: I('<rect x="3" y="3" width="4.5" height="4.5" rx="1"></rect><rect x="9.75" y="3" width="4.5" height="4.5" rx="1"></rect><rect x="16.5" y="3" width="4.5" height="4.5" rx="1"></rect><rect x="3" y="9.75" width="4.5" height="4.5" rx="1"></rect><rect x="9.75" y="9.75" width="4.5" height="4.5" rx="1"></rect><rect x="16.5" y="9.75" width="4.5" height="4.5" rx="1"></rect><rect x="3" y="16.5" width="4.5" height="4.5" rx="1"></rect><rect x="9.75" y="16.5" width="4.5" height="4.5" rx="1"></rect>', 20),
    flame: I('<path d="M12 3c1 3 5 5.5 5 10a5 5 0 0 1-10 0c0-2.5 1.5-4 2.5-5 0 1.8.8 3 2 3 0-3-1-5.5.5-8z"></path>', 16),
    cup: I('<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3"></path>', 16)
  };

  function pad(n) { return ('0' + n).slice(-2); }
  function ymd(ms) { var d = new Date(ms); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function msOf(s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); return Date.UTC(+m[1], +m[2] - 1, +m[3]); }

  function cls(d) {
    var base = d.k === 'none' ? 'n' : d.k === 'absent' ? 'ab' : d.k === 'present' ? 'l' + d.level : d.k === 'od' ? 'od' : d.k === 'leave' ? 'lv' : 'n';
    return base + (d.today ? ' td' : '');
  }
  function tip(d) { return d.label + ' — ' + d.text; }
  function infoOf(d) {
    var text = d.today ? String(d.text).replace(/^Today · /, '') : d.text;
    return { cls: cls(d), date: (d.today ? 'Today · ' : '') + d.label, text: text };
  }

  /** The periods alone do not give the percentage when it was corrected, so say it. */
  function corrected(t) {
    return t.correction ? ' · includes a correction of ' + (t.correction > 0 ? '+' : '−') + esc(Math.abs(t.correction)) + '%' : '';
  }
  /** What the numbers cover: Sem IV, or AY 2026–27 while the batch has no semester dates. */
  function span(ay) { return (ay.semester ? '' : 'AY ') + esc(ay.label); }
  function tiles(t, cfg, ay) {
    var min = cfg.minAttendance;
    var none = t.total === 0;
    var ok = t.eligible !== false;
    var status = none ? '<b class="okt">No classes yet</b>' : ok ? '<b class="okt">Eligible for exams</b>' : '<b class="lot">Below the minimum</b>';
    var last;
    if (ok) last = '<div><small>Safe to miss</small><b>' + esc(t.canMiss) + ' periods</b><p>About ' + esc(t.canMissDays) + ' days and stay at ' + esc(min) + '%</p></div>';
    else if (t.need == null) last = '<div><small>Classes needed</small><b>—</b><p>The minimum cannot be reached again this ' + (ay.semester ? 'semester' : 'year') + '</p></div>';
    else last = '<div><small>Classes needed</small><b>' + esc(t.need) + ' periods</b><p>Attend about ' + esc(t.needDays) + ' days in a row to reach ' + esc(min) + '%</p></div>';
    return '<div class="stg">' +
      '<div class="tile hero"><div class="ringw" style="--p:' + (t.pct == null ? 0 : esc(t.pct)) + '"><span>' + (t.pct == null ? '—' : esc(t.pct) + '%') + '</span></div><div><small>Overall attendance</small>' + status + '<p>' + span(ay) + ' · minimum ' + esc(min) + '%' + corrected(t) + '</p></div></div>' +
      '<div class="tile"><i class="ti">' + ICON.ok + '</i><div><small>Periods attended</small><b>' + esc(t.present) + ' / ' + esc(t.total) + '</b><p>' + esc(SX.plural(t.classDays, 'class day')) + ' so far</p></div></div>' +
      '<div class="tile"><i class="ti rd">' + ICON.no + '</i><div><small>Absent</small><b>' + esc(t.absent) + ' periods</b><p>' + esc(SX.plural(t.absentDays, 'full day')) + ' missed</p></div></div>' +
      '<div class="tile"><i class="ti am">' + ICON.hour + '</i>' + last + '</div></div>';
  }

  function graph(d) {
    var days = d.days, byDate = {};
    days.forEach(function (x) { byDate[x.d] = x; });
    if (!days.length) return SX.emptyState('No days to show yet', d.academicYear.semester ? 'The semester starts today.' : 'The academic year has not started.');
    var first = msOf(days[0].d), last = msOf(days[days.length - 1].d);
    var wk = first - new Date(first).getUTCDay() * 86400000; // Sunday on or before the first day
    var months = '', cells = '';
    for (var w = wk; w <= last; w += 7 * 86400000) {
      var label = '';
      for (var i = 0; i < 7; i++) {
        var ms = w + i * 86400000, key = ymd(ms), day = byDate[key];
        if (day) {
          if (new Date(ms).getUTCDate() === 1) label = SX.MON3[new Date(ms).getUTCMonth()];
          var c = cls(day), text = tip(day);
          if (day.ref) {
            var href = '#requests/' + (day.ref.type === 'od' ? 'od' : 'leave') + '/' + encodeURIComponent(day.ref.requestId);
            cells += '<a class="c ' + c + '" href="' + esc(href) + '" data-d="' + key + '" title="' + esc(text) + '" aria-label="' + esc(text) + '"></a>';
          } else if (day.today) {
            cells += '<a class="c ' + c + '" href="#dashboard" data-d="' + key + '" title="' + esc(text) + '" aria-label="' + esc(text) + '"></a>';
          } else {
            cells += '<span class="c ' + c + '" data-d="' + key + '" title="' + esc(text) + '" role="img" aria-label="' + esc(text) + '"></span>';
          }
        } else {
          cells += '<span class="c x" aria-hidden="true"></span>';
        }
      }
      months += '<span>' + esc(label) + '</span>';
    }
    return '<div class="hmw" id="sx-hmw"><div class="hm" role="group" aria-label="Attendance graph for ' + (d.academicYear.semester ? '' : 'academic year ') + esc(d.academicYear.label) + ': ' + (d.tiles.pct == null ? 'no classes counted' : esc(Math.round(d.tiles.pct)) + '% overall, ' + esc(d.tiles.present) + ' of ' + esc(d.tiles.total) + ' periods attended') + '">' +
      '<div class="mrow" aria-hidden="true">' + months + '</div>' +
      '<div class="hb"><div class="dl" aria-hidden="true">' + DOW_LABELS.map(function (l) { return '<span>' + l + '</span>'; }).join('') + '</div><div class="cells" id="sx-cells">' + cells + '</div></div></div></div>';
  }

  function monthCards(d) {
    var min = d.config.minAttendance;
    return '<div class="mh">Month by month</div><div class="mos">' + d.months.map(function (m) {
      if (m.pct == null) return '<div class="mc na"><small>' + esc(m.name) + '</small><b>—</b><span class="bar"><span style="width:0%"></span></span><em>No classes</em></div>';
      return '<div class="mc' + (m.low ? ' lo' : '') + '"><small>' + esc(m.name) + '</small><b>' + esc(m.pct) + '%</b><span class="bar"><span style="width:' + esc(m.pct) + '%"></span></span><em>' + esc(m.classDays) + (m.classDays === 1 ? ' day' : ' days') + '</em></div>';
    }).join('') + '</div>';
  }

  /** One card for each semester, the running one first. Nothing before the second semester: the page shows the first. */
  function semesterCards(list) {
    if (!list || list.length < 2) return '';
    return '<section class="card sems" aria-labelledby="sem-title"><div class="ch"><i class="ti2">' + ICON.grid + '</i><div><h2 id="sem-title">Semester by semester</h2><p>Each semester has its own percentage</p></div></div><div class="mos">' + list.map(function (s) {
      var note = s.status === 'active' ? 'Running now' : s.status === 'correcting' ? 'Can be corrected until ' + SX.shortDate(s.correctionClosesOn) : 'Final';
      if (s.pct == null) return '<div class="mc na"><small>' + esc(s.label) + '</small><b>—</b><span class="bar"><span style="width:0%"></span></span><em>No classes yet</em></div>';
      return '<div class="mc' + (s.below ? ' lo' : '') + '"><small>' + esc(s.label) + '</small><b>' + esc(s.pct) + '%</b><span class="bar"><span style="width:' + esc(s.pct) + '%"></span></span><em>' + esc(s.present) + ' of ' + esc(s.held) + ' periods</em><em>' + esc(note) + '</em></div>';
    }).join('') + '</div></section>';
  }

  function render() {
    if (!root) return;
    if (SX.phone) { SX.phone.attendance(root, { data: data, error: loadError, cls: cls }); return; } // phone layout: student.mobile.js
    if (!data) { root.innerHTML = loadError ? SX.errorState(loadError, 'retry') : SX.loading('Loading attendance…'); return; }
    var d = data, today = d.days[d.days.length - 1];
    var info = today ? infoOf(today) : { cls: 'n', date: '', text: '' };
    var startLabel = d.academicYear.start ? SX.shortDate(d.academicYear.start) : '';
    root.innerHTML = tiles(d.tiles, d.config, d.academicYear) +
      '<section class="card" aria-labelledby="ag-title"><div class="ch"><i class="ti2">' + ICON.grid + '</i><div><h2 id="ag-title">Attendance graph</h2><p>Every class day this ' + (d.academicYear.semester ? 'semester' : 'academic year') + ' so far · from ' + esc(startLabel) + '</p></div><span class="eng">' + span(d.academicYear) + '</span></div>' +
      '<div class="kp"><span>' + ICON.flame + 'Current streak <b>' + esc(SX.plural(d.streaks.current, 'day')) + '</b></span><span>' + ICON.cup + 'Best streak <b>' + esc(SX.plural(d.streaks.best, 'day')) + '</b></span><span>On-duty <b>' + esc(SX.plural(d.kpis.odDays, 'day')) + '</b></span><span>Approved leave <b>' + esc(SX.plural(d.kpis.leaveDays, 'day')) + '</b></span></div>' +
      graph(d) +
      '<div class="foot"><div class="dt" id="sx-dt" aria-live="polite"><span class="c ' + esc(info.cls) + '"></span><b>' + esc(info.date) + '</b><span>' + esc(info.text) + '</span></div>' +
      '<div class="lg"><span><i class="c n"></i>No class</span><span><i class="c ab"></i>Absent</span><span>Less <span class="sc"><i class="c l1"></i><i class="c l2"></i><i class="c l3"></i><i class="c l4"></i></span> More</span><span><i class="c od"></i>On-duty</span><span><i class="c lv"></i>Leave</span></div></div>' +
      monthCards(d) + '</section>' + semesterCards(d.semesters);
    var hmw = document.getElementById('sx-hmw');
    if (hmw) hmw.scrollLeft = hmw.scrollWidth; // narrow screens: start at today
    bindHover();
  }

  function showInfo(day) {
    var el = document.getElementById('sx-dt'); if (!el) return;
    var i = infoOf(day);
    el.innerHTML = '<span class="c ' + esc(i.cls) + '"></span><b>' + esc(i.date) + '</b><span>' + esc(i.text) + '</span>';
  }
  function bindHover() {
    var cells = document.getElementById('sx-cells'); if (!cells || !data) return;
    var byDate = {}; data.days.forEach(function (x) { byDate[x.d] = x; });
    var todayDay = data.days[data.days.length - 1];
    var over = function (e) { if (e.pointerType !== 'mouse') return; var c = e.target.closest('[data-d]'); if (c && byDate[c.getAttribute('data-d')]) showInfo(byDate[c.getAttribute('data-d')]); };
    cells.addEventListener('pointerover', over);
    cells.addEventListener('pointerleave', function () { if (todayDay) showInfo(todayDay); });
  }

  function load() {
    if (inflight) return Promise.resolve();
    inflight = true;
    return SX.get('/api/student/attendance/summary').then(function (res) { data = res.data; loadError = ''; })
      .catch(function (e) { loadError = e.message || 'Could not load attendance.'; if (!data) data = null; })
      .then(function () { inflight = false; render(); });
  }

  SX.attendance = {
    show: function () {
      root = document.getElementById('sx-attendance-root');
      SX.delegate(root, { retry: function () { data = null; loadError = ''; render(); load(); } });
      render();
      load();
    }
  };
})();
