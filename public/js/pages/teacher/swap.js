/* public/js/pages/teacher/swap.js
 * "Swap with a colleague" in My Schedule (Day view): two teachers take each other's class once. The button and the line
 * under a class are drawn by substitute.js; this file has the popup (#m-class-swap) and the requests (/api/swaps).
 */
(function (global) {
  'use strict';

  var L = global.TaLogic;
  var open = null;    // { date, block, people, classes }
  var requests = [];  // unanswered swaps from and to this teacher
  var asked = 0, askedFor = 0; // only the newest search counts
  var sending = false;

  var el = function (id) { return document.getElementById(id); };
  var esc = function (s) { return global.escapeHtml(s === null || s === undefined ? '' : String(s)); };
  var api = function (method, url, body) { return global.TeacherMaterials.api(url, body ? { method: method, body: body } : { method: method }); };
  var when = function (c) { return L.longDate(c.date).slice(0, 3) + ' ' + L.dmy(c.date) + ', ' + L.periodLabel(c.periods) + ', ' + L.fmt12(c.start); };
  var keyOf = function (c) { return c.date + '|' + c.classId + '|' + c.periods[0]; };
  var says = function (err, fallback) { return err && err.status ? err.message : fallback; };

  function load() {
    return api('GET', '/api/swaps/mine?_t=' + Date.now()).then(function (res) { requests = (res && res.data) || []; })
      .catch(function () { requests = []; /* staff leave is switched off, or no connection: only the line is missing */ });
  }
  function requestFor(date, b) {
    return requests.find(function (r) { return r.own.date === date && r.own.classId === b.classId && r.own.periods.indexOf(b.first) !== -1; });
  }

  function statusHtml(date, b) {
    var r = b.role === 'substitute' ? null : requestFor(date, b);
    if (!r) return '';
    var other = r.other.className + ', ' + when(r.other);
    return '<div class="pl-ask"><re-icon icon="repeat" size="15"></re-icon><div><p>' +
      esc(r.asked ? r.name + ' was asked to swap this class for ' + other + '. No answer yet.' : r.name + ' offers ' + other + ' for this class.') + '</p></div>' +
      (r.asked ? '<button type="button" class="tm-link" data-cls-act="swap-withdraw" data-swap="' + esc(r.id) + '">Withdraw request</button>'
        : '<button type="button" class="tm-link" data-cls-act="swap-answer">Answer in Notifications</button>') + '</div>';
  }

  function withdraw(btn) {
    global.withBtn(btn, { busy: 'Withdrawing…', done: 'Withdrawn' }, function () {
      return api('POST', '/api/swaps/' + encodeURIComponent(btn.getAttribute('data-swap')) + '/withdraw', {}).then(global.ClassActions.refresh);
    }).catch(function (err) { global.dbToast(says(err, 'It was not withdrawn. Check your connection and try again.'), 'error'); });
  }

  // ── Popup ──

  function problem(field, words) {
    el('sw-err-' + field).textContent = words || '';
    if (field === 'reason') el('sw-reason').setAttribute('aria-invalid', words ? 'true' : 'false');
  }
  function checked(name) { var r = el('sw-form').querySelector('input[name="' + name + '"]:checked'); return r ? r.value : ''; }
  function chosen() { return ((open && open.people) || []).find(function (t) { return t.trackId === checked('sw-who'); }); }
  function chosenClass() { return ((open && open.classes) || []).find(function (c) { return keyOf(c) === checked('sw-class'); }); }
  function row(name, value, on, title, small) {
    return '<label class="sb-row"><input type="radio" name="' + name + '" value="' + esc(value) + '"' + (on ? ' checked' : '') + '><span><b>' + esc(title) + '</b><small>' + esc(small) + '</small></span></label>';
  }
  function failed(list, err, what) {
    el(list).innerHTML = '<p class="sb-none">' + esc(says(err, 'Could not load this. Check your connection.')) + ' <button type="button" class="tm-link" data-sw-retry="' + what + '">Try again</button></p>';
  }

  function drawPeople() {
    var find = el('sw-search').value.trim().toLowerCase(), picked = chosen();
    var shown = open.people.filter(function (t) { return t === picked || (t.fullName + ' ' + t.deptCode + ' ' + t.department).toLowerCase().indexOf(find) !== -1; });
    el('sw-count').textContent = open.people.length ? open.people.length + ' free in ' + open.block.label : '';
    el('sw-people').innerHTML = shown.map(function (t) {
      return row('sw-who', t.trackId, t === picked, t.fullName, [t.deptCode || t.department, t.workloadToday ? t.workloadToday + (t.workloadToday === 1 ? ' class' : ' classes') + ' that day' : 'no classes that day'].filter(Boolean).join(', '));
    }).join('') || '<p class="sb-none">' + (open.people.length ? 'Nobody free matches that search.' : 'Nobody is free in ' + esc(open.block.label) + '.') + '</p>';
  }

  function drawClasses() {
    var who = chosen();
    if (!who) { el('sw-classes').innerHTML = '<p class="sb-none">Choose a colleague first.</p>'; return; }
    el('sw-classes').innerHTML = open.classes.map(function (c) {
      return row('sw-class', keyOf(c), false, when(c), [c.className, c.subject, c.room].filter(Boolean).join(', '));
    }).join('') || '<p class="sb-none">You are not free for any class of ' + esc(who.fullName) + ' in the next two weeks. Choose someone else, or get a substitute.</p>';
  }

  function drawTrack() {
    var who = (chosen() || {}).fullName || 'Your colleague', c = chosenClass();
    var stop = function (strong, words) { return '<li><b>' + esc(strong) + '</b><span>' + esc(words) + '</span></li>'; };
    el('sw-track').innerHTML =
      stop('Right away', who + ' is asked.') +
      stop('They accept', who + ' takes this class, and you take ' + (c ? c.className + ', ' + when(c) : 'theirs') + '. Each of you takes that attendance.') +
      stop('Your HOD is told', 'The HOD can cancel the swap until the first of the two classes begins.');
  }

  function loadPeople() {
    var mine = ++asked, at = open;
    el('sw-people').innerHTML = '<div class="tm-sk"></div><div class="tm-sk"></div>';
    el('sw-count').textContent = '';
    global.ClassActions.findPeople(at.date, at.block, []).then(function (people) {
      if (mine !== asked) return;
      at.people = people;
      drawPeople();
    }).catch(function (err) { if (mine === asked) failed('sw-people', err, 'people'); });
  }
  function loadClasses() {
    var mine = ++askedFor, at = open, who = chosen();
    at.classes = [];
    if (!who) { drawClasses(); return; }
    el('sw-classes').innerHTML = '<div class="tm-sk"></div><div class="tm-sk"></div>';
    api('GET', '/api/swaps/classes?with=' + encodeURIComponent(who.trackId) + '&date=' + at.date + '&classId=' + at.block.classId + '&period=' + at.block.first + '&_t=' + Date.now()).then(function (res) {
      if (mine !== askedFor) return;
      at.classes = res.data.classes;
      drawClasses();
    }).catch(function (err) { if (mine === askedFor) failed('sw-classes', err, 'classes'); });
  }

  function openPopup(date, b, text) {
    open = { date: date, block: b, people: [], classes: [] };
    askedFor++;
    el('sw-form').reset();
    ['who', 'class', 'reason'].forEach(function (f) { problem(f, ''); });
    el('sw-status').textContent = '';
    el('sw-what').textContent = text;
    el('sw-people').innerHTML = '';
    drawClasses();
    drawTrack();
    loadPeople();
    global.openModal('m-class-swap');
  }

  function send() {
    if (sending) return;
    var who = chosen(), theirs = chosenClass(), reason = el('sw-reason').value.trim(), at = open;
    el('sw-status').textContent = '';
    problem('who', who ? '' : 'Choose a colleague.');
    problem('class', !who || theirs ? '' : 'Choose the class you take.');
    problem('reason', reason ? '' : 'Say why you want to swap.');
    if (!who || !theirs || !reason) {
      (!who ? el('sw-search') : !theirs ? el('sw-form').querySelector('input[name="sw-class"]') || el('sw-search') : el('sw-reason')).focus();
      return;
    }
    var btn = el('sw-send');
    sending = true;
    btn.disabled = true;
    btn.textContent = 'Sending…';
    api('POST', '/api/swaps', {
      with: who.trackId, reason: reason,
      give: { date: at.date, classId: at.block.classId, period: at.block.first },
      take: { date: theirs.date, classId: theirs.classId, period: theirs.periods[0] }
    }).then(function () {
      global.closeModal('m-class-swap');
      global.dbToast('Request sent to ' + who.fullName + '.', 'success');
      return global.ClassActions.refresh();
    }, function (err) {
      el('sw-status').textContent = says(err, 'It was not sent. Check your connection and try again.');
    }).then(function () {
      sending = false;
      btn.disabled = false;
      btn.textContent = 'Send request';
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var f = el('sw-form');
    f.addEventListener('submit', function (e) { e.preventDefault(); send(); });
    f.addEventListener('input', function (e) {
      if (e.target.id === 'sw-search') { if (open) drawPeople(); return; }
      if (e.target.name === 'sw-who') { problem('who', ''); problem('class', ''); loadClasses(); }
      if (e.target.name === 'sw-class') problem('class', '');
      if (e.target.id === 'sw-reason') { problem('reason', ''); return; }
      drawTrack();
    });
    f.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.id === 'sw-search') e.preventDefault(); });
    f.addEventListener('click', function (e) {
      var again = e.target.closest('[data-sw-retry]');
      if (again) (again.getAttribute('data-sw-retry') === 'people' ? loadPeople : loadClasses)();
    });
  });

  global.ClassSwap = { load: load, requestFor: requestFor, statusHtml: statusHtml, withdraw: withdraw, openPopup: openPopup };
})(window);
