/**
 * Control > Data health (#pg-data-health). What is missing in the college's records, and errors people met on pages.
 * Reads GET /api/system/data-health. Changes nothing: every list says where to repair it.
 */
(function (global) {
  'use strict';

  var SHOW = 8;
  var CHECKS = [
    { key: 'advisors', icon: 'user-tie', title: 'Classes without an advisor', none: 'Every class has an advisor.', fix: 'Choose advisors', href: '/admin/access/departments',
      why: 'Leave requests and attendance warnings of these classes have nobody to go to.' },
    { key: 'subjects', icon: 'book', title: 'Subjects without a teacher', none: 'Every subject has a teacher.', fix: 'Open the timetable', href: '/timetable/classes',
      why: 'Nobody can take attendance for these subjects.' },
    { key: 'registers', icon: 'calendar', title: 'Registers in the wrong semester', none: 'Every register has the semester of its date.', fix: 'Open the semester dates', href: '/manage/years',
      why: 'These classes count in the wrong semester until the dates and the registers agree.' },
    { key: 'rooms', icon: 'monitor', title: 'Rooms without a smart board', none: 'Every room has a smart board.', fix: 'Open smart boards', href: '/rooms/boards',
      why: 'The QR code and notices cannot be shown in these rooms.' }
  ];
  var data = null;
  var open = {};
  var find = '';

  var esc = function (v) { return global.escapeHtml(v === null || v === undefined ? '' : String(v)); };
  var page = function () { return document.getElementById('pg-data-health'); };
  function when(iso) {
    return new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  }
  function matches(row) {
    return !find || [row.title, row.detail, row.dept, row.message, row.page, row.where].join(' ').toLowerCase().indexOf(find) !== -1;
  }

  function card(o, rows, all, rowHtml) {
    var shown = open[o.key] ? rows : rows.slice(0, SHOW);
    return '<section class="card dh-card" aria-labelledby="dh-' + o.key + '">' +
      '<div class="card-hd"><div class="card-icon ' + (all ? 'amber' : 'green') + '"><re-icon icon="' + (all ? o.icon : 'check') + '"></re-icon></div>' +
      '<div class="dh-head"><h2 class="card-title" id="dh-' + o.key + '">' + esc(o.title) + '</h2><p class="card-desc">' + esc(all ? o.why : o.none) + '</p></div>' +
      '<b class="dh-count' + (all ? ' is-bad' : '') + '">' + all + '</b></div>' +
      (all ? (shown.length ? '<ul class="dh-list">' + shown.map(rowHtml).join('') + '</ul>' : '<p class="dh-none">Nothing here matches your search.</p>') : '') +
      (all ? '<div class="dh-foot">' + (rows.length > SHOW ? '<button type="button" class="btn btn-out btn-sm" data-dh-more="' + o.key + '" aria-expanded="' + Boolean(open[o.key]) + '">' +
        (open[o.key] ? 'Show less' : 'Show all ' + rows.length) + '</button>' : '<span></span>') +
        (o.href ? '<a class="btn btn-pri btn-sm" href="' + o.href + '">' + esc(o.fix) + '</a>' : '') + '</div>' : '') +
      '</section>';
  }
  function plainRow(r) {
    return '<li><span><b>' + esc(r.title) + '</b><small>' + esc(r.detail) + '</small></span>' + (r.dept ? '<em>' + esc(r.dept) + '</em>' : '') + '</li>';
  }
  function errorRow(e) {
    var times = e.count + (e.count === 1 ? ' time' : ' times') + ', last on ' + when(e.lastAt);
    return '<li><span><b>' + esc(e.kind === 'crash' ? 'Muster stopped and started again' : e.page || 'A page') + '</b><small>' + esc(e.message) + '</small>' +
      '<small>' + esc(times + (e.where ? ', ' + e.where : '')) + '</small></span></li>';
  }

  function drawLists() {
    page().querySelector('#dh-lists').innerHTML = CHECKS.map(function (c) {
      return card(c.key === 'rooms' && !data.totals.rooms ? Object.assign({}, c, { none: 'No rooms are saved yet.' }) : c, data[c.key].filter(matches), data[c.key].length, plainRow);
    }).join('') + card({ key: 'errors', icon: 'alert-triangle', title: 'Errors in the last 30 days', none: 'No page failed and Muster did not stop.',
      why: 'Send these lines to whoever looks after Muster. They hold no names.' }, data.errors.filter(matches), data.errors.length, errorRow);
  }
  function shell(body) {
    page().innerHTML = '<div class="page-hd dh-top"><div><h1 class="page-title"><re-icon icon="clipboard-list"></re-icon> Data health</h1>' +
      '<p class="page-sub" id="dh-sub" role="status">' + (data ? 'Checked ' + data.totals.classes + ' classes and ' + data.totals.rooms + ' rooms on ' + esc(when(data.checkedAt)) + '.' : 'What is missing in the college records.') + '</p></div>' +
      '<div class="dh-tools"><input type="search" class="dh-find" id="dh-find" placeholder="Search a class, subject or room" aria-label="Search the lists" value="' + esc(find) + '">' +
      '<button type="button" class="btn btn-out" id="dh-refresh"><re-icon icon="refresh" size="14"></re-icon> Check again</button></div></div>' + body;
  }
  function load() {
    shell(data ? '<div class="dh-grid" id="dh-lists" aria-busy="true"></div>' : '<div class="dh-grid" aria-busy="true">' + '<div class="card dh-card dh-wait"></div>'.repeat(4) + '</div>');
    if (data) drawLists();
    return global.apiCall('GET', '/api/system/data-health', null, { cache: false }).then(function (out) {
      data = out.data;
      shell('<div class="dh-grid" id="dh-lists"></div>');
      drawLists();
    }).catch(function (err) {
      data = null;
      shell('<div class="card dh-failed" role="alert"><p>' + esc(err.status === 403 ? err.message : 'The check did not finish.') + '</p>' +
        '<button type="button" class="btn btn-pri btn-sm" id="dh-refresh-2">Try again</button></div>');
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    page().addEventListener('click', function (e) {
      if (e.target.closest('#dh-refresh, #dh-refresh-2')) { load(); return; }
      var more = e.target.closest('[data-dh-more]');
      if (!more) return;
      var key = more.getAttribute('data-dh-more');
      open[key] = !open[key];
      drawLists();
      page().querySelector('[data-dh-more="' + key + '"]').focus();
    });
    page().addEventListener('input', function (e) {
      if (e.target.id !== 'dh-find' || !data) return;
      find = e.target.value.trim().toLowerCase();
      drawLists();
    });
  });

  global.dataHealthInit = load;
})(window);
