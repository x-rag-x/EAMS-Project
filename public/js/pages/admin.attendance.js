/* public/js/pages/admin.attendance.js
 * Admin "Attendance" (BUG-029): the lists "By Student" and "By Department", with filters, pages and an Excel file.
 * All numbers come from the server (/api/attendance-lists); nothing is worked out here. No marks, no number: a dash.
 */
(function (root) {
  'use strict';

  var esc = function (s) { return root.escapeHtml(s === null || s === undefined ? '' : String(s)); };
  var icon = function (name, size) { return '<re-icon icon="' + name + '" size="' + (size || 14) + '"></re-icon>'; };
  var EMPTY = { q: '', deptId: '', classId: '', from: '', to: '', below: '' };
  var SUBS = ['students', 'departments'];

  var state = { sub: 'students', filters: Object.assign({}, EMPTY), sortBy: 'registerNo', sortDir: 'asc', page: 1, data: null, loading: false, error: '' };
  var box = null;
  var drawnTool = '';
  var seq = 0;
  var searchTimer = null;

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var day = function (ymd) { var p = String(ymd).split('-'); return Number(p[2]) + ' ' + MONTHS[p[1] - 1] + ' ' + p[0]; };
  var num = function (v) { return Number(v).toLocaleString('en-IN'); };
  var pct = function (v) { return v === null || v === undefined ? '—' : Number(v) + '%'; };
  var rows = function (key) { var list = typeof DB !== 'undefined' ? DB.get(key) : null; return Array.isArray(list) ? list : []; };
  var ownDept = function () { return root.isCurrentUserSuperAdmin && root.isCurrentUserSuperAdmin() ? String(root.getCurrentUserDeptInfo().id || '') : ''; };
  var mayExport = function () { return !root.Guard || !root.Guard.access || root.Guard.can('export', 'reports'); };

  /** The address of a list with the filters in use. */
  function address(path, extra) {
    var f = state.filters;
    var q = new URLSearchParams();
    var add = function (key, value) { value = String(value || '').trim(); if (value) q.set(key, value); };
    ['deptId', 'from', 'to'].forEach(function (k) { add(k, f[k]); });
    if (state.sub === 'students') {
      ['classId', 'q', 'below'].forEach(function (k) { add(k, f[k]); });
      add('sortBy', state.sortBy);
      add('sortDir', state.sortDir);
    }
    Object.keys(extra || {}).forEach(function (k) { add(k, extra[k]); });
    return '/api/attendance-lists/' + path + '?' + q.toString();
  }

  function load() {
    var mine = ++seq;
    var f = state.filters;
    if (f.from && f.to && f.from > f.to) {
      state.loading = false;
      state.data = null;
      state.error = 'The first date must be before the last date.';
      return render();
    }
    state.loading = true;
    state.error = '';
    render();
    return root.api(address(state.sub, state.sub === 'students' ? { page: state.page } : {})).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (body) {
        if (!r.ok || body.error) throw new Error(body.error || 'Please try again.');
        return body.data;
      });
    }).then(function (data) {
      if (mine !== seq) return;
      state.data = data;
      state.page = data.page || 1;
      state.loading = false;
      render();
    }).catch(function (err) {
      if (mine !== seq) return;
      state.data = null;
      state.loading = false;
      state.error = err.message;
      render();
    });
  }

  // ── drawing ──
  function tabsHtml() {
    var tab = function (key, label) { return '<button type="button" data-sub="' + key + '" aria-pressed="' + (state.sub === key) + '">' + label + '</button>'; };
    return '<span class="stx-views atl-tabs">' + tab('students', 'By Student') + tab('departments', 'By Department') + '</span>';
  }

  function picker(key, label, options) {
    var locked = key === 'deptId' && ownDept();
    var value = locked || state.filters[key];
    return '<label class="atl-field"><span>' + label + '</span><select data-filter="' + key + '"' + (locked ? ' disabled' : '') + '>' + (locked ? '' : '<option value="">All</option>') +
      options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(value) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>';
  }

  function toolHtml() {
    var f = state.filters;
    var dept = ownDept() || f.deptId;
    var depts = rows('depts').filter(function (d) { return ['supporting', 'service'].indexOf(String(d.category || '').toLowerCase()) === -1; })
      .map(function (d) { return [d._id, d.code || d.name]; });
    var classes = rows('classes').filter(function (c) { return !dept || String((c.deptId && c.deptId._id) || c.deptId || '') === dept; })
      .map(function (c) { return [c._id, c.name]; }).sort(function (a, b) { return a[1].localeCompare(b[1], 'en', { numeric: true }); });
    var dateField = function (key, label) { return '<label class="atl-field"><span>' + label + '</span><input type="date" data-filter="' + key + '" value="' + esc(f[key]) + '"></label>'; };
    var students = state.sub === 'students';
    return '<div class="stx-tool">' +
      (students ? '<label class="stx-search">' + icon('search', 15) + '<input type="search" id="atl-q" maxlength="64" placeholder="Search name or register no." aria-label="Search name or register number" value="' + esc(f.q) + '"></label>' : '') +
      picker('deptId', 'Department', depts) + (students ? picker('classId', 'Class', classes) : '') + dateField('from', 'From') + dateField('to', 'To') +
      (students ? '<label class="atl-check"><input type="checkbox" data-filter="below"' + (f.below ? ' checked' : '') + '>Below minimum attendance</label>' : '') +
      '<button type="button" class="stx-link" data-act="clear" hidden>Clear all</button></div>';
  }

  /** What the numbers cover, in one line. */
  function noteText() {
    var d = state.data;
    if (!d) return 'Attendance of the running semester, up to yesterday.';
    if (!d.days) return 'No academic year is set in Settings, so there is nothing to count.';
    var range = day(d.days.from) + ' to ' + day(d.days.to);
    return (d.days.perTerm ? 'The running semester of each batch, up to ' + day(d.days.to) + ', with corrections.' : d.days.wholeYear ? 'Academic year ' + d.days.label + ', ' + range + ', with corrections.' : range + '. Corrections belong to the whole semester and are not counted here.') +
      ' Minimum ' + d.minimum + '%, unless the regulation has its own.';
  }

  function totalsHtml() {
    var t = state.data && state.data.totals;
    var tile = function (label, value, cls) { return '<div' + (cls ? ' class="' + cls + '"' : '') + '><span>' + label + '</span><b>' + (t ? value() : '—') + '</b></div>'; };
    var marked = function (key) { return function () { return t.marked ? num(t[key]) : '—'; }; };
    var pctTone = '';
    if (t && t.pct !== null && t.pct !== undefined && state.data && state.data.minimum !== undefined) {
      pctTone = t.pct < state.data.minimum ? ' is-alert' : (t.pct < state.data.minimum + 10 ? ' is-warn' : '');
    }
    var belowCls = t && t.marked && t.below > 0 ? 'is-alert' : (t && t.marked ? 'is-ok' : '');
    var list = state.sub === 'students'
      ? [tile('Students', function () { return num(t.students); }, 'is-primary'), tile('Periods held', marked('held')), tile('Present', marked('present'), t && t.marked ? 'is-ok' : '')]
      : [tile('Classes', function () { return num(t.classes); }, 'is-primary'), tile('Students', function () { return num(t.students); }), tile('Periods held', function () { return t.periods ? num(t.periods) : '—'; })];
    return '<div class="atl-totals" aria-live="polite">' + list.concat([tile('Attendance', function () { return pct(t.pct); }, 'is-hero' + pctTone), tile('Below minimum', marked('below'), belowCls)]).join('') + '</div>';
  }

  function meterHtml(value, minimum, isBelow) {
    if (value === null || value === undefined) {
      return '<span class="atl-meter is-none"><span class="atl-bar" aria-hidden="true"><i style="width:0%"></i></span><b class="atl-pct-pill">—</b></span>';
    }
    var n = Math.max(0, Math.min(100, Number(value) || 0));
    var minVal = Number(minimum);
    var tone = isBelow || (!isNaN(minVal) && n < minVal)
      ? 'is-low'
      : (!isNaN(minVal) && n < minVal + 10 ? 'is-warn' : 'is-good');
    return '<span class="atl-meter ' + tone + '"><span class="atl-bar" aria-hidden="true"><i style="width:' + n + '%"></i></span><b class="atl-pct-pill">' + pct(value) + '</b></span>';
  }

  function head(key, label) {
    if (state.sub !== 'students' || !key) return '<th>' + label + '</th>';
    var on = state.sortBy === key;
    return '<th aria-sort="' + (on ? (state.sortDir === 'asc' ? 'ascending' : 'descending') : 'none') + '"><button type="button" data-sort="' + key + '">' + label + (on ? (state.sortDir === 'asc' ? ' ↑' : ' ↓') : '') + '</button></th>';
  }

  function studentRow(r) {
    var fix = r.correction ? '<small class="atl-fix">' + (r.correction > 0 ? '+' : '') + r.correction + '% correction</small>' : '';
    return '<tr><td><span class="atl-reg">' + (esc(r.registerNo) || '—') + '</span></td><td><b class="atl-name">' + (esc(r.name) || '—') + '</b></td><td>' + (esc(r.className) || '—') + '<small>' + esc(r.dept) + '</small></td>' +
      '<td>' + (r.held ? num(r.held) : '—') + '</td><td>' + (r.held ? num(r.present) : '—') + '</td>' +
      '<td class="' + (r.below ? 'atl-low' : '') + '">' + meterHtml(r.pct, r.minimum, r.below) + (r.below ? '<small>Below ' + r.minimum + '%</small>' : '') + fix + '</td></tr>';
  }

  function deptRow(r) {
    var minVal = state.data ? state.data.minimum : undefined;
    var belowHtml = r.pct === null
      ? '<span class="atl-below-pill is-none">—</span>'
      : '<span class="atl-below-pill' + (r.below > 0 ? ' is-alert' : '') + '">' + num(r.below) + '</span>';
    return '<tr><td><span class="atl-dept-code">' + esc(r.code) + '</span><small>' + esc(r.name) + '</small></td><td>' + num(r.classes) + '</td><td>' + num(r.students) + '</td><td>' + (r.periods ? num(r.periods) : '—') + '</td>' +
      '<td>' + meterHtml(r.pct, minVal, r.pct !== null && minVal !== undefined && r.pct < minVal) + '</td><td class="' + (r.below ? 'atl-low' : '') + '">' + belowHtml + '</td></tr>';
  }

  function listHtml() {
    var d = state.data;
    if (state.error) return '<div class="stx-empty" role="alert"><b>The list did not load</b><span>' + esc(state.error) + '</span><button type="button" class="stx-btn" data-act="retry">Try again</button></div>';
    if (!d) return '<div class="stx-skel" role="status" aria-label="Loading attendance">' + '<div><i></i><i></i><i></i><i></i></div>'.repeat(8) + '</div>';
    if (!d.rows.length) return '<div class="stx-empty"><b>' + (state.sub === 'students' ? 'No students found' : 'No departments found') + '</b><span>Try a different search or remove a filter.</span></div>';
    var heads = state.sub === 'students'
      ? head('registerNo', 'Register no.') + head('name', 'Name') + head('className', 'Class') + head('', 'Periods held') + head('', 'Present') + head('pct', 'Attendance')
      : head('', 'Department') + head('', 'Classes') + head('', 'Students') + head('', 'Periods held') + head('', 'Attendance') + head('', 'Below minimum');
    var first = ((d.page || 1) - 1) * (d.pageSize || 0) + 1;
    var foot = state.sub === 'students'
      ? '<span>' + num(first) + ' to ' + num(first + d.rows.length - 1) + ' of ' + num(d.totals.students) + ' students</span><span class="atl-pages"><button type="button" class="stx-btn" data-turn="back" data-page-to="' + (d.page - 1) + '"' + (d.page <= 1 ? ' disabled' : '') + '>Previous</button>' +
        '<span>Page ' + d.page + ' of ' + d.pages + '</span><button type="button" class="stx-btn" data-turn="on" data-page-to="' + (d.page + 1) + '"' + (d.page >= d.pages ? ' disabled' : '') + '>Next</button></span>'
      : '<span>' + num(d.rows.length) + (d.rows.length === 1 ? ' department' : ' departments') + '</span>';
    return '<div class="atl-scroll"><table class="stx-table atl-table" id="atl-' + state.sub + '"><thead><tr>' + heads + '</tr></thead><tbody>' +
      d.rows.map(state.sub === 'students' ? studentRow : deptRow).join('') + '</tbody></table></div><div class="stx-foot atl-foot">' + foot + '</div>';
  }

  function render() {
    if (!box) return;
    var focus = document.activeElement && box.contains(document.activeElement) ? document.activeElement : null;
    var mark = focus && ['data-filter', 'data-sub', 'data-sort', 'data-turn', 'data-act'].filter(function (a) { return focus.hasAttribute(a); })[0];
    var key = focus && (focus.id ? '#' + focus.id : mark ? '[' + mark + '="' + focus.getAttribute(mark) + '"]' : '');
    var caret = focus && focus.id === 'atl-q' ? focus.selectionStart : null;
    if (!box.firstChild) box.innerHTML = '<div data-part="top"></div><div class="stx-panel"><div data-part="tool"></div><div data-part="list"></div></div>';
    var part = function (name) { return box.querySelector('[data-part="' + name + '"]'); };
    part('top').innerHTML = '<div class="stx-head"><div><h1>Attendance</h1><p>' + esc(noteText()) + '</p></div><div class="push">' + tabsHtml() +
      (mayExport() ? '<button type="button" class="stx-btn atl-export" data-act="export"' + (state.data && state.data.rows.length ? '' : ' disabled') + '>' + icon('download') + 'Export to Excel</button>' : '') + '</div></div>' +
      totalsHtml();
    // The filters stay as they are while a list loads: somebody may be typing in them
    var tool = [state.sub, state.filters.deptId, ownDept(), rows('depts').length, rows('classes').length].join('|');
    if (tool !== drawnTool) { part('tool').innerHTML = toolHtml(); drawnTool = tool; }
    part('tool').querySelector('[data-act="clear"]').hidden = !Object.keys(EMPTY).some(function (k) { return state.filters[k]; });
    part('list').innerHTML = listHtml();
    box.querySelector('.stx-panel').setAttribute('aria-busy', String(state.loading));
    var again = key && box.querySelector(key);
    if (again && again !== document.activeElement) { again.focus(); if (caret !== null) again.setSelectionRange(caret, caret); }
  }

  // ── actions ──
  function exportFile(button) {
    var task = function () { return root.apiDownload(address('export', { view: state.sub }).replace(/^\/api/, ''), 'attendance.xlsx'); };
    (root.withBtn ? root.withBtn(button, { busy: 'Exporting…', done: 'Exported' }, task) : task())
      .catch(function (err) { if (root.dbToast) root.dbToast('Could not export the list', 'error', err); });
  }

  function change(filters) {
    clearTimeout(searchTimer);
    Object.assign(state.filters, filters);
    state.page = 1;
    return load();
  }

  function onClick(e) {
    var b = e.target.closest('button');
    if (!b || b.disabled) return;
    if (b.hasAttribute('data-sub')) return show(b.getAttribute('data-sub'));
    if (b.hasAttribute('data-page-to')) { state.page = Number(b.getAttribute('data-page-to')); return load(); }
    if (b.hasAttribute('data-sort')) {
      var key = b.getAttribute('data-sort');
      state.sortDir = state.sortBy === key && state.sortDir === 'asc' ? 'desc' : 'asc';
      state.sortBy = key;
      return change({});
    }
    var act = b.getAttribute('data-act');
    if (act === 'clear') { drawnTool = ''; return change(EMPTY); }
    if (act === 'retry') return load();
    if (act === 'export') return exportFile(b);
  }

  function onChange(e) {
    var key = e.target.getAttribute('data-filter');
    if (!key) return;
    var next = {};
    next[key] = e.target.type === 'checkbox' ? (e.target.checked ? '1' : '') : e.target.value;
    if (key === 'deptId') next.classId = '';
    change(next);
  }

  function onInput(e) {
    if (e.target.id !== 'atl-q') return;
    state.filters.q = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { change({}); }, 300);
  }

  /** Opens one of the two lists; the filters both have stay. */
  function show(sub) {
    var next = SUBS.indexOf(sub) === -1 ? 'students' : sub;
    if (next !== state.sub) { state.sub = next; state.data = null; state.page = 1; }
    if (root.MusterRouter && root._currentPage === 'reports') root.MusterRouter.go({ legacyTab: 'reports', legacySub: next });
    return load();
  }

  function init() {
    var host = document.getElementById('pg-reports');
    if (!host) return;
    if (!box) {
      box = document.createElement('div');
      box.className = 'stx atl';
      host.replaceChildren(box);
      box.addEventListener('click', onClick);
      box.addEventListener('change', onChange);
      box.addEventListener('input', onInput);
    }
    show(state.sub);
    return root.ensureLoaded(['depts', 'classes'], render);
  }

  root.AdminAttendance = { init: init, show: show };
})(window);
