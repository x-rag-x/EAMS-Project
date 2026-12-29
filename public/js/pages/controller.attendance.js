/**
 * public/js/pages/controller.attendance.js
 * Attendance -> Summary on the Controller page (/hod/attendance/summary): the class board.
 * One row per class, lowest first, and one square per period (Day), day (Week, 30 days) or week (90 days).
 * A square opens what is behind it under its row. Data: GET /api/controller/attendance/board.
 * Styles: css/controller.attendance.css. Loaded after controller.motion.js.
 */
(function (global) {
  'use strict';

  var esc = global.escapeHtml;
  var byId = function (id) { return document.getElementById(id); };
  var STEP = { daily: 1, weekly: 7, monthly: 30, semester: 90 };
  var BEFORE = { weekly: 'the week before', monthly: 'the 30 days before', semester: 'the 90 days before' };
  var ROMAN = { I: 1, II: 2, III: 3, IV: 4 };

  var view = { range: 'weekly', date: '', order: 'lowest' }; // date '' is today
  var board = null;   // the last answer
  var opened = null;  // { id, key, day }: the square that is open; day is set after a day of a week was chosen
  var request = 0;
  var detailRequest = 0;

  // ── Dates ──
  function addDays(ymd, n) { return new Date(Date.parse(ymd + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); }
  function say(ymd, opts) { return new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-GB', Object.assign({ timeZone: 'UTC' }, opts)); }
  function longDay(ymd) { return say(ymd, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', ''); }
  function span(from, to) {
    if (from === to) return longDay(from);
    var sameMonth = from.slice(0, 7) === to.slice(0, 7);
    return say(from, sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' }) + ' to ' + say(to, { day: 'numeric', month: 'short' });
  }

  // ── Words ──
  function many(n, one, more) { return n + ' ' + (n === 1 ? one : more || one + 's'); }
  function level(pct) {
    if (pct < board.condonationMin) return 'bad';
    if (pct < board.minimum) return 'low';
    return pct < good() ? 'ok' : 'good';
  }
  function good() { return board.minimum + Math.round((100 - board.minimum) * 0.4); }
  function wholeCollege() { return global.isCtrlPrincipal() && !global.selectedDeptFilter; }
  function compared(pct, before) {
    var than = view.range === 'daily' ? longDay(board.previous.from) : BEFORE[view.range];
    if (pct === null || before === null) return '';
    var d = pct - before;
    return d === 0 ? ', the same as ' + than : ', ' + many(Math.abs(d), 'point') + (d > 0 ? ' above ' : ' below ') + than;
  }

  function leadHtml() {
    var held = board.classes.filter(function (c) { return c.pct !== null; });
    var low = held.filter(function (c) { return c.pct < board.minimum; }).sort(byPct);
    var missing = board.total.due - board.total.marked;
    var missed = missing > 0 ? ' ' + many(missing, 'period was', 'periods were') + ' not marked.' : '';
    if (!board.classes.length) return lead('No classes here yet', 'Classes appear once they are added to ' + (wholeCollege() ? 'a department.' : 'this department.'));
    if (!held.length) {
      return missing > 0 ? lead('Nobody has marked attendance', missed.trim() + ' Squares fill in as soon as a teacher saves a register.')
        : lead('No attendance to show', 'No class was held in this time. Choose another date to see attendance.');
    }
    var place = wholeCollege() ? 'The whole college' : 'The whole department';
    var total = place + ' is at ' + board.total.pct + '%' + compared(board.total.pct, board.total.previousPct) + '.';
    if (!low.length) return lead((held.length === 1 ? 'The only class held is' : 'All ' + held.length + ' classes are') + ' at or above ' + board.minimum + '%', total + missed);
    return lead(low.length + ' of ' + many(held.length, 'class', 'classes') + (low.length === 1 ? ' is' : ' are') + ' below ' + board.minimum + '%',
      low[0].name + ' is lowest at ' + low[0].pct + '%. ' + total + missed);
  }
  function lead(title, text) { return '<h2>' + esc(title) + '</h2><p>' + esc(text) + '</p>'; }

  // ── Order of the rows ──
  function byPct(a, b) { return a.pct - b.pct || a.name.localeCompare(b.name, 'en', { numeric: true }); }
  function yearOf(c) { return ROMAN[String(c.year).toUpperCase()] || Number(c.year) || 0; }

  function groups() {
    var list = board.classes;
    if (view.order === 'lowest') {
      return [
        { title: 'Below ' + board.minimum + '%', rows: list.filter(function (c) { return c.pct !== null && c.pct < board.minimum; }).sort(byPct) },
        { title: board.minimum + '% and above', rows: list.filter(function (c) { return c.pct !== null && c.pct >= board.minimum; }).sort(byPct) },
        { title: 'No attendance', rows: list.filter(function (c) { return c.pct === null; }) }
      ].filter(function (g) { return g.rows.length; });
    }
    var college = wholeCollege();
    var by = new Map();
    list.forEach(function (c) {
      var key = college ? c.dept || 'Other' : yearOf(c);
      if (!by.has(key)) by.set(key, []);
      by.get(key).push(c);
    });
    return Array.from(by.keys()).sort(function (a, b) { return college ? a.localeCompare(b) : (a || 99) - (b || 99); })
      .map(function (k) { return { title: college ? k : k ? 'Year ' + k : 'Other classes', rows: by.get(k) }; });
  }

  // ── Squares ──
  var WORDS = { marked: 'Marked', missed: 'Not marked', holiday: 'Holiday', exam: 'Exam', now: 'Now', later: '', activity: '' };

  function columnName(col, entry) {
    if (entry && entry.colSpan > 1) return 'Periods ' + entry.startPeriod + '–' + entry.endPeriod;
    return view.range === 'daily' ? 'Period ' + col.period : col.from === col.to ? longDay(col.from) : span(col.from, col.to);
  }

  function normKey(v) { return String(v || '').trim().toUpperCase(); }

  /** Merge consecutive periods belonging to the same double/lab/subject block. */
  function canMergePeriodCells(a, colA, b, colB) {
    if (!a || !b || !colA || !colB) return false;
    if (Number(colB.period) !== Number(colA.period) + 1) return false;
    var subA = a.subjectId ? 'id:' + normKey(a.subjectId) : normKey(a.subject);
    var subB = b.subjectId ? 'id:' + normKey(b.subjectId) : normKey(b.subject);
    if (!subA || subA !== subB) return false;
    var tA = a.teacherTrackId ? 'id:' + normKey(a.teacherTrackId) : normKey(a.teacher);
    var tB = b.teacherTrackId ? 'id:' + normKey(b.teacherTrackId) : normKey(b.teacher);
    if (tA !== tB) return false;
    if (normKey(a.type) !== normKey(b.type)) return false;
    if (normKey(a.status || 'scheduled') !== normKey(b.status || 'scheduled')) return false;
    return true;
  }

  function mergeDailyEntries(cells, cols) {
    var out = [];
    var i = 0;
    while (i < cells.length) {
      var first = cells[i];
      if (!first) {
        out.push({ cell: null, col: cols[i], colSpan: 1, index: i, keys: [cols[i].key], startPeriod: cols[i].period, endPeriod: cols[i].period });
        i++;
        continue;
      }
      var group = [first];
      var keys = [cols[i].key];
      var j = i + 1;
      while (j < cells.length && canMergePeriodCells(group[group.length - 1], cols[j - 1], cells[j], cols[j])) {
        group.push(cells[j]);
        keys.push(cols[j].key);
        j++;
      }
      if (group.length === 1) {
        out.push({ cell: first, col: cols[i], colSpan: 1, index: i, keys: keys, startPeriod: cols[i].period, endPeriod: cols[i].period });
      } else {
        var marked = group.find(function (g) { return g.state === 'marked' && g.pct !== null; });
        var hasNow = group.some(function (g) { return g.state === 'now'; });
        var hasMissed = group.some(function (g) { return g.state === 'missed'; });
        var hasLater = group.some(function (g) { return g.state === 'later'; });
        var special = group.find(function (g) { return g.state === 'holiday' || g.state === 'exam' || g.state === 'activity'; });
        var mergedState = marked ? 'marked'
          : (hasNow || (hasMissed && hasLater)) ? 'now'
            : special ? special.state
              : hasMissed ? 'missed' : 'later';
        var mergedCell = Object.assign({}, first, {
          state: mergedState,
          pct: marked ? marked.pct : null,
          present: marked ? marked.present : 0,
          total: marked ? marked.total : 0,
          start: first.start,
          end: group[group.length - 1].end,
          span: group.length
        });
        out.push({ cell: mergedCell, col: cols[i], colSpan: group.length, index: i, keys: keys, startPeriod: cols[i].period, endPeriod: cols[j - 1].period });
      }
      i = j;
    }
    return out;
  }

  function tipOf(cell, title, entry) {
    var lines = [title];
    if (entry && entry.colSpan > 1 && cell.start && cell.end) lines.push(cell.start + '–' + cell.end);
    if (cell.subject) lines.push(cell.subject + (cell.teacher ? ', ' + cell.teacher : ''));
    if (cell.pct !== null) lines.push(cell.pct + '% present, ' + cell.present + ' of ' + cell.total);
    if (cell.state === 'holiday' || cell.state === 'exam' || cell.state === 'now') lines.push(WORDS[cell.state]);
    if (cell.state === 'later') lines.push('Still to come');
    if (view.range === 'daily') { if (cell.state === 'missed') lines.push('Not marked'); } else if (cell.due) lines.push(cell.marked + ' of ' + many(cell.due, 'period') + ' marked');
    return lines.join('\n');
  }

  // A small gap before each Monday, so 30 days read as weeks
  function weekGap(col, i) { return view.range === 'monthly' && i && new Date(col.from + 'T00:00:00Z').getUTCDay() === 1 ? ' class="wk"' : ''; }

  function noteOf(cell) {
    if (view.range === 'daily') return cell.subject;
    if (view.range !== 'weekly' || cell.pct === null) return '';
    if (cell.marked < cell.due) return cell.marked + ' of ' + cell.due + ' marked';
    return cell.later ? many(cell.marked, 'period') + ' so far' : '';
  }

  function squareHtml(cell, row, col, i, entry) {
    var gap = weekGap(col, i);
    var spanAttr = entry && entry.colSpan > 1 ? ' colspan="' + entry.colSpan + '"' : '';
    // Days still to come keep their place on the board
    if (!cell) return '<td' + gap + '>' + (view.range === 'weekly' && col.from > board.today ? '<span class="ab-sq is-later"></span>' : '') + '</td>';
    var name = row.name + ', ' + columnName(col, entry);
    var tight = view.range === 'monthly';
    var note = noteOf(cell);
    var word = cell.pct !== null ? cell.pct + (tight ? '' : '%') : tight ? '' : WORDS[cell.state] || '';
    var tone = cell.pct !== null ? level(cell.pct) : cell.state;
    var mergedCls = entry && entry.colSpan > 1 ? ' is-merged' : '';
    var on = opened && opened.id === row.id && (entry ? entry.keys.indexOf(opened.key) !== -1 : opened.key === col.key);
    var tip = tipOf(cell, name, entry);
    var keysAttr = entry && entry.colSpan > 1 ? ' data-keys="' + esc(entry.keys.join(',')) + '"' : '';
    return '<td' + gap + spanAttr + '><button type="button" class="ab-sq is-' + tone + mergedCls + '" tabindex="-1" style="--i:' + i + '" data-id="' + esc(row.id) + '" data-key="' + esc(col.key) + '"' + keysAttr +
      ' aria-expanded="' + (on ? 'true' : 'false') + '" aria-label="' + esc(tip.replace(/\n/g, ', ')) + '" data-tip="' + esc(tip) + '">' +
      (word ? '<b>' + esc(word) + '</b>' : '') + (note ? '<small>' + esc(note) + '</small>' : '') + '</button></td>';
  }

  // ── The day-by-day bars over the squares: how far the whole department was above or below the minimum ──
  function trendHtml() {
    var cells = board.total.cells;
    var pcts = cells.filter(function (c) { return c && c.pct !== null; }).map(function (c) { return c.pct; });
    if (!pcts.length) return '';
    // The scale is the distance from the minimum: as far as the data goes, and at least 8 points up and 3 down
    var floor = Math.min(board.minimum - 3, Math.min.apply(null, pcts));
    var top = Math.max(board.minimum + 8, Math.max.apply(null, pcts));
    var at = function (v) { return (v - floor) / (top - floor) * 100; };
    var line = at(board.minimum);
    var label = wholeCollege() ? 'Whole college' : 'Whole department';
    var tight = view.range === 'monthly';
    var lowest = Math.min.apply(null, pcts);
    var lowestShown = false;
    return '<tr class="ab-trend" style="--line:' + line.toFixed(1) + '%"><th scope="row">' + label + '</th><td class="ab-pct"><b>' + board.total.pct + '%</b></td>' +
      cells.map(function (c, i) {
        if (!c || c.pct === null) return '<td class="ab-day"></td>';
        var up = c.pct >= board.minimum;
        var from = Math.min(line, at(c.pct));
        // In 30 narrow columns only the lowest day is named; the rest are in the tooltip
        var named = !tight || (c.pct === lowest && !lowestShown);
        if (tight && named) lowestShown = true;
        var tip = columnName(board.columns[i]) + '\n' + c.pct + '% present\n' + c.marked + ' of ' + many(c.due, 'period') + ' marked';
        return '<td class="ab-day" data-tip="' + esc(tip) + '"><i class="' + (up ? 'is-up' : 'is-down') + '" style="--from:' + from.toFixed(1) + '%;--tall:' + Math.max(1.5, Math.abs(at(c.pct) - line)).toFixed(1) + '%;--i:' + i + '"></i>' +
          '<span class="' + (named ? 'ab-day-v' : 'sr-only') + '" style="--top:' + Math.max(line, at(c.pct)).toFixed(1) + '%">' + c.pct + '%</span></td>';
      }).join('') + '<td class="ab-min"><span>' + board.minimum + '%</span></td></tr>';
  }

  function headHtml() {
    var cols = board.columns;
    var today = board.today;
    var months = '';
    if (view.range === 'monthly') {
      var runs = [];
      cols.forEach(function (c) {
        var m = c.from.slice(0, 7);
        if (runs.length && runs[runs.length - 1].m === m) runs[runs.length - 1].n++; else runs.push({ m: m, n: 1, day: c.from });
      });
      months = '<tr class="ab-months"><td colspan="2"></td>' + runs.map(function (r) {
        return '<th scope="colgroup" colspan="' + r.n + '">' + say(r.day, r.n > 2 ? { month: 'long' } : { month: 'short' }) + '</th>';
      }).join('') + '<td></td></tr>';
    }
    return '<thead>' + months + '<tr class="ab-cols"><th scope="col">Class</th><th scope="col" class="ab-pct">Present</th>' + cols.map(function (c) {
      var now = c.from <= today && c.to >= today && view.range !== 'daily';
      var text = view.range === 'daily' ? 'Period ' + c.period
        : view.range === 'weekly' ? (now ? 'Today' : say(c.from, { weekday: 'short' }) + ' ' + say(c.from, { day: 'numeric' }))
          : view.range === 'monthly' ? say(c.from, { day: 'numeric' }) : say(c.from, { day: 'numeric', month: 'short' });
      return '<th scope="col"' + (now ? ' class="is-now" aria-current="date"' : '') + '>' + (view.range === 'monthly' ? '<span class="sr-only">' + longDay(c.from) + '</span><span aria-hidden="true">' + text + '</span>' : text) + '</th>';
    }).join('') + '<td></td></tr>' + trendHtml() + '</thead>';
  }

  function changeHtml(c) {
    if (c.pct === null || c.previousPct === null || c.pct === c.previousPct) return '';
    var d = c.pct - c.previousPct;
    var words = esc(compared(c.pct, c.previousPct).slice(2));
    return '<small data-tip="' + words + '"><span aria-hidden="true">' + (d > 0 ? '+' : '−') + Math.abs(d) + '</span><span class="sr-only">, ' + words + '</span></small>';
  }

  function tableHtml(entrance) {
    var college = wholeCollege();
    var wide = board.columns.length + 3;
    return '<table class="ab-table is-' + view.range + (entrance ? ' is-new' : '') + '"><caption class="sr-only">Attendance by class, ' + esc(span(board.from, board.to)) + '</caption>' +
      '<colgroup><col class="ab-c-name"><col class="ab-c-pct">' + board.columns.map(function () { return '<col>'; }).join('') + '<col class="ab-c-end"></colgroup>' + headHtml() +
      groups().map(function (g) {
        return '<tbody><tr class="ab-group"><th scope="rowgroup" colspan="' + wide + '">' + esc(g.title) + '<span>' + many(g.rows.length, 'class', 'classes') + '</span></th></tr>' +
          g.rows.map(function (c) {
            var on = opened && opened.id === c.id;
            return '<tr class="ab-row' + (on ? ' is-open' : '') + '" data-row="' + esc(c.id) + '"><th scope="row"><button type="button" class="ab-name" data-class="' + esc(c.id) + '"><b>' + esc(c.name) + '</b>' +
              '<small>' + esc(college && view.order === 'lowest' && c.dept ? c.dept + (c.advisor ? ', ' + c.advisor : '') : c.advisor || 'No advisor') + '</small></button></th>' +
              '<td class="ab-pct">' + (c.pct === null ? '<b class="is-none">–</b>' : '<b>' + c.pct + '%</b>' + changeHtml(c)) + '</td>' +
              (view.range === 'daily'
                ? mergeDailyEntries(c.cells, board.columns).map(function (entry) { return squareHtml(entry.cell, c, entry.col, entry.index, entry); }).join('')
                : c.cells.map(function (cell, i) { return squareHtml(cell, c, board.columns[i], i); }).join('')) + '<td></td></tr>' +
              (on ? '<tr class="ab-more"><td colspan="' + wide + '"><div class="ab-detail" id="ab-detail"></div></td></tr>' : '');
          }).join('') + '</tbody>';
      }).join('') + '</table>';
  }

  function keyHtml() {
    var top = good();
    var items = [['bad', 'Below ' + board.condonationMin + '%'], ['low', board.condonationMin + ' to ' + (board.minimum - 1) + '%'], ['ok', board.minimum + ' to ' + (top - 1) + '%'], ['good', top + '% and above'], ['missed', 'Not marked'], ['holiday', 'Holiday or exam']];
    if (board.condonationMin >= board.minimum) items.splice(1, 1);
    return items.map(function (x) { return '<span><i class="ab-sq is-' + x[0] + '"></i>' + x[1] + '</span>'; }).join('') + '<span class="ab-stamp" id="ab-stamp"></span>';
  }

  // ── Draw ──
  function draw(entrance) {
    var el = byId('ab-board');
    var focus = document.activeElement && el.contains(document.activeElement) ? document.activeElement.dataset : null;
    var keep = focus && { id: focus.id, key: focus.key, cls: focus.class };
    var detail = byId('ab-detail');
    var inDetail = detail && detail.contains(document.activeElement) ? document.activeElement : null;
    byId('ab-lead').innerHTML = leadHtml();
    // Without a single square the sentence says it all
    var blank = board.classes.every(function (c) { return c.cells.every(function (cell) { return !cell; }); });
    el.innerHTML = blank ? '' : tableHtml(entrance);
    byId('ab-key').innerHTML = blank ? '' : keyHtml();
    byId('ab-when-text').textContent = span(board.from, board.to);
    byId('ab-date').value = board.date;
    byId('ab-date').max = board.today;
    byId('ab-later').disabled = board.to >= board.today;
    byId('ab-today').hidden = board.from <= board.today && board.to >= board.today;
    byId('ab-order-group').textContent = wholeCollege() ? 'By department' : 'By year';
    global.CtrlGraph.stamp('ab-stamp');
    var first = el.querySelector('button.ab-sq');
    if (first) first.tabIndex = 0;
    var fresh = byId('ab-detail');
    if (detail && fresh && detail.dataset.of === detailName()) {
      fresh.replaceWith(detail);
      if (inDetail) inDetail.focus({ preventScroll: true });
    } else if (keep && (keep.id || keep.cls)) focusOn(keep.key ? squareAt(keep.id, keep.key) : el.querySelector('.ab-name[data-class="' + CSS.escape(keep.cls || '') + '"]'));
  }

  function detailName() { return opened ? [opened.id, opened.key, opened.day].join('|') : ''; }

  function squareAt(id, key) {
    var root = byId('ab-board');
    var exact = root.querySelector('button.ab-sq[data-id="' + CSS.escape(id || '') + '"][data-key="' + CSS.escape(key || '') + '"]');
    if (exact) return exact;
    return Array.from(root.querySelectorAll('button.ab-sq[data-id="' + CSS.escape(id || '') + '"][data-keys]')).find(function (b) {
      return String(b.dataset.keys || '').split(',').indexOf(key) !== -1;
    }) || null;
  }
  function focusOn(btn) {
    if (!btn) return;
    if (btn.classList.contains('ab-sq')) {
      byId('ab-board').querySelectorAll('button.ab-sq[tabindex="0"]').forEach(function (b) { b.tabIndex = -1; });
      btn.tabIndex = 0;
    }
    btn.focus({ preventScroll: true });
  }

  function skeleton() {
    var rows = '';
    for (var r = 0; r < 7; r++) rows += '<div class="ab-skel-row"><i class="ctrl-skel-line"></i><i class="ctrl-skel-line"></i>' + new Array(7).join('<i class="ctrl-skel-line"></i>') + '</div>';
    byId('ab-lead').innerHTML = '<div class="ctrl-skel-line ab-skel-title"></div><div class="ctrl-skel-line ab-skel-text"></div>';
    byId('ab-board').innerHTML = '<div class="ctrl-skel-ab" aria-hidden="true">' + rows + '</div>';
    byId('ab-key').textContent = '';
  }

  // ── Load ──
  function url(range, date, classId) {
    var q = ['range=' + range, '_t=' + Date.now()];
    if (date) q.push('date=' + encodeURIComponent(date));
    if (classId) q.push('classId=' + encodeURIComponent(classId));
    if (global.selectedDeptFilter) q.push('deptId=' + encodeURIComponent(global.selectedDeptFilter));
    return '/api/controller/attendance/board?' + q.join('&');
  }

  function load() {
    var quiet = global.CtrlSkeleton.isQuiet() && Boolean(board);
    var mine = ++request;
    if (!quiet) skeleton();
    return global.CtrlHttp.request(url(view.range, view.date)).then(function (res) {
      if (mine !== request) return; // another range, date or department was asked for
      board = res.data;
      if (opened && !board.classes.some(function (c) { return c.id === opened.id; })) opened = null;
      draw(!quiet);
      if (opened) loadDetail(true);
    }).catch(function (err) {
      if (mine !== request || (err && err.name === 'AbortError') || quiet) return;
      byId('ab-lead').innerHTML = lead('Couldn’t load attendance', 'Check your connection, then try again.');
      byId('ab-board').innerHTML = '<div class="ab-fail"><button type="button" class="btn btn-pri" data-retry>Try again</button></div>';
    });
  }

  // ── What is behind a square ──
  function open(id, key) {
    if (opened && opened.id === id && opened.key === key) return close();
    opened = { id: id, key: key, day: '' };
    draw(false);
    focusOn(squareAt(id, key));
    loadDetail(false);
    byId('ab-detail').scrollIntoView({ block: 'nearest', behavior: global.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  function close() {
    var was = opened;
    opened = null;
    detailRequest++;
    draw(false);
    if (was) focusOn(squareAt(was.id, was.key));
  }

  function openLatest(id) {
    if (opened && opened.id === id) return close();
    var row = board.classes.find(function (c) { return c.id === id; });
    for (var i = row.cells.length - 1; i >= 0; i--) {
      if (row.cells[i] && (row.cells[i].state === 'marked' || row.cells[i].state === 'missed')) return open(id, board.columns[i].key);
    }
    dbToast('No attendance for ' + row.name + ' in this time', 'info');
  }

  function loadDetail(quiet) {
    var col = board.columns.find(function (c) { return c.key === opened.key; });
    if (!col) { opened = null; draw(false); return; }
    var mine = ++detailRequest;
    var week = view.range === 'semester' && !opened.day;
    var box = byId('ab-detail');
    if (!quiet) global.CtrlSkeleton.list(box, 1);
    // The other squares of a week come from the board of that week; everything else is one day
    global.CtrlHttp.request(url(week ? 'weekly' : 'daily', opened.day || (week ? col.key : col.from), opened.id)).then(function (res) {
      if (mine !== detailRequest || !byId('ab-detail')) return;
      var html = week ? weekHtml(res.data, col) : dayHtml(res.data, col);
      var target = byId('ab-detail');
      if (quiet && target._abHtml === html) return;
      target.dataset.of = detailName();
      target._abHtml = html;
      target.innerHTML = html;
    }).catch(function (err) {
      if (mine !== detailRequest || !byId('ab-detail') || (err && err.name === 'AbortError') || quiet) return;
      byId('ab-detail').innerHTML = '<p class="cx-note">Couldn’t load the periods. <button type="button" class="cx-link" data-detail-retry>Try again</button></p>';
    });
  }

  function detailHead(title, text, back) {
    return '<header><div><h3>' + esc(title) + '</h3><p>' + esc(text) + '</p></div><div class="ab-detail-acts">' +
      (back ? '<button type="button" class="btn btn-sec btn-sm" data-back>' + esc(back) + '</button>' : '') +
      '<button type="button" class="btn btn-sec btn-sm" data-live>See class today</button><button type="button" class="btn btn-sec btn-sm" data-close>Close</button></div></header>';
  }

  function factsOf(row) {
    var facts = row.pct === null ? 'Nobody has marked attendance.' : row.pct + '% present. ' + row.marked + ' of ' + many(row.due, 'period') + ' marked.';
    return row.due ? facts : 'No period has been held yet.';
  }

  function dayHtml(data, col) {
    var row = data.classes[0];
    var html = detailHead(row.name + ', ' + longDay(data.date), factsOf(row), opened.day ? 'Back to ' + span(col.from, col.to) : '');
    var entries = mergeDailyEntries(row.cells, data.columns);
    return html + '<ol class="ab-periods">' + entries.map(function (entry) {
      var c = entry.cell;
      if (!c) return '';
      var word = c.pct !== null ? c.pct + '%' : WORDS[c.state] || (c.state === 'later' ? 'Still to come' : c.type.charAt(0).toUpperCase() + c.type.slice(1));
      var chosen = view.range === 'daily' && entry.keys.indexOf(opened.key) !== -1;
      var periodLabel = entry.colSpan > 1
        ? 'Periods ' + entry.startPeriod + '–' + entry.endPeriod + ', ' + c.start + '–' + c.end
        : 'Period ' + entry.startPeriod + ', ' + c.start;
      return '<li' + (chosen ? ' class="is-chosen"' : '') + '><span class="ab-sq is-' + (c.pct !== null ? level(c.pct) : c.state) + '"><b>' + word + '</b></span>' +
        '<strong>' + esc(c.subject || 'No subject') + '</strong><span>' + esc(periodLabel) + '</span>' +
        '<span>' + esc(c.teacher || 'No teacher') + '</span>' + (c.pct !== null ? '<span>' + c.present + ' of ' + c.total + ' present</span>' : '') + '</li>';
    }).join('') + '</ol>';
  }

  function weekHtml(data, col) {
    var row = data.classes[0];
    return detailHead(row.name + ', ' + span(col.from, col.to), factsOf(row)) + '<ol class="ab-periods">' + data.columns.map(function (d, i) {
      var c = row.cells[i];
      if (!c || d.from < col.from || d.from > col.to) return '';
      return '<li><button type="button" class="ab-sq is-' + (c.pct !== null ? level(c.pct) : c.state) + '" data-day="' + d.from + '" aria-label="' + esc('See the periods of ' + longDay(d.from)) + '"><b>' + (c.pct !== null ? c.pct + '%' : WORDS[c.state] || 'Still to come') + '</b></button>' +
        '<strong>' + longDay(d.from) + '</strong>' + (c.due ? '<span>' + c.marked + ' of ' + many(c.due, 'period') + ' marked</span>' : '') + '</li>';
    }).join('') + '</ol>';
  }

  // ── Controls ──
  function press(group, btn) {
    group.querySelectorAll('button').forEach(function (b) { b.classList.toggle('act', b === btn); b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'); });
  }

  function goTo(date) {
    view.date = !date || date >= global.todayIST() ? '' : date;
    opened = null;
    load();
  }

  function move(dir) {
    var from = view.date || global.todayIST();
    var next = addDays(from, dir * STEP[view.range]);
    if (view.range === 'daily' && new Date(next + 'T00:00:00Z').getUTCDay() === 0) next = addDays(next, dir); // no classes on Sunday
    goTo(next);
  }

  // Arrow keys walk over the squares, so the board is one stop for the Tab key
  function walk(e) {
    var btn = e.target.closest('button.ab-sq[data-key]');
    var by = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
    if (!btn || !by) return;
    e.preventDefault();
    var rows = Array.from(byId('ab-board').querySelectorAll('.ab-row'));
    var r = rows.indexOf(btn.closest('.ab-row'));
    if (by[0] === 0) {
      var btns = Array.from(rows[r].querySelectorAll('button.ab-sq[data-key]'));
      var nextBtn = btns[btns.indexOf(btn) + by[1]];
      if (nextBtn) { focusOn(nextBtn); nextBtn.scrollIntoView({ block: 'nearest' }); }
      return;
    }
    var srcRect = btn.getBoundingClientRect();
    var cx = srcRect.left + srcRect.width / 2;
    r += by[0];
    while (rows[r]) {
      var candidates = Array.from(rows[r].querySelectorAll('button.ab-sq[data-key]'));
      if (candidates.length) {
        var best = candidates.reduce(function (pick, cur) {
          var rc = cur.getBoundingClientRect();
          var dist = Math.abs(rc.left + rc.width / 2 - cx);
          return !pick || dist < pick.dist ? { el: cur, dist: dist } : pick;
        }, null);
        if (best) { focusOn(best.el); best.el.scrollIntoView({ block: 'nearest' }); return; }
      }
      r += by[0];
    }
  }

  function start() {
    var panel = byId('tab-att-overview');
    if (!panel) return;
    byId('ab-range').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-range]');
      if (!btn || btn.dataset.range === view.range) return;
      press(e.currentTarget, btn);
      view.range = btn.dataset.range;
      opened = null;
      load();
    });
    byId('ab-order').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-order]');
      if (!btn || !board || btn.dataset.order === view.order) return;
      press(e.currentTarget, btn);
      view.order = btn.dataset.order;
      draw(false);
      if (opened) loadDetail(false);
    });
    byId('ab-earlier').addEventListener('click', function () { move(-1); });
    byId('ab-later').addEventListener('click', function () { move(1); });
    byId('ab-today').addEventListener('click', function () { goTo(''); });
    byId('ab-date').addEventListener('change', function (e) { if (e.target.value) goTo(e.target.value); });
    byId('ab-when').addEventListener('click', function () {
      var input = byId('ab-date');
      if (input.showPicker) input.showPicker(); else input.focus();
    });
    byId('ab-board').addEventListener('keydown', walk);
    byId('ab-board').addEventListener('keydown', function (e) { if (e.key === 'Escape' && opened) { e.stopPropagation(); close(); } });
    byId('ab-board').addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.key) open(btn.dataset.id, btn.dataset.key);
      else if (btn.dataset.class) openLatest(btn.dataset.class);
      else if (btn.dataset.day) { opened.day = btn.dataset.day; loadDetail(false); }
      else if ('back' in btn.dataset) { opened.day = ''; loadDetail(false); }
      else if ('live' in btn.dataset) global.openClassDrawer(opened.id);
      else if ('close' in btn.dataset) close();
      else if ('retry' in btn.dataset) load();
      else if ('detailRetry' in btn.dataset) loadDetail(false);
    });
  }

  global.CtrlAttendance = { load: load };
  start();
})(window);
