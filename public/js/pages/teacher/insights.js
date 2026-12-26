/**
 * public/js/pages/teacher/insights.js
 * My Classes -> Attendance Insights (/teacher/classes/insights): which students need the teacher, and where attendance slips.
 * Data: GET /api/attendance/insights (the server does all the counting). Styles: css/teacher.insights.css.
 * teacher.page.js calls TeacherInsights.open / refresh / exportRows; this file loads before it.
 */
(function (global) {
  'use strict';

  var esc = function (v) { return global.escapeHtml(v == null ? '' : String(v)); };
  var byId = function (id) { return document.getElementById(id); };
  var icon = function (name, size) { return '<re-icon icon="' + name + '" size="' + (size || 16) + '"></re-icon>'; };

  var CHEVRON = '<i class="ai-chev" aria-hidden="true"></i>'; // the shared icon set draws an arrow for chevron-down

  var RANGES = [7, 30, 90];
  var FIRST_ROWS = 8;
  var STRIP = 10;
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MARKS = { present: 'Present', absent: 'Absent', od: 'On duty', leave: 'Leave' };
  var METHODS = { 'Manual': 'Roll call', 'QuickPass Code': 'Quick Pass', 'Live QR': 'Scan Live', 'Rep Share': 'Rep Share', 'Admin Edit': 'Edited by admin', 'Unknown (legacy)': 'Not recorded' };

  var view = { range: 30, from: '', to: '', list: 'all', allRows: false, opened: '' };
  var data = null;      // the last answer
  var failure = null;   // the error of the last request
  var request = 0;      // a late answer to an older request is dropped
  var asking = '';      // the question still waiting for its answer
  var toolsNow = '';    // the filter row as drawn, so an unchanged one keeps its focus
  var chartWidth = 0;

  // ── Dates ──
  function today() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); }
  function addDays(ymd, n) { return new Date(Date.parse(ymd + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); }
  function say(ymd, opts) { return new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-GB', Object.assign({ timeZone: 'UTC' }, opts)); }
  function shortDay(ymd) { return say(ymd, { day: 'numeric', month: 'short' }); }
  function longDay(ymd) { return say(ymd, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', ''); }
  function span(from, to) { return from === to ? longDay(from) : shortDay(from) + ' to ' + shortDay(to); }
  function dates() {
    if (view.range === 'custom') return { from: view.from, to: view.to };
    return { from: addDays(today(), 1 - view.range), to: today() };
  }

  // ── Words ──
  function many(n, one, more) { return n.toLocaleString('en-IN') + ' ' + (n === 1 ? one : more || one + 's'); }
  function level(pct) { // the same four levels as the class board on the HOD page
    if (pct < data.lowest) return 'bad';
    if (pct < data.minimum) return 'low';
    return pct < data.minimum + Math.round((100 - data.minimum) * 0.4) ? 'ok' : 'good';
  }
  function change(pct, before, words) {
    if (pct === null || before === null) return '';
    var d = pct - before;
    var text = d === 0 ? 'No change' : (d > 0 ? 'Up ' : 'Down ') + (words ? many(Math.abs(d), 'point') : Math.abs(d));
    return '<span class="ai-change ' + (d > 0 ? 'is-up' : d < 0 ? 'is-down' : '') + '">' + text + '</span>' + (words ? ' ' + words : '');
  }

  // ── Filters. Class and Subject are shared with the other My Classes tabs, so a choice made there holds here too. ──
  function options(sharedId) { var s = byId(sharedId); return s ? s.innerHTML : ''; }
  function chosen(sharedId) { var s = byId(sharedId); return s ? s.value : ''; }
  function choose(sharedId, value) { var s = byId(sharedId); if (s) s.value = value; return !!s && s.value === value; }

  function toolsHtml() {
    var custom = view.range === 'custom';
    return '<div class="ai-seg" role="group" aria-label="Time range">' +
      RANGES.map(function (n) { return '<button type="button" data-ai="range" data-value="' + n + '" aria-pressed="' + (view.range === n) + '">' + n + ' days</button>'; }).join('') +
      '<button type="button" data-ai="range" data-value="custom" aria-pressed="' + custom + '">Custom</button></div>' +
      '<div class="ai-dates"' + (custom ? '' : ' hidden') + '>' +
        '<label>From <input type="date" data-ai-date="from" max="' + today() + '" value="' + esc(view.from) + '"></label>' +
        '<label>To <input type="date" data-ai-date="to" max="' + today() + '" value="' + esc(view.to) + '"></label></div>' +
      '<label class="ai-pick"><span class="ai-sr">Class</span><select data-ai-pick="mc-filter-class">' + options('mc-filter-class') + '</select>' + CHEVRON + '</label>' +
      '<label class="ai-pick"><span class="ai-sr">Subject</span><select data-ai-pick="mc-filter-subject">' + options('mc-filter-subject') + '</select>' + CHEVRON + '</label>' +
      (chosen('mc-filter-class') || chosen('mc-filter-subject') ? '<button type="button" class="ai-link" data-ai="clear">Show all classes</button>' : '');
  }

  // ── The answer in one line ──
  function leadHtml() {
    var s = data.summary;
    var before = data.days === 1 ? 'the day before' : 'the ' + data.days + ' days before';
    var fact = function (n, words) { return '<li><b>' + n.toLocaleString('en-IN') + '</b><span>' + words + '</span></li>'; };
    return '<section class="ai-card ai-lead" aria-label="Summary">' +
      '<div class="ai-hero is-' + level(s.pct) + '"><b>' + s.pct + '%</b><p><strong>attendance, ' + span(data.from, data.to) + '</strong>' +
        (s.previousPct === null ? 'No classes ' + (data.days === 1 ? '' : 'in ') + before + ' to compare with' : change(s.pct, s.previousPct, 'from ' + before)) + '</p></div>' +
      '<ul>' + fact(s.classesTaken, s.classesTaken === 1 ? 'class taken' : 'classes taken') + fact(s.below, (s.below === 1 ? 'student' : 'students') + ' below ' + data.minimum + '%') +
        fact(s.missedInRow, 'missed ' + data.missedFrom + ' or more in a row') + '</ul></section>';
  }

  // ── Students to follow up ──
  function listed() {
    return data.followUps.filter(function (f) { return view.list === 'below' ? f.below : view.list === 'missed' ? f.missedInRow >= data.missedFrom : true; });
  }
  function periodsText(m) { return (m.periods.length > 1 ? 'periods ' : 'period ') + m.periods.join(' and '); }
  function markText(m) { return longDay(m.date) + ', ' + periodsText(m) + ': ' + MARKS[m.mark]; }
  function stripHtml(recent) {
    // a double period counts as two classes, so it gets two bars
    var shown = recent.reduce(function (all, m) { return all.concat(m.periods.map(function () { return m; })); }, []).slice(-STRIP);
    var said = shown.map(function (m) { return MARKS[m.mark]; }).join(', ');
    return '<span class="ai-strip" role="img" aria-label="Recent classes, oldest first: ' + said + '">' +
      shown.map(function (m) { return '<i class="is-' + m.mark + '" data-tip="' + esc(markText(m)) + '"></i>'; }).join('') + '</span>';
  }
  function neededText(f) {
    if (!f.below) return 'Meets ' + data.minimum + '%';
    return f.needed === null ? 'Cannot reach ' + data.minimum + '% now' : 'Needs ' + many(f.needed, 'more class', 'more classes');
  }
  function studentHtml(f, i) {
    var key = [f.studentId, f.className, f.subjectName].join('|');
    var open = view.opened === key;
    var where = f.className + ' · ' + f.subjectName;
    var detail = !open ? '' : '<div class="ai-detail" id="ai-detail-' + i + '"><p>' +
      'Attended ' + f.present + ' of ' + many(f.total, 'class', 'classes') + '. ' +
      (f.lastAttended ? 'Last attended on ' + longDay(f.lastAttended) + '.' : 'Has not attended in this time.') +
      (f.below && f.needed ? ' Attending the next ' + (f.needed === 1 ? 'class' : f.needed + ' classes') + ' brings this to ' + data.minimum + '%.' : '') + '</p>' +
      '<ol>' + f.recent.slice().reverse().map(function (m) {
        return '<li class="is-' + m.mark + '"><b>' + MARKS[m.mark] + '</b><span>' + longDay(m.date) + '</span><span>' + periodsText(m).replace('p', 'P') + '</span></li>';
      }).join('') + '</ol></div>';
    return '<li class="ai-student' + (open ? ' is-open' : '') + '">' +
      '<button type="button" data-ai="student" data-value="' + esc(key) + '" aria-expanded="' + open + '"' + (open ? ' aria-controls="ai-detail-' + i + '"' : '') + '>' +
        '<span class="ai-who"><span><b title="' + esc(f.name) + '">' + esc(f.name) + '</b><em>' + esc(f.regNo) + '</em></span><small title="' + esc(where) + '">' + esc(where) + '</small></span>' +
        '<span class="ai-missed">' + (f.missedInRow >= data.missedFrom ? 'Missed last ' + f.missedInRow : '') + '</span>' +
        stripHtml(f.recent) +
        '<span class="ai-pct"><b>' + f.pct + '%</b><small>' + neededText(f) + '</small></span>' +
        CHEVRON +
      '</button>' + detail + '</li>';
  }
  function studentsHtml() {
    var rows = listed();
    var shown = view.allRows ? rows : rows.slice(0, FIRST_ROWS);
    var tab = function (key, words) { return '<button type="button" data-ai="list" data-value="' + key + '" aria-pressed="' + (view.list === key) + '">' + words + '</button>'; };
    var body = !data.followUps.length
      ? '<div class="ai-calm">' + icon('check-circle', 22) + '<div><b>Nobody needs a follow-up</b><p>Everyone is at ' + data.minimum + '% or above, and nobody missed ' + data.missedFrom + ' classes in a row.</p></div></div>'
      : !rows.length ? '<div class="ai-calm"><div><b>Nobody here</b><p>' + (view.list === 'below' ? 'Everyone is at ' + data.minimum + '% or above.' : 'Nobody missed ' + data.missedFrom + ' classes in a row.') + '</p></div></div>'
        : '<ul class="ai-students">' + shown.map(studentHtml).join('') + '</ul>' +
          '<div class="ai-foot"><span class="ai-key"><i class="is-present"></i>Present<i class="is-absent"></i>Absent<i class="is-leave"></i>Leave or on duty<em>Newest on the right</em></span>' +
          (rows.length > FIRST_ROWS ? '<button type="button" class="ai-link" data-ai="more">' + (view.allRows ? 'Show fewer' : 'Show all ' + rows.length) + '</button>' : '') + '</div>';
    return '<section class="ai-card" aria-labelledby="ai-h-students"><header><h3 id="ai-h-students">Students to follow up</h3>' +
      (data.followUps.length ? '<div class="ai-seg is-small" role="group" aria-label="Which students">' + tab('all', 'All') + tab('below', 'Below ' + data.minimum + '%') + tab('missed', 'Missed in a row') + '</div>' : '') +
      '</header>' + body + '</section>';
  }

  // ── Trend: one line with gaps where no class was held, and the minimum as a dashed line ──
  function trendHtml() {
    var weekly = data.days > 14;
    return '<section class="ai-card" aria-labelledby="ai-h-trend"><header><h3 id="ai-h-trend">Attendance by ' + (weekly ? 'week' : 'day') + '</h3></header>' +
      '<div class="ai-chart" id="ai-chart" tabindex="0" role="img" aria-label="' + esc(data.trend.filter(function (t) { return t.pct !== null; })
        .map(function (t) { return span(t.from, t.to) + ': ' + t.pct + '%'; }).join('. ')) + '"></div></section>';
  }
  function drawTrend() {
    var box = byId('ai-chart');
    if (!box || !box.clientWidth) return;
    chartWidth = box.clientWidth;
    var W = chartWidth, H = 176, L = 36, R = 42, T = 14, B = 26;
    var points = data.trend;
    var held = points.filter(function (p) { return p.pct !== null; });
    var low = Math.max(0, Math.floor((Math.min.apply(null, held.map(function (p) { return p.pct; }).concat(data.minimum)) - 6) / 10) * 10);
    var step = 100 - low > 40 ? 20 : 10;
    var x = function (i) { return points.length === 1 ? (L + W - R) / 2 : L + i * (W - L - R) / (points.length - 1); };
    var y = function (pct) { return T + (100 - pct) * (H - T - B) / (100 - low); };
    var svg = '';
    for (var v = 100; v >= low; v -= step) svg += '<line class="grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '"/><text x="' + (L - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + v + '</text>';
    var every = Math.ceil(points.length / Math.max(2, Math.floor((W - L - R) / 58)));
    points.forEach(function (p, i) { if (i % every === 0) svg += '<text x="' + x(i) + '" y="' + (H - 6) + '" text-anchor="middle">' + shortDay(p.from) + '</text>'; });
    svg += '<line class="min" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(data.minimum) + '" y2="' + y(data.minimum) + '"/>';
    var runs = [], run = null;
    points.forEach(function (p, i) { if (p.pct === null) { run = null; return; } if (!run) runs.push(run = []); run.push([x(i), y(p.pct)]); });
    runs.forEach(function (r) {
      var line = 'M' + r.map(function (c) { return c[0].toFixed(1) + ' ' + c[1].toFixed(1); }).join('L');
      if (r.length > 1) svg += '<path class="area" d="' + line + 'L' + r[r.length - 1][0].toFixed(1) + ' ' + (H - B) + 'L' + r[0][0].toFixed(1) + ' ' + (H - B) + 'Z"/><path class="line" d="' + line + '"/>';
      else svg += '<circle class="dot" cx="' + r[0][0] + '" cy="' + r[0][1] + '" r="4"/>';
    });
    var last = points.map(function (p) { return p.pct !== null; }).lastIndexOf(true);
    svg += '<circle class="dot" cx="' + x(last) + '" cy="' + y(points[last].pct) + '" r="4.5"/><text class="end" x="' + (x(last) + 10) + '" y="' + (y(points[last].pct) + 4) + '">' + points[last].pct + '%</text>';
    svg += '<g class="hover" hidden><line y1="' + T + '" y2="' + (H - B) + '"/><circle r="5"/></g>';
    box.innerHTML = '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true">' + svg + '</svg>' +
      '<p class="ai-min"><i></i>Minimum ' + data.minimum + '%</p>';

    var hover = box.querySelector('.hover');
    var at = -1;
    var show = function (i) {
      at = Math.max(0, Math.min(points.length - 1, i));
      var p = points[at];
      hover.removeAttribute('hidden');
      hover.firstChild.setAttribute('x1', x(at)); hover.firstChild.setAttribute('x2', x(at));
      hover.lastChild.setAttribute('cx', x(at)); hover.lastChild.setAttribute('cy', p.pct === null ? -20 : y(p.pct));
      var r = box.getBoundingClientRect();
      tip(p.pct === null ? 'No classes' : p.pct + '%', span(p.from, p.to) + (p.pct === null ? '' : ' · ' + many(p.classes, 'class', 'classes')), r.left + x(at), r.top + (p.pct === null ? T : y(p.pct)) - 12);
    };
    var hide = function () { at = -1; hover.setAttribute('hidden', ''); tip(); };
    box.onpointermove = function (e) {
      var px = e.clientX - box.getBoundingClientRect().left;
      show(points.length === 1 ? 0 : Math.round((px - L) / ((W - L - R) / (points.length - 1))));
    };
    box.onpointerleave = hide;
    box.onblur = hide;
    box.onkeydown = function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      show(at < 0 ? last : at + (e.key === 'ArrowRight' ? 1 : -1));
    };
  }

  // ── Weekday and period ──
  function gridHtml() {
    var cells = {}, days = {}, top = 0, lowest = null;
    data.grid.forEach(function (c) {
      cells[c.day + '|' + c.period] = c; days[c.day] = true; top = Math.max(top, c.period);
      if (c.pct !== null && (!lowest || c.pct < lowest.pct)) lowest = c;
    });
    var periods = Array.from({ length: top }, function (_, i) { return i + 1; });
    var rows = [1, 2, 3, 4, 5, 6, 0].filter(function (d) { return days[d]; });
    return '<section class="ai-card" aria-labelledby="ai-h-grid"><header><h3 id="ai-h-grid">Attendance by day and period</h3></header>' +
      '<table class="ai-grid"><thead><tr><td></td>' + periods.map(function (p) { return '<th scope="col" aria-label="Period ' + p + '">' + p + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (d) {
        return '<tr><th scope="row" aria-label="' + DAYS[d] + '">' + DAYS[d].slice(0, 3) + '</th>' + periods.map(function (p) {
          var c = cells[d + '|' + p];
          if (!c || c.pct === null) return '<td><span class="ai-cell"></span></td>';
          return '<td><span class="ai-cell is-' + level(c.pct) + '" data-tip="' + c.pct + '%" data-tip-more="' + DAYS[d] + ', period ' + p + ' · ' + many(c.classes, 'class', 'classes') + '">' + c.pct + '</span></td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table>' +
      (lowest && data.grid.length > 1 ? '<p class="ai-note">Lowest on ' + DAYS[lowest.day] + ' in period ' + lowest.period + ', at ' + lowest.pct + '%.</p>' : '') + '</section>';
  }

  // ── Classes and subjects, and how attendance was marked ──
  function bar(pct, extra) { return '<span class="ai-bar" style="--w:' + pct + '%"><i></i>' + (extra || '') + '</span>'; }
  function classesHtml() {
    return '<section class="ai-card" aria-labelledby="ai-h-classes"><header><h3 id="ai-h-classes">By class and subject</h3><span class="ai-min"><i></i>Minimum ' + data.minimum + '%</span></header>' +
      '<table class="ai-table"><thead><tr><th scope="col">Class and subject</th><th scope="col" colspan="2">Attendance</th><th scope="col">Change</th><th scope="col">Classes</th><th scope="col">Below ' + data.minimum + '%</th></tr></thead><tbody>' +
      data.classes.map(function (c) {
        return '<tr><th scope="row"><button type="button" data-ai="class" data-value="' + esc(c.className) + '" data-subject="' + esc(c.subjectId) + '"><b>' + esc(c.className) + '</b><small>' + esc(c.subjectName) + '</small></button></th>' +
          '<td class="is-bar">' + (c.pct === null ? '' : bar(c.pct, '<u style="left:' + data.minimum + '%"></u>')) + '</td><td class="is-pct">' + (c.pct === null ? 'No marks' : c.pct + '%') + '</td>' +
          '<td>' + (change(c.pct, c.previousPct) || '<span class="ai-change">No earlier classes</span>') + '</td><td>' + c.classes + '</td><td>' + c.below + '</td></tr>';
      }).join('') + '</tbody></table></section>';
  }
  function methodsHtml() {
    var all = data.summary.classesTaken;
    return '<section class="ai-card" aria-labelledby="ai-h-methods"><header><h3 id="ai-h-methods">How you marked</h3></header><ul class="ai-methods">' +
      data.methods.map(function (m) {
        return '<li><span>' + esc(METHODS[m.method] || m.method) + '</span><b>' + many(m.classes, 'class', 'classes') + '</b>' + bar(Math.round(m.classes / all * 100)) + '</li>';
      }).join('') + '</ul></section>';
  }

  // ── Nothing to show, something wrong, still loading ──
  function emptyHtml() {
    var filtered = chosen('mc-filter-class') || chosen('mc-filter-subject');
    return '<section class="ai-card ai-state">' + icon('calendar', 26) + '<h3>No attendance taken, ' + span(data.from, data.to) + '</h3>' +
      '<p>' + (filtered ? 'Nothing was marked for this class and subject in this time.' : 'This page fills in as soon as you save attendance for a class.') + '</p>' +
      '<div>' + (filtered ? '<button type="button" class="ai-btn" data-ai="clear">Show all classes</button>' : view.range !== 90 ? '<button type="button" class="ai-btn" data-ai="range" data-value="90">Show 90 days</button>' : '') +
      '<button type="button" class="ai-btn is-main" data-ai="take">Take attendance</button></div></section>';
  }
  function errorHtml() {
    var words = !failure.status ? 'Check your connection and try again.' : failure.status >= 500 ? 'Something went wrong on the server. Try again in a moment.' : failure.message;
    if (failure.status === 400) return '<section class="ai-card ai-state" role="alert">' + icon('calendar', 26) + '<h3>Choose other dates</h3><p>' + esc(words) + '.</p></section>';
    return '<section class="ai-card ai-state" role="alert">' + icon('alert-triangle', 26) + '<h3>Attendance insights did not load</h3><p>' + esc(words) + '</p>' +
      '<div><button type="button" class="ai-btn is-main" data-ai="retry">Try again</button></div></section>';
  }
  var loadingHtml = '<div class="ai-skel" aria-hidden="true"><i class="is-lead"></i><div class="ai-cols"><i class="is-tall"></i><div><i></i><i></i></div></div></div><p class="ai-sr" role="status">Loading attendance insights</p>';

  // ── Drawing ──
  function drawBody() {
    var body = byId('ai-body');
    if (!body) return;
    tip();
    if (failure) body.innerHTML = errorHtml();
    else if (!data) body.innerHTML = loadingHtml;
    else if (data.summary.pct === null) body.innerHTML = emptyHtml();
    else {
      body.innerHTML = leadHtml() +
        '<div class="ai-cols"><div id="ai-students">' + studentsHtml() + '</div><div>' + trendHtml() + gridHtml() + '</div></div>' +
        '<div class="ai-cols">' + classesHtml() + methodsHtml() + '</div>';
      drawTrend();
    }
  }
  function drawTools() {
    var tools = byId('ai-tools');
    var html = toolsHtml();
    if (html !== toolsNow) tools.innerHTML = toolsNow = html;
    tools.querySelectorAll('[data-ai-pick]').forEach(function (s) { s.value = chosen(s.getAttribute('data-ai-pick')); });
  }
  function drawStudents(focusOn) {
    byId('ai-students').innerHTML = studentsHtml();
    var again = focusOn && Array.from(byId('ai-students').querySelectorAll('[data-ai]')).find(focusOn);
    if (again) again.focus({ preventScroll: true });
  }

  /** One tooltip for the whole panel. Text only, so names and dates can never become markup. */
  function tip(strong, words, x, y) {
    var el = byId('ai-tip');
    if (!el) return;
    el.hidden = !strong;
    if (!strong) return;
    el.firstChild.textContent = strong;
    el.lastChild.textContent = words || '';
    var half = el.offsetWidth / 2 + 8;
    el.style.left = Math.max(half, Math.min(global.innerWidth - half, x)) + 'px';
    el.style.top = Math.max(el.offsetHeight + 8, y) + 'px';
  }

  function load() {
    var when = dates();
    var body = byId('ai-body');
    if (!when.from || !when.to) return;
    var q = new URLSearchParams({ from: when.from, to: when.to });
    if (chosen('mc-filter-class')) q.set('classId', chosen('mc-filter-class'));
    if (chosen('mc-filter-subject')) q.set('subjectId', chosen('mc-filter-subject'));
    if (asking === String(q)) return;
    asking = String(q);
    var mine = ++request;
    if (failure || !data) { failure = data = null; drawBody(); }
    body.setAttribute('aria-busy', 'true');
    global.apiCall('GET', '/api/attendance/insights?' + q).then(function (res) {
      if (mine !== request) return;
      data = res.data; failure = null;
    }, function (err) {
      if (mine !== request) return;
      data = null; failure = err || {};
    }).then(function () {
      if (mine !== request) return;
      asking = '';
      body.removeAttribute('aria-busy');
      drawBody();
    });
  }

  // ── What a click does ──
  var actions = {
    range: function (value) {
      if (value === 'custom') {
        var now = dates();
        view.from = now.from; view.to = now.to; view.range = 'custom';
        drawTools();
        byId('ai-tools').querySelector('[data-ai-date=from]').focus();
        return; // same dates as before: nothing new to load yet
      }
      view.range = Number(value);
      changed();
    },
    clear: function () { choose('mc-filter-class', ''); choose('mc-filter-subject', ''); changed(); },
    'class': function (name, el) {
      var shared = byId('mc-filter-class');
      var match = shared && Array.from(shared.options).find(function (o) { return o.text === name; });
      if (match) shared.value = match.value;
      choose('mc-filter-subject', el.getAttribute('data-subject')) || choose('mc-filter-subject', '');
      changed();
      byId('mc-insights').scrollIntoView({ block: 'start' });
    },
    list: function (value) { view.list = value; view.allRows = false; view.opened = ''; drawStudents(function (b) { return b.dataset.value === value; }); },
    more: function () { view.allRows = !view.allRows; drawStudents(function (b) { return b.dataset.ai === 'more'; }); },
    student: function (key) { view.opened = view.opened === key ? '' : key; drawStudents(function (b) { return b.dataset.value === key; }); },
    retry: function () { load(); },
    take: function () { global.TeacherMaterials.freeBoard(); global.nav('att'); }
  };
  function changed() {
    view.opened = ''; view.allRows = false;
    var active = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset : {};
    drawTools();
    var again = active.ai === 'range' ? '[data-ai=range][data-value="' + active.value + '"]' : active.aiPick ? '[data-ai-pick="' + active.aiPick + '"]' : '';
    if (again) byId('ai-tools').querySelector(again).focus();
    load();
  }

  function mount() {
    var root = byId('mc-insights');
    if (!root || root.firstChild) return root;
    root.innerHTML = '<div class="ai-tools" id="ai-tools"></div><div class="ai-body" id="ai-body"></div><div class="ai-tip" id="ai-tip" hidden><b></b><span></span></div>';
    root.addEventListener('click', function (e) {
      var el = e.target.closest('[data-ai]');
      if (el) actions[el.dataset.ai](el.dataset.value, el);
    });
    root.addEventListener('change', function (e) {
      var pick = e.target.getAttribute('data-ai-pick');
      var date = e.target.getAttribute('data-ai-date');
      if (pick) { choose(pick, e.target.value); changed(); }
      if (date) {
        view[date] = e.target.value;
        if (view.from && view.to) load();
      }
    });
    root.addEventListener('pointerover', function (e) {
      if (e.pointerType !== 'mouse') return;
      if (e.target.closest('#ai-chart')) return;
      var el = e.target.closest('[data-tip]');
      if (!el) { tip(); return; }
      var r = el.getBoundingClientRect();
      tip(el.dataset.tip, el.dataset.tipMore, r.left + r.width / 2, r.top - 8);
    });
    root.addEventListener('pointerleave', function () { tip(); });
    root.addEventListener('pointerdown', function () { tip(); }, true);
    global.addEventListener('scroll', function () { tip(); }, { passive: true, capture: true });
    global.addEventListener('blur', function () { tip(); });
    document.addEventListener('visibilitychange', function () { if (document.hidden) tip(); });
    global.addEventListener('resize', function () {
      var box = byId('ai-chart');
      if (data && box && box.clientWidth && box.clientWidth !== chartWidth) drawTrend();
    });
    return root;
  }

  global.TeacherInsights = {
    /** The tab was opened, or a shared filter changed. */
    open: function () { if (mount()) { drawTools(); load(); } },
    refresh: function () { if (mount()) load(); },
    /** The follow-up list as shown, for the page's Export button. Header first. */
    exportRows: function () {
      var head = ['Student', 'Reg No', 'Class', 'Subject', 'Attendance %', 'Attended', 'Classes', 'Missed in a row', 'Classes needed', 'Last attended'];
      if (!data) return [head];
      return [head].concat(listed().map(function (f) {
        return [f.name, f.regNo, f.className, f.subjectName, f.pct + '%', f.present, f.total, f.missedInRow, f.needed === null ? 'Cannot reach' : f.needed, f.lastAttended || ''];
      }));
    }
  };
})(window);
