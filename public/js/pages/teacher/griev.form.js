/* public/js/pages/teacher/griev.form.js
 * The "Raise a grievance" popup (#mgriev) of the teacher portal. What it promises (who gets the ticket, by when,
 * which files fit) comes from the server: GET /api/grievances/link-options. Styles: css/teacher.grievance.css.
 * Loads after griev.js, which owns the ticket list and the API calls (window.TeacherGriev).
 */
(function () {
  'use strict';

  var G = window.MusterGriev;
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  /** Per category: an example title, what the details should say, and which records to offer first. */
  var ABOUT = {
    attendance: { title: 'Period 3 is locked for II CSE A', hint: 'Say the class, date and period, and what the register should show.' },
    timetable: { title: 'Two of my classes are at the same time on Monday', hint: 'Say the day, period and class, and what it should be instead.' },
    leave_sub: { title: 'No substitute for my leave on Friday', hint: 'Say the leave dates and what went wrong.', first: 'leave' },
    od: { title: 'OD for the symposium is still waiting', hint: 'Say which students, the dates and the event.' },
    facilities: { title: 'Projector is not working in Hall 204', hint: 'Say the room, what is broken and since when.' },
    behaviour: { title: 'Repeated disruption in II CSE B', hint: 'Say who, when and what happened, as you saw it.' },
    admin: { title: 'Experience certificate not received', hint: 'Say what you asked for, whom you asked and when.' },
    other: { title: 'What it is about, in a few words', hint: 'Say what happened and what you want done.' }
  };

  var el = function (id) { return document.getElementById(id); };
  var esc = function (s) { return window.escapeHtml(s === null || s === undefined ? '' : String(s)); };
  var form = function () { return el('gf-form'); };
  var picked = function (name) { var r = form().querySelector('input[name="' + name + '"]:checked'); return r ? r.value : ''; };

  var info = null;       // { links, due, hours, dept, files } once the server has answered
  var files = [];        // chosen files; the browser's own input cannot add to or drop from a choice
  var sending = false;

  /* ── Links that open the form filled in (?gsubj=&gcat=&gpriority=&gdetail=) ── */
  var PREFILL = { gsubj: 'subject', gcat: 'category', gpriority: 'priority', gdetail: 'detail' };
  function prefillFromUrl() {
    var params = new URLSearchParams(window.location.search);
    var out = {};
    Object.keys(PREFILL).forEach(function (id) {
      var value = (params.get(id) || params.get(PREFILL[id]) || '').trim();
      if (value) out[id] = value;
    });
    return Object.keys(out).length ? out : null;
  }
  // Read while loading: the router tidies the address before the form opens.
  var prefill = prefillFromUrl();

  function applyPrefill(given) {
    given = given || prefill || prefillFromUrl();
    prefill = null;
    if (!given) return false;
    ['gsubj', 'gdetail'].forEach(function (id) { if (given[id]) el(id).value = given[id]; });
    ['gcat', 'gpriority'].forEach(function (name) {
      form().querySelectorAll('input[name="' + name + '"]').forEach(function (r) { if (r.value === given[name]) r.checked = true; });
    });
    return true;
  }
  function tidyAddress() {
    var url = new URL(window.location.href);
    Object.keys(PREFILL).forEach(function (id) { url.searchParams.delete(id); url.searchParams.delete(PREFILL[id]); });
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }

  /* ── Words ── */
  function dayWords(date) { return DAYS[date.getDay()] + ' ' + G.shortDate(date); }
  function when(value) {
    var d = new Date(value);
    var days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
    var time = G.dateTime(d).split(', ')[1];
    return (days === 0 ? 'today' : days === 1 ? 'tomorrow' : dayWords(d)) + ', ' + time;
  }
  function workDays(days) {
    var sorted = days.slice().sort(function (a, b) { return a - b; });
    var inRow = sorted.length > 2 && sorted.every(function (d, i) { return i === 0 || d === sorted[i - 1] + 1; });
    return inRow ? DAYS[sorted[0]] + ' to ' + DAYS[sorted[sorted.length - 1]] : sorted.map(function (d) { return DAYS[d]; }).join(', ');
  }
  function handlers() { return info && info.dept ? 'the ' + info.dept + ' grievance admins and the Sudo Admins' : 'the Sudo Admins'; }
  function limits() { return (info && info.files) || { on: true, max: 3, maxMB: 5, types: ['pdf', 'jpg', 'png'] }; }
  function typeWords() {
    var names = limits().types.map(function (t) { return t.toUpperCase(); });
    return names.length > 1 ? names.slice(0, -1).join(', ') + ' or ' + names[names.length - 1] : names[0];
  }
  function sizeWords(bytes) { return bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'; }

  /* ── Keeping the form in step with what is chosen ── */
  function drawTrack() {
    var due = info && info.due[picked('gpriority') || 'Normal'];
    var stop = function (strong, words) { return '<li><b>' + esc(strong) + '</b><span>' + esc(words) + '</span></li>'; };
    el('gf-track').innerHTML = stop('Right away', 'It goes to ' + (info ? handlers() : 'the grievance admins') + '.') +
      stop(due ? 'By ' + when(due.replyBy) : 'Then', 'You get a first reply.') +
      stop(due ? 'By ' + when(due.resolveBy) : 'After that', 'It is solved, or you are told why not.');
    el('gf-hours').textContent = info ? 'Target times, counted in working hours: ' + workDays(info.hours.days) + ', ' + info.hours.from + ' to ' + info.hours.to + '.' : '';
  }
  function drawLinks() {
    var select = el('glink');
    var links = info ? info.links : [];
    var group = function (kind, name) {
      var rows = links.filter(function (o) { return o.kind === kind; });
      return !rows.length ? '' : '<optgroup label="' + name + '">' + rows.map(function (o) {
        var label = o.label.replace(/\d{4}-\d{2}-\d{2}/g, function (d) { return dayWords(new Date(d + 'T00:00:00')); });
        return '<option value="' + esc(o.kind + ':' + o.id) + '">' + esc(label) + '</option>';
      }).join('') + '</optgroup>';
    };
    var groups = [group('class_session', 'Your classes'), group('leave', 'Your leaves')];
    if ((ABOUT[picked('gcat')] || {}).first === 'leave') groups.reverse();
    var html = '<option value="">None</option>' + groups.join('');
    el('gf-link-field').hidden = Boolean(info && !links.length);
    if (select._html === html) return;
    var value = select.value;
    select.innerHTML = select._html = html;
    select.value = value;
    if (select.selectedIndex < 0) select.value = '';
  }
  function drawFiles() {
    var rules = limits();
    el('gf-files-rule').textContent = rules.on ? typeWords() + ', up to ' + rules.max + ' files of ' + rules.maxMB + ' MB' : 'Files cannot be attached right now. You can still raise it without them.';
    el('gfiles').accept = rules.types.map(function (t) { return t === 'jpg' ? '.jpg,.jpeg' : '.' + t; }).join(',');
    el('gfiles').disabled = !rules.on || files.length >= rules.max;
    el('gf-files').classList.toggle('is-off', el('gfiles').disabled);
    el('gf-file-list').innerHTML = files.map(function (f, i) {
      return '<li><span title="' + esc(f.name) + '">' + esc(f.name) + '</span><small>' + sizeWords(f.size) + '</small>' +
        '<button type="button" data-gf-drop="' + i + '" aria-label="Remove ' + esc(f.name) + '"><re-icon icon="x" size="12"></re-icon></button></li>';
    }).join('');
  }
  function sync() {
    var about = ABOUT[picked('gcat')];
    el('gsubj').placeholder = (about || ABOUT.other).title;
    el('gf-hint').textContent = (about || ABOUT.other).hint;
    var left = 4000 - el('gdetail').value.length;
    el('gf-left').textContent = left <= 300 ? left + ' characters left' : '';
    drawTrack();
    drawLinks();
  }

  /* ── Files ── */
  function addFiles(list) {
    var rules = limits();
    if (!rules.on) return;
    var refused = [];
    Array.prototype.forEach.call(list, function (f) {
      var ext = (f.name.split('.').pop() || '').toLowerCase().replace('jpeg', 'jpg');
      if (files.some(function (have) { return have.name === f.name && have.size === f.size; })) return;
      if (rules.types.indexOf(ext) === -1) refused.push(f.name + ' is not a ' + typeWords() + ' file.');
      else if (f.size > rules.maxMB * 1048576) refused.push(f.name + ' is ' + sizeWords(f.size) + '. The limit is ' + rules.maxMB + ' MB.');
      else if (files.length >= rules.max) refused.push(f.name + ' was not added. Only ' + rules.max + ' files fit.');
      else files.push(f);
    });
    problem('files', refused.join(' '));
    drawFiles();
  }

  /* ── Problems, shown where they are ── */
  function problem(field, words) {
    el('gf-err-' + field).textContent = words || '';
    var input = { subject: el('gsubj'), detail: el('gdetail') }[field];
    if (input) input.setAttribute('aria-invalid', words ? 'true' : 'false');
  }
  function firstProblem() {
    var title = el('gsubj').value.trim();
    problem('about', picked('gcat') ? '' : 'Choose what it is about.');
    problem('subject', title.length >= 5 ? '' : title ? 'Use at least 5 characters.' : 'Give it a title.');
    problem('detail', el('gdetail').value.trim() ? '' : 'Write the details.');
    if (!picked('gcat')) return form().querySelector('input[name="gcat"]');
    return title.length < 5 ? el('gsubj') : el('gdetail').value.trim() ? null : el('gdetail');
  }
  /** The popup drops its saved draft when it closes soon after a save click. Nothing was saved here, so keep it. */
  function keepDraft() { el('mgriev')._lastSaveActionAt = 0; }

  /* ── Sending ── */
  function send() {
    if (sending) return;
    el('gf-status').textContent = '';
    var wrong = firstProblem();
    if (wrong) { keepDraft(); wrong.focus(); return; }

    var body = new FormData();
    body.append('subject', el('gsubj').value.trim());
    body.append('detail', el('gdetail').value.trim());
    body.append('category', picked('gcat'));
    body.append('priority', picked('gpriority'));
    var link = el('glink').value.split(':');
    if (link.length === 2) { body.append('linkKind', link[0]); body.append('linkId', link[1]); }
    files.forEach(function (f) { body.append('files', f); });

    var button = el('gf-send');
    sending = true;
    button.disabled = true;
    button.textContent = files.length ? 'Sending files…' : 'Raising…';
    window.TeacherGriev.post('', body).then(function (ticket) {
      window.clearModalDraft('mgriev');
      showDone(ticket);
      window.TeacherGriev.refresh();
    }, function (err) {
      keepDraft();
      el('gf-status').textContent = err.status ? err.message : 'It was not sent. Check your connection and try again.';
    }).then(function () {
      sending = false;
      button.disabled = false;
      button.textContent = 'Raise grievance';
    });
  }

  function showDone(ticket) {
    var by = ticket.due && ticket.due.replyBy;
    el('gf-done-title').textContent = ticket.ticketNo + ' is raised';
    el('gf-done-text').textContent = 'It is with ' + handlers() + '.' + (by ? ' Expect a first reply by ' + when(by) + '.' : '');
    el('gf-open').setAttribute('data-gv-open', ticket.id);
    blank();
    screen(true);
    el('gf-done-title').focus();
  }
  function screen(done) {
    form().hidden = done;
    el('gf-done').hidden = !done;
    el('mgriev').querySelector('.modal').classList.toggle('is-done', done);
  }
  function blank() {
    files = [];
    form().reset();
    ['about', 'subject', 'detail', 'files'].forEach(function (f) { problem(f, ''); });
    el('gf-status').textContent = '';
  }

  /* ── Opening ── */
  function prepare() {
    return window.TeacherGriev.ask('/link-options').then(function (res) {
      info = Object.assign({ links: res.data }, res.meta);
      sync();
      drawFiles();
    }).catch(function () { /* the form works without the dates and records */ });
  }
  /**
   * Resolves once the popup is open. It waits for the first answer (at most `patience` ms), because a saved draft can
   * only pick its class again once the classes are listed. `given` fills fields: { gdetail, gsubj, gcat, gpriority, glink }.
   */
  function open(patience, given) {
    var ready = prepare();
    var wait = info ? Promise.resolve() : Promise.race([ready, new Promise(function (r) { setTimeout(r, patience); })]);
    return wait.then(function () {
      var kept = files;
      blank();       // the popup itself brings an unsaved draft back
      files = kept;  // a draft cannot hold files
      screen(false);
      var filled = applyPrefill(given);
      sync();
      if (given && given.glink) { el('glink').value = given.glink; if (el('glink').selectedIndex < 0) el('glink').value = ''; }
      drawFiles();
      window.openModal('mgriev');
      if (filled && !given) tidyAddress();
      setTimeout(sync, 150); // after the draft is back
    });
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-gv-new],[data-gf-drop],#gf-open,.muster-draft-discard-btn');
    if (!t) return;
    if (t.hasAttribute('data-gv-new')) open(600);
    else if (t.hasAttribute('data-gf-drop')) { files.splice(Number(t.getAttribute('data-gf-drop')), 1); problem('files', ''); drawFiles(); el('gfiles').focus(); }
    else if (t.id === 'gf-open') window.closeModal('mgriev');
    else if (el('mgriev').classList.contains('open')) { files = []; sync(); drawFiles(); } // the popup put the fields back itself
  });
  document.addEventListener('DOMContentLoaded', function () {
    var f = form();
    f.addEventListener('submit', function (e) { e.preventDefault(); send(); });
    f.addEventListener('input', function (e) {
      if (e.target.id === 'gfiles') return;
      var field = { gcat: 'about', gsubj: 'subject', gdetail: 'detail' }[e.target.name];
      if (field) problem(field, '');
      sync();
    });
    el('gfiles').addEventListener('change', function () { addFiles(this.files); this.value = ''; });
    ['dragover', 'dragleave', 'drop'].forEach(function (type) {
      f.addEventListener(type, function (e) {
        if (!e.dataTransfer || Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') === -1) return;
        e.preventDefault(); // a file dropped beside the box must not replace the page
        el('gf-files').classList.toggle('is-over', type === 'dragover' && limits().on);
        if (type === 'drop') addFiles(e.dataTransfer.files);
      });
    });
  });

  window.openGrievanceForm = open;
  window.prepareGrievanceForm = prepare;
})();
