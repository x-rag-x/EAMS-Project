/**
 * public/js/shared/phonePortal.shared.js
 * The staff portals on a phone (720px and narrower). The look is css/phone.portal.css; on a wider screen nothing here
 * runs and nothing stays behind in the page.
 *
 *   Top bar     menu button, name of the open page, search, bell. Everything else moves into the "More" menu. The
 *               elements themselves move, so their ids, handlers and live texts keep working, and they move back.
 *   Tables      a row becomes a card: its name, two or three facts, its status and buttons. The rest is behind "Details".
 *   Long lists  MusterPhone.part() and MusterPhone.moreButton(): 20 at a time.
 *
 * The student and the teacher page have their own phone layout (mobileShell.shared.js) and do not load this file.
 */
(function () {
  'use strict';
  if (window.MusterPhone) return;

  var STEP = 20;
  var media = window.matchMedia('(max-width: 720px)');
  var on = false;
  var undo = [];     // puts the top bar back, last step first
  var watchers = [];

  function make(tag, cls, inner) { var el = document.createElement(tag); if (cls) el.className = cls; if (inner) el.innerHTML = inner; return el; }
  function line(d) { return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; }
  var ICON = {
    search: line('<circle cx="11" cy="11" r="7"></circle><path d="M20 20l-4-4"></path>'),
    close: line('<path d="M6 6l12 12M18 6L6 18"></path>'),
    more: line('<path d="M12 5.5v.01M12 12v.01M12 18.5v.01" stroke-width="3"></path>')
  };
  function iconButton(cls, label, icon) {
    var b = make('button', 'phn-ib ' + cls, icon);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    return b;
  }

  // ── Top bar ──
  var STAYS = '.msb-toggle, .mbell, .ctrl-topbar-notif-btn, .ctrl-topbar-search-btn, .tb-icon[onclick*="toggleNotifDrop"], #tt-notif-bell-btn, .wf-top-searchbtn, .wm-slot';
  var GROUPS = '.topbar-left, .topbar-right, .topbar-title:has(.msb-toggle), .ctrl-topbar-left, .ctrl-topbar-right, .tt-dash-topbar-tools';
  var bar = null, nameEl = null, moreBtn = null, menu = null, searchBtn = null, searchField = null;

  /** The name of the open page, as the side menu calls it. */
  function pageName() {
    var last = location.pathname.split('/').pop();                  // these two have no item in the side menu
    if (last === 'notifications') return 'Notifications';
    if (last === 'profile') return 'My profile';
    var here = document.querySelectorAll('.msb [aria-current="page"]');
    var el = here[here.length - 1];
    if (!el) return '';
    var label = el.matches('.msb-mi') ? el : el.querySelector('.msb-lbl');   // Logs writes "Loading…" over the whole item
    return label ? label.textContent.trim() : '';
  }
  function showName() {
    var name = pageName();
    if (name && nameEl && nameEl.textContent !== name) nameEl.textContent = name;
  }

  function kindOf(node) {
    if (node.nodeType === 3 || node.matches('.topbar-title, .topbar-view-title, .topbar-badge, #topbar-tag, re-icon, .reicon-wrap')) return 'title';
    if (node.matches('.tt-sync-badge')) return 'info';
    return node.matches('button, a, select, [onclick]') || node.querySelector('button, a, select, input') ? 'act' : 'info';
  }
  /** Moves a node into `box` and remembers its place. */
  function move(node, box) {
    var place = document.createComment('phone');
    node.parentNode.insertBefore(place, node);
    box.appendChild(node);
    undo.push(function () { place.parentNode.replaceChild(node, place); });
  }

  function buildBar() {
    bar = document.querySelector('.mc .topbar, .mc .ctrl-topbar');
    if (!bar || !bar.querySelector('.msb-toggle')) { bar = null; return; }
    bar.classList.add('phn-bar');

    nameEl = make('p', 'phn-name');
    menu = make('div', 'phn-more');
    menu.id = 'phn-more';
    menu.hidden = true;
    var box = { title: make('div', 'phn-more-title'), info: make('div', 'phn-more-info'), act: make('div', 'phn-more-act') };
    [box.title, box.info, box.act].forEach(function (b) { menu.appendChild(b); });

    searchField = bar.querySelector('input[type="search"]');
    bar.querySelectorAll(GROUPS).forEach(function (group) {
      [].slice.call(group.childNodes).forEach(function (node) {
        if (node.nodeType === 8 || (node.nodeType === 3 && !node.textContent.trim())) return;
        if (node === searchField || (node.nodeType === 1 && (node.matches(STAYS) || node.matches(GROUPS)))) return;
        move(node, box[kindOf(node)]);
      });
    });

    var end = make('div', 'phn-end');
    if (searchField) {
      searchField.classList.add('phn-field');
      searchBtn = iconButton('phn-search', 'Search', ICON.search);
      searchBtn.setAttribute('aria-expanded', 'false');
      searchBtn.addEventListener('click', function () { search(!bar.classList.contains('phn-searching')); });
      end.appendChild(searchBtn);
    }
    moreBtn = iconButton('phn-more-btn', 'More', ICON.more);
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.setAttribute('aria-controls', 'phn-more');
    moreBtn.addEventListener('click', function () { openMenu(menu.hidden); });
    // a menu with only the date in it helps nobody: the phone shows the date itself
    if (![].some.call(menu.querySelectorAll('.phn-more-title > *, .phn-more-info > *, .phn-more-act > *'), function (e) { return e.id !== 'tdt-label'; })) moreBtn.hidden = true;
    var right = bar.querySelector('.topbar-right, .ctrl-topbar-right');    // before the bell: Tab follows what the eye sees
    bar.insertBefore(nameEl, right);
    bar.insertBefore(end, right);
    bar.appendChild(moreBtn);
    bar.appendChild(menu);
    menu.addEventListener('click', function (e) { if (e.target.closest('button, a, [onclick]') && !e.target.closest('.env-toggle-wrapper')) openMenu(false); });
    menu.addEventListener('focusout', function (e) { if (e.relatedTarget && e.relatedTarget !== moreBtn && !menu.contains(e.relatedTarget)) openMenu(false); });
    showName();

    var side = document.querySelector('.msb');
    if (side) watch(side, showName, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-current'] });
  }

  function openMenu(show, focusBack) {
    if (!menu || menu.hidden === !show) return;
    menu.hidden = !show;
    moreBtn.setAttribute('aria-expanded', String(show));
    if (show) search(false);
    else if (focusBack) moreBtn.focus();
  }
  function search(show, focusBack) {
    if (!searchField || bar.classList.contains('phn-searching') === show) return;
    bar.classList.toggle('phn-searching', show);
    searchBtn.setAttribute('aria-expanded', String(show));
    searchBtn.setAttribute('aria-label', show ? 'Close search' : 'Search');
    searchBtn.innerHTML = show ? ICON.close : ICON.search;
    if (show) { openMenu(false); searchField.focus(); return; }
    if (searchField.value) { searchField.value = ''; searchField.dispatchEvent(new Event('input', { bubbles: true })); }
    if (focusBack) searchBtn.focus();
  }

  // ── Tables ──
  var TABLES = 'table.tbl, table.data-table, table.stx-table, table.ug-table, table.yr-tbl, table.sm-table, table.pa-tbl, table.arc-table, table.bc-hist-table, table.ec-history-table, table.ss-table, table.tr-table';
  // Real grids and tables that are as narrow as a phone already; popups are phase 3 of the plan
  var NOT = '.modal-bg table, .modal-backdrop table, .drawer table, .mg-rights table, .lv-matrix, .stx-skel-table, #pg-dash table, .mob table';
  /** Table id, or id of its body: "name on the card | fact | fact | fact", by the start of the table's own headings. A table
      that is not here shows its first column and the next two. */
  var FACTS = {
    'defaulters-table': 'Student Name | Class | Attendance % | To reach',
    'exam-elig-tbody': 'Student | Class | Current %',
    'records-table': 'Class | Period | Subject | Present',
    'atl-students': 'Name | Class | Attendance',
    'atl-departments': 'Department | Attendance | Below',
    'daily-rpt-table': 'Section | Held | Late | Present %',
    'punct-rpt-table': 'Faculty | Conducted | On-Time',
    'monthly-rpt-table': 'Class | Days | Attendance %',
    'sem-rpt-table': 'Subject Name | Classes Held | Attendance %',
    'weekly-rpt-table': 'Date | Held | Overdue | Average',
    'subjects-rpt-table': 'Subject Name | Sessions | Average',
    'mg-tbody': 'Class | Advisor | Marked today | Waiting',
    'part-roster-table': 'Student | Event | Dates',
    'part-events-table': 'Event | Dates | Participants',
    'part-students-table': 'Student | Class | Total',
    'part-queue-table': 'Student | Event | Dates',
    'leaves-data-table': 'Applicant | Date Range | Type',
    'faculty-table': "Name | Today's | Workload",
    'fl-pending-table': 'Faculty | Dates | Type',
    'fl-today-table': 'Class | Period | Original | Substitute',
    'fl-unresolved-table': 'Class | Date | Period | Faculty',
    'audit-log-table': 'Action | Who | When',
    'dept-policy-history-table': 'Revision | Effective | Revised By',
    'tbody-maintenance-list': 'Unit | Block | Reason',
    'tbody-boards-awaiting': 'Board | Device | Requested',
    'tbody-boards-list': 'Board | Installed | Block',
    'tbody-hall-shifts': 'Class | Date | Suggested',
    'tbody-audit-logs': 'Action | Actor | Timestamp',
    'ttbl-body': 'Name | Department | Designation',
    'inst-history-tbody': 'Faculty | Role | Date',
    'arb-dept': 'Class | Subject | %',
    'arb-overall': 'Department | Students | Overall',
    'arb-student': 'Name | Reg No | Overall',
    'trust-students-tbody': 'Student | Class | Trust score | Phone',
    'trust-windows-tbody': 'Target | Start | End',
    'trust-queues-tbody': 'Student | Type | Submitted',
    'trust-disputes-tbody': 'Student | Event | Penalty',
    'trust-cases-tbody': 'Students | Signals | Detected',
    'trust-history-tbody': 'Student | Kind | Issued At',
    'ug-table': 'User | Reg. Number | Class',
    'bc-history-tbody': 'Message | Audience | Sent',
    'exams-tbody': 'Title | Start | Timing',
    'hall-summary-tbody': 'Hall | Date | Present | Absent',
    'regulations-tbody': 'Regulation | Code | Min',
    'years-tbody': 'Academic | Effective | Status',
    'history-table': 'Report | Date | Format',
    'ss-rows': 'What | Who | When'
  };
  var STATUS = /^(status|status band|band|stage|severity|role & status)$/i;
  var ACTIONS = /^(actions?|decision|view|manage|remove)$/i;

  /** One letter for each column: c tick box, t name on the card, f fact, s status, a buttons, x behind "Details". */
  function plan(table) {
    var head = table.tHead && table.tHead.rows[table.tHead.rows.length - 1];
    if (!head) return null;
    var ths = [].slice.call(head.cells);
    var key = ths.map(function (h) { return h.textContent; }).join('|');
    if (table._phnPlan && table._phnPlan.key === key) return table._phnPlan;
    var names = ths.map(function (h) { return h.textContent.replace(/[↕↑↓▲▼]/g, '').replace(/\s+/g, ' ').trim(); });
    var kinds = names.map(function (n, i) {
      if (ths[i].querySelector('input[type="checkbox"]')) return 'c';
      if (STATUS.test(n)) return 's';
      if (ACTIONS.test(n) || (!n && i === names.length - 1)) return 'a';
      return 'x';
    });
    var body = table.tBodies[0];
    var wanted = (FACTS[table.id] || FACTS[body && body.id] || '').split('|').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
    if (wanted.length) {
      wanted.forEach(function (w, n) {
        var i = names.findIndex(function (h, at) { return kinds[at] !== 'f' && kinds[at] !== 't' && h.toLowerCase().indexOf(w) === 0; });
        if (i >= 0) kinds[i] = n ? 'f' : 't';
      });
    }
    if (kinds.indexOf('t') < 0) {
      var free = kinds.map(function (k, i) { return k === 'x' && names[i] && names[i] !== '#' ? i : -1; }).filter(function (i) { return i >= 0; });
      free.slice(0, 3).forEach(function (i, n) { kinds[i] = n ? 'f' : 't'; });
    }
    names.forEach(function (n, i) { if (n === '#') kinds[i] = 'n'; });
    ths.forEach(function (h, i) { h.classList.toggle('phn-pick', kinds[i] === 'c' || h.hasAttribute('onclick') || Boolean(h.querySelector('button'))); });
    table._phnPlan = {
      key: key, names: names, kinds: kinds,
      picks: ths.some(function (h) { return h.classList.contains('phn-pick'); }),
      sorts: ths.some(function (h, i) { return kinds[i] !== 'c' && h.classList.contains('phn-pick'); })
    };
    return table._phnPlan;
  }
  function cardRow(row, p) {
    if (row._phn) return;
    row._phn = true;
    if (row.cells.length !== p.kinds.length) { row.classList.add('phn-note'); return; }  // "No records", "Show 20 more"
    var hidden = false;
    [].forEach.call(row.cells, function (td, i) {
      td.classList.add('phn-' + p.kinds[i]);
      td.setAttribute('data-phn', p.names[i]);
      if (p.kinds[i] === 'x' && td.textContent.trim()) hidden = true;
    });
    if (!hidden || row.classList.contains('ui-skeleton-tr') || !row.textContent.trim()) return;
    var cell = make('td', 'phn-d'), b = make('button', 'phn-details');
    b.type = 'button';
    b.textContent = 'Details';
    b.setAttribute('aria-expanded', 'false');
    b.addEventListener('click', function (e) {
      e.stopPropagation();                                          // the row itself may open a record
      var open = row.classList.toggle('phn-open');
      b.textContent = open ? 'Less' : 'Details';
      b.setAttribute('aria-expanded', String(open));
    });
    cell.appendChild(b);
    row.appendChild(cell);
  }
  /** A row of tabs that is wider than the phone scrolls: the open tab comes into view, once for each choice. */
  function showOpenTabs() {
    document.querySelectorAll('.mc .exec-sw, .mc .tab-bar').forEach(function (row) {
      var tab = row.querySelector('.act, .active');
      if (!tab || row._phnTab === tab || !row.offsetWidth) return;
      row._phnTab = tab;
      if (row.scrollWidth > row.clientWidth) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
    });
  }
  function cards() {
    asked = 0;
    if (!on) return;
    showName();
    showOpenTabs();
    document.querySelectorAll(TABLES).forEach(function (table) {
      if (table.matches(NOT)) return;
      var p = plan(table);
      if (!p) return;
      table.classList.add('phn-cards');
      table.classList.toggle('phn-picks', p.picks);
      table.classList.toggle('phn-sorts', p.sorts);
      [].forEach.call(table.tBodies, function (body) { [].forEach.call(body.rows, function (row) { cardRow(row, p); }); });
    });
  }
  function plainTables() {
    document.querySelectorAll('.phn-d').forEach(function (td) { td.remove(); });
    document.querySelectorAll('.phn-cards').forEach(function (table) {
      table.classList.remove('phn-cards', 'phn-picks', 'phn-sorts');
      table._phnPlan = null;
      table.querySelectorAll('.phn-pick').forEach(function (th) { th.classList.remove('phn-pick'); });
      table.querySelectorAll('tbody tr').forEach(function (row) {
        row._phn = false;
        row.classList.remove('phn-open', 'phn-note');
        [].forEach.call(row.cells, function (td) { td.className = td.className.replace(/\s*\bphn-[a-z]\b/g, ''); td.removeAttribute('data-phn'); });
      });
    });
  }
  var asked = 0;
  function askCards() { if (!asked) asked = requestAnimationFrame(cards); }

  // ── Long lists ──
  var lists = {};
  /**
   * The part of a long list to draw: all of it on a computer, the first 20 on a phone.
   * `draw` draws the list again when the person asks for more, or when the screen becomes wide or narrow.
   */
  function part(key, all, draw) {
    var l = lists[key] || (lists[key] = { n: STEP, of: 0 });
    if (l.of !== all.length) { l.n = STEP; l.of = all.length; }     // another filter: from the top
    l.draw = draw;
    return on ? all.slice(0, l.n) : all;
  }
  /** The button to put under the list, or '' when all of it is shown. */
  function moreButton(key) {
    var l = lists[key];
    if (!on || !l || l.of <= l.n) return '';
    var left = l.of - l.n;
    return '<button type="button" class="phn-load" data-phn-load="' + key + '">Show ' + Math.min(STEP, left) + ' more <span>' + l.n + ' of ' + l.of + ' shown</span></button>';
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-phn-load]');
    if (b) {
      var l = lists[b.getAttribute('data-phn-load')];
      l.n += STEP;
      l.draw();
      var next = [].find.call(document.querySelectorAll('[data-phn-load="' + b.getAttribute('data-phn-load') + '"]'), function (n) { return n.offsetWidth; });
      if (next) next.focus({ preventScroll: true });
      return;
    }
    if (on && menu && !menu.hidden && !e.target.closest('.phn-more, .phn-more-btn')) openMenu(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !on || !bar) return;
    if (!menu.hidden) openMenu(false, true);
    else if (bar.classList.contains('phn-searching')) search(false, true);
  });

  // ── On and off ──
  function watch(el, fn, what) { var o = new MutationObserver(fn); o.observe(el, what); watchers.push(o); }
  function redrawLists() { Object.keys(lists).forEach(function (k) { if (lists[k].draw && lists[k].of > STEP) lists[k].draw(); }); }
  function start() {
    if (on) return;
    on = true;
    buildBar();
    cards();
    var main = document.querySelector('.mc');
    if (main) watch(main, askCards, { subtree: true, childList: true });
    redrawLists();
  }
  function stop() {
    if (!on) return;
    on = false;
    watchers.forEach(function (o) { o.disconnect(); });
    watchers = [];
    plainTables();
    if (bar) {
      undo.reverse().forEach(function (step) { step(); });
      undo = [];
      bar.querySelectorAll('.phn-name, .phn-end, .phn-more-btn, .phn-more').forEach(function (el) { el.remove(); });
      bar.classList.remove('phn-bar', 'phn-searching');
      if (searchField) searchField.classList.remove('phn-field');
      bar = nameEl = moreBtn = menu = searchBtn = searchField = null;
    }
    redrawLists();
  }
  function follow() { if (media.matches) start(); else stop(); }

  window.MusterPhone = { isOn: function () { return on; }, part: part, moreButton: moreButton };
  media.addEventListener('change', follow);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', follow); else follow();
})();
