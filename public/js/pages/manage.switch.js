/* global fmtDate, isManageReadOnly */ // manage.page.js
// Manage > Years: the switch of a batch to its next semester. The form that books it, the card that shows what is
// missing and each step while it runs, and the popup that changes a booked or running first day.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var esc = function (v) { return window.escapeHtml(v == null ? '' : String(v)); };
  var ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
  var DAY = 86400000;
  var POLL_MS = 4000;
  var STATE = { scheduled: ['Booked', 'ok'], running: ['Running', 'now'], blocked: ['Blocked', 'bad'], stopped: ['Stopped', 'bad'], done: ['Done', 'ok'] };
  var STEP = {
    lock: 'Close the portal', check: 'Check every class once more', backup: 'Make a backup', results: 'Save the results of the old semester', 'switch': 'Move the classes', assignments: 'End the old assignments',
    deploy: 'Publish the new timetables', trust: 'Start trust scores again', ahead: 'Clear swaps and substitutes ahead', refresh: 'Calculate attendance', verify: 'Compare the counts',
    'undo-trust': 'Bring back trust scores', 'undo-timetable': 'Bring back the timetables', 'undo-assignments': 'Bring back the assignments', 'undo-switch': 'Move the classes back', 'undo-refresh': 'Calculate attendance'
  };
  var FORWARD = Object.keys(STEP).slice(0, 11);
  var BACK = Object.keys(STEP).slice(11);
  var FIX = { SUBJECTS: ['/manage/subjects', 'Open subjects'], TIMETABLE: ['/timetable/workspaces', 'Open timetable'], SLOTS: ['/timetable/workspaces', 'Open timetable'], CLASH: ['/timetable/workspaces', 'Open timetable'] };

  var list = [];
  var ready = {};
  var timer = null;
  var wasRunning = false;

  function isSudo() {
    try { return Boolean(((JSON.parse(sessionStorage.getItem('eams_access')) || {}).flags || {}).isSudo); } catch (_) { return false; }
  }
  function dayAfter(ymd, n) { return new Date(Date.parse(ymd + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10); }
  /** 3 January, 8:00 PM */
  function clock(value) {
    return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' }) + ', ' +
      new Date(value).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
  }
  function hours(start, end) {
    var m = Math.round((new Date(end) - new Date(start)) / 60000);
    return m % 60 ? (m > 60 ? Math.floor(m / 60) + ' h ' : '') + m % 60 + ' min' : m / 60 + (m === 60 ? ' hour' : ' hours');
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many || one + 's'); }
  /** The button is busy while this runs. The form decides what it says afterwards. */
  function busy(button, text, task) {
    var before = button.textContent;
    button.disabled = true;
    button.textContent = text;
    return task().finally(function () { button.disabled = false; if (button.textContent === text) button.textContent = before; });
  }
  function call(id, action) { return '/rollovers/' + encodeURIComponent(id) + (action ? '/' + action : ''); }
  window.termClock = clock;

  // ---- What is missing, class by class ----

  function classesHtml(classes, canPlan, of) {
    var byDept = {};
    classes.forEach(function (c) { (byDept[c.deptName || 'Department'] = byDept[c.deptName || 'Department'] || []).push(c); });
    return Object.keys(byDept).sort().map(function (dept) {
      var own = byDept[dept];
      var ok = own.filter(function (c) { return !c.problems.length; }).length;
      return '<details class="sw-dept" data-key="' + esc((of || '') + dept) + '"' + (ok < own.length ? ' open' : '') + '><summary><strong>' + esc(dept) + '</strong><span class="sw-count' + (ok < own.length ? ' bad' : '') + '">' + ok + ' of ' + own.length + ' ready</span></summary><ul>' +
        own.map(function (c) {
          return '<li><span class="sw-class">' + esc(c.name) + '</span><span class="sw-notes">' + (c.problems.length ? c.problems.map(function (p) {
            return '<span class="sw-problem">' + esc(p.message) + (FIX[p.code] ? ' <a href="' + FIX[p.code][0] + '">' + FIX[p.code][1] + '</a>' : '') + '</span>';
          }).join('') : '<span class="sw-ready">Ready</span>') + c.warnings.map(function (text) { return '<span class="sw-warning">' + esc(text) + '</span>'; }).join('') + '</span>' +
            (canPlan ? '<button type="button" class="yr-pill-out yr-pill-sm" data-plan="' + esc(c.classId) + '">Hall and reps</button>' : '') + '</li>';
        }).join('') + '</ul></details>';
    }).join('');
  }

  // ---- The card of each switch ----

  function stepsHtml(r) {
    var done = {};
    r.steps.forEach(function (s) { done[s.key] = s; });
    // A switch that is taken back keeps the steps it had done
    var keys = r.direction === 'back' ? BACK : FORWARD;
    return '<ol class="sw-steps">' + keys.map(function (key) {
      var s = done[key] || { status: 'waiting' };
      var text = { done: 'Done', running: 'Running now', failed: 'Failed', waiting: 'Waiting' }[s.status] || s.status;
      return '<li class="is-' + esc(s.status) + '"' + (s.status === 'running' ? ' aria-current="step"' : '') + '><span>' + STEP[key] + '</span><em>' + text + '</em>' + (s.error ? '<p>' + esc(s.error) + '</p>' : '') + '</li>';
    }).join('') + '</ol>';
  }

  function buttonsHtml(r) {
    var out = [];
    var edit = !isManageReadOnly();
    var add = function (action, label, danger) { out.push('<button type="button" class="yr-pill-out' + (danger ? ' is-danger' : '') + '" data-do="' + action + '">' + label + '</button>'); };
    var waiting = r.status === 'scheduled' || r.status === 'blocked';
    if (edit && waiting) { add('move', r.status === 'blocked' ? 'Choose another day' : 'Change the date'); add('cancel', 'Cancel the switch'); }
    if (isSudo() && waiting && !(r.forced && r.forced.at)) add('force', 'Move without the classes that are not ready', true);
    if (isSudo() && r.status === 'stopped') add('resume', 'Continue');
    if (isSudo() && r.undoRefused === '') add('undo', 'Take the switch back', true);
    return out.join('');
  }

  function cardHtml(r) {
    var state = STATE[r.status] || [r.status, ''];
    var back = r.direction === 'back';
    var checks = ready[r.trackId];
    var missing = notReady(r);
    var line = r.status === 'scheduled' && r.window ? 'Muster closes on ' + clock(r.window.startTime) + ', for ' + hours(r.window.startTime, r.window.endTime) + '.'
      : r.status === 'blocked' ? 'The batch did not move, and nothing has changed. Attendance from ' + fmtDate(r.effectiveDate) + ' on is refused until it moves.'
        : r.status === 'stopped' ? 'Muster stays closed until a sudo admin continues or takes the switch back.'
          : r.status === 'running' ? 'Muster is closed until this is done.' : 'The semester runs since ' + fmtDate(r.effectiveDate) + '.';
    var forced = r.forced && r.forced.at && r.status !== 'done' ? '<p>It does not wait for classes that are not ready. ' + esc(r.forced.by) + ': ' + esc(r.forced.reason) + '</p>' : '';
    return '<article class="sw-card" data-id="' + esc(r.trackId) + '"><header><h3>' + esc(r.batch) + (back ? ' back from semester ' : ' to semester ') + r.semester + '<small>' + fmtDate(r.effectiveDate) + '</small></h3><span class="sw-state ' + state[1] + '">' + state[0] + '</span></header>' +
      '<p>' + esc(line) + '</p>' + forced + (r.error && r.status !== 'done' ? '<p class="sw-error" role="alert">' + esc(r.error) + '</p>' : '') +
      (r.status === 'scheduled' || r.status === 'blocked' ? (checks ? '<div class="sw-ready-hd">' + (missing ? missing + ' of ' + plural(checks.classes.length, 'class', 'classes') + ' not ready' : 'All ' + plural(checks.classes.length, 'class', 'classes') + ' ready') + '</div>' + classesHtml(checks.classes, !isManageReadOnly(), r.trackId) : '<p class="sw-loading">Checking the classes…</p>')
        : r.status === 'done' ? '' : stepsHtml(r)) +
      '<footer>' + buttonsHtml(r) + '</footer></article>';
  }

  function notReady(r) { return ready[r.trackId] ? ready[r.trackId].classes.filter(function (c) { return c.problems.length; }).length : 0; }

  /** The line at the top of the page: what cannot wait, and the state on the card of each batch. */
  function attention() {
    var lines = [];
    (window.termBatches || []).forEach(function (b) {
      var r = list.find(function (x) { return x.batch === b.batch && x.open; });
      var next = b.rows.find(function (x) { return x.semester === b.current + 1; });
      var state = '';
      if (r) {
        var total = ready[r.trackId] ? ready[r.trackId].classes.length : 0;
        var missing = notReady(r);
        state = r.status !== 'scheduled' ? STATE[r.status][0] : !total ? '' : missing ? (total - missing) + ' of ' + total + ' classes ready' : 'Ready';
        if (r.status === 'blocked' || r.status === 'stopped') lines.push([b.batch + ' did not move to semester ' + r.semester + '. ' + r.error, r.trackId]);
        else if (r.status === 'running') lines.push([b.batch + ' is changing semester now.', r.trackId]);
        else if (missing) lines.push([b.batch + ' moves to semester ' + r.semester + ' on ' + fmtDate(r.effectiveDate) + '. ' + missing + ' of ' + plural(total, 'class', 'classes') + ' not ready.', r.trackId]);
      } else if (next && next.status === 'planned') {
        state = 'Not booked';
        var days = Math.round((Date.parse(next.startDate) - Date.parse(new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10))) / DAY);
        if (days <= 14) lines.push(['Semester ' + next.semester + ' of ' + b.batch + ' is planned for ' + fmtDate(next.startDate) + ', but no switch is booked. The batch stays in semester ' + b.current + '.', '']);
      }
      var chip = document.querySelector('.yr-batch-card[data-batch="' + b.batch + '"] .yr-batch-state');
      if (chip) { chip.textContent = state; chip.classList.toggle('ok', state === 'Ready'); }
    });
    $('switch-attention').hidden = !lines.length;
    $('switch-attention').innerHTML = lines.map(function (l) {
      return '<p>' + esc(l[0]) + (l[1] ? ' <button type="button" class="sf-link" data-see="' + esc(l[1]) + '">See details</button>' : '') + '</p>';
    }).join('');
  }
  $('switch-attention').addEventListener('click', function (event) {
    var see = event.target.closest('[data-see]');
    var card = see && document.querySelector('.sw-card[data-id="' + see.dataset.see + '"]');
    if (card) card.scrollIntoView({ block: 'center' });
  });

  function render() {
    var closed = Array.from(document.querySelectorAll('.sw-dept:not([open])'), function (d) { return d.dataset.key; });
    $('switch-card').hidden = !list.length;
    $('switch-list').innerHTML = list.map(cardHtml).join('');
    document.querySelectorAll('.sw-dept').forEach(function (d) { if (closed.indexOf(d.dataset.key) >= 0) d.open = false; });
    attention();
  }

  /** The open switches, and the last one of a batch while it can still be taken back. */
  function load() {
    return apiCall('GET', '/rollovers').then(function (res) {
      var seen = {};
      var newest = res.data.filter(function (r) { if (seen[r.batch]) return false; seen[r.batch] = true; return true; });
      return Promise.all(newest.map(function (r) {
        var own = Object.assign({}, r);
        if (r.status !== 'done' && r.status !== 'stopped') return r.open ? own : null;
        if (!isSudo()) return r.open ? own : null;
        return apiCall('GET', call(r.trackId)).then(function (one) { own.undoRefused = one.data.undoRefused; return r.open || own.undoRefused === '' ? own : null; });
      }));
    }).then(function (rows) {
      list = rows.filter(Boolean);
      render();
      clearTimeout(timer);
      var running = list.some(function (r) { return r.status === 'running'; });
      if (running) timer = setTimeout(load, POLL_MS);
      else if (wasRunning) { wasRunning = false; window.loadTermDates(); return; }
      wasRunning = running;
      list.filter(function (r) { return r.status === 'scheduled' || r.status === 'blocked'; }).forEach(function (r) {
        apiCall('GET', call(r.trackId, 'readiness')).then(function (one) { ready[r.trackId] = one.data; render(); })
          .catch(function (err) { console.error('Error checking the classes:', err); });
      });
    }).catch(function (err) {
      console.error('Error loading the semester switches:', err);
      clearTimeout(timer);
      if (list.length) timer = setTimeout(load, POLL_MS); // the server may be busy with the switch itself
      else { $('switch-card').hidden = false; $('switch-list').innerHTML = '<p class="sw-error">The semester switches could not be loaded.</p>'; }
    });
  }
  window.loadSwitches = load;

  function again() { window.loadTermDates(); } // and the switches with them

  /** Asks for a reason, then sends it. */
  function withReason(button, r, action, ask) {
    return showPrompt(Object.assign({ defaultValue: '', required: true, requiredMessage: 'Write the reason. It is kept in the history.' }, ask)).then(function (reason) {
      if (reason === null || reason === false || reason === undefined) return null;
      return withBtn(button, { busy: 'Working…', done: 'Done' }, function () { return apiCall('POST', call(r.trackId, action), { reason: String(reason).trim() }); });
    });
  }
  var DO = {
    move: function (button, r) { openDates(r.batch, ((window.termBatches || []).find(function (b) { return b.batch === r.batch; }) || { rows: [] }).rows.find(function (x) { return x.semester === r.semester; })); },
    cancel: function (button, r) {
      return withReason(button, r, 'cancel', { title: 'Cancel the switch', message: 'Batch ' + r.batch + ' stays in its semester. Subjects, drafts and approved timetables are kept. Why?', confirmText: 'Cancel the switch', cancelText: 'Keep it' });
    },
    force: function (button, r) {
      return withReason(button, r, 'force', { title: 'Move without the classes that are not ready', message: 'Classes that are not ready move too, but their attendance stays closed until their timetable is published. ' + (r.status === 'blocked' ? 'The switch starts at once and closes Muster.' : 'The switch still waits for its window.') + ' Why?', confirmText: 'Move the batch', danger: true });
    },
    resume: function (button, r) { return withBtn(button, { busy: 'Starting…', done: 'Started' }, function () { return apiCall('POST', call(r.trackId, 'resume'), {}); }); },
    undo: function (button, r) {
      return withReason(button, r, 'undo', { title: 'Take the switch back', message: 'Muster closes, and batch ' + r.batch + ' goes back to its old semester with its old timetables, assignments, trust scores and locks. Swaps and substitutes that were cleared do not come back. Why?', confirmText: 'Take it back', danger: true });
    }
  };
  $('switch-list').addEventListener('click', function (event) {
    var plan = event.target.closest('[data-plan]');
    if (plan) { window.MusterClassPlan.open(plan.dataset.plan, { onSaved: load }); return; }
    var button = event.target.closest('[data-do]');
    if (!button) return;
    var r = list.find(function (x) { return x.trackId === button.closest('[data-id]').dataset.id; });
    var work = DO[button.dataset.do](button, r);
    if (work) work.then(function (res) { if (res) { dbToast(res.message, 'success'); again(); } }).catch(function (err) { dbToast('Nothing was changed', 'error', err); });
  });

  // ---- The form: batches, dates, window, review ----

  var step = 1;
  var batches = [];
  var plan = null;

  function field(id) { return $(id).value; }
  function chosen() { return Array.from(document.querySelectorAll('#sf-batches input:checked'), function (i) { return i.value; }); }
  function nextRow(b) { return b.rows.find(function (r) { return r.semester === b.current + 1; }) || { semester: b.current + 1 }; }

  window.openSwitchForm = function (batch) {
    batches = window.termBatches || [];
    plan = null;
    $('sf-batches').innerHTML = batches.map(function (b) {
      var next = nextRow(b);
      var why = b.current >= 8 ? 'Last semester. The batch goes to the archive after it.' : next.status === 'scheduled' ? 'Its switch is booked already.' : '';
      return '<label class="sf-batch' + (why ? ' is-off' : '') + '"><input type="checkbox" value="' + esc(b.batch) + '"' + (why ? ' disabled' : '') + (b.batch === batch ? ' checked' : '') + '><span><strong>' + esc(b.batch) + '</strong><small>' +
        (why ? esc(why) + (b.current >= 8 ? ' <a href="/control/archive">Open the archive</a>' : '') : 'Year ' + ROMAN[Math.ceil(b.current / 2)] + ', semester ' + b.current + ' to year ' + ROMAN[Math.ceil((b.current + 1) / 2)] + ', semester ' + (b.current + 1)) + '</small></span></label>';
    }).join('') || '<p class="mp-text">No classes yet.</p>';
    ['sf-start', 'sf-end', 'sf-window'].forEach(function (id) { $(id).value = ''; });
    $('sf-minutes').value = '120';
    go(1);
    openModal('switch-modal-bg');
  };

  function go(n) {
    step = n;
    document.querySelectorAll('#switch-modal-bg [data-step]').forEach(function (el) { el.hidden = Number(el.dataset.step) !== n; });
    document.querySelectorAll('#sf-nav li').forEach(function (li, i) {
      li.classList.toggle('done', i + 1 < n);
      if (i + 1 === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    });
    $('sf-back').hidden = n === 1;
    $('sf-next').textContent = n === 4 ? 'Book the switch' : n === 3 ? 'Review' : 'Next';
    say('');
  }
  function say(text) { $('sf-error').textContent = text; $('sf-error').hidden = !text; }

  /** Dates that were planned already are filled in. */
  function fillDates() {
    var rows = chosen().map(function (name) { return nextRow(batches.find(function (b) { return b.batch === name; })); });
    var planned = rows.find(function (r) { return r.startDate; });
    if (planned && !field('sf-start')) { $('sf-start').value = planned.startDate; $('sf-end').value = planned.plannedEnd || ''; }
    var days = rows.map(function (r) { return r.startDate; }).filter(Boolean);
    $('sf-dates-note').textContent = new Set(days).size > 1 ? 'These batches were planned for different days. In one window they start on the same day; book them one by one to keep their own days.' : '';
  }
  function fillWindow() {
    if (!$('sf-window').value || $('sf-window').dataset.of !== field('sf-start')) $('sf-window').value = dayAfter(field('sf-start'), -1) + 'T20:00';
    $('sf-window').dataset.of = field('sf-start');
    var others = plan.windows;
    $('sf-others').innerHTML = others.length ? 'Closed already in that night: ' + others.map(function (o) { return esc(clock(o.startTime) + ' for ' + hours(o.startTime, o.endTime) + (o.semesterSwitch ? ' (another batch; choose the same start to share it)' : '')); }).join('; ') + '.' : 'No other maintenance window in that night.';
  }
  function fillReview() {
    var start = field('sf-window') + ':00+05:30';
    var end = new Date(new Date(start).getTime() + Number(field('sf-minutes')) * 60000);
    var missingYear = plan.data.find(function (b) { return b.yearMissing; });
    $('sf-review').innerHTML = '<p class="mp-text">Muster closes on <strong>' + esc(clock(start)) + '</strong> for ' + hours(start, end) + '. Everyone is signed out, and told 30 minutes before.</p>' +
      (missingYear ? '<p class="mp-note warn">The academic year ' + esc(missingYear.academicYear) + ' does not exist yet. <button type="button" class="sf-link" data-add-year="' + esc(missingYear.academicYear) + '">Add it</button></p>' : '') +
      plan.data.map(function (b) {
        var bad = b.classes.filter(function (c) { return c.problems.length; }).length;
        var hall = b.classes.filter(function (c) { return c.warnings.some(function (x) { return /hall/i.test(x); }); }).length;
        var reps = b.classes.filter(function (c) { return c.warnings.some(function (x) { return /reps/i.test(x); }); }).length;
        return '<section class="sf-batch-review"><h3>' + esc(b.batch) + ': semester ' + (b.from || '—') + ' to ' + b.semester + ', year ' + ROMAN[b.yearOfStudy] + ', ' + esc(b.academicYear) + '</h3><p>' + plural(b.classes.length, 'class', 'classes') + ' and ' + plural(b.students, 'student') + ' move on ' + fmtDate(field('sf-start')) + '. ' +
          (bad ? '<strong class="sw-problem">' + plural(bad, 'class is', 'classes are') + ' not ready yet.</strong> The batch only moves when all are.' : 'All classes are ready.') + (hall || reps ? ' Still to be chosen: ' + [hall ? plural(hall, 'home hall') : '', reps ? 'reps of ' + plural(reps, 'class', 'classes') : ''].filter(Boolean).join(', ') + '.' : '') + '</p>' + classesHtml(b.classes, false) + '</section>';
      }).join('');
  }
  function choice() { return { batches: chosen(), startDate: field('sf-start'), plannedEnd: field('sf-end') }; }

  $('sf-next').addEventListener('click', function () {
    say('');
    if (step === 1) {
      if (!chosen().length) return say('Choose at least one batch.');
      go(2);
      return fillDates();
    }
    if (step === 2) {
      if (!field('sf-start')) return say('Enter the first day of the semester.');
      return busy($('sf-next'), 'Checking…', function () { return apiCall('POST', '/rollovers/preview', choice()); }).then(function (res) {
        if (!res) return;
        plan = res;
        go(3);
        fillWindow();
      }).catch(function (err) { say(err.message); });
    }
    if (step === 3) {
      if (!field('sf-window')) return say('Enter when the window starts.');
      go(4);
      return fillReview();
    }
    return busy($('sf-next'), 'Booking…', function () {
      return apiCall('POST', '/rollovers', Object.assign(choice(), { windowStart: new Date(field('sf-window') + ':00+05:30').toISOString(), minutes: Number(field('sf-minutes')) }));
    }).then(function (res) {
      if (!res) return;
      closeModal('switch-modal-bg');
      dbToast('The switch is booked. The departments were told.', 'success');
      again();
    }).catch(function (err) { say(err.message); });
  });
  $('sf-back').addEventListener('click', function () { go(step - 1); });
  $('sf-review').addEventListener('click', function (event) {
    if (!event.target.closest('[data-add-year]')) return;
    closeModal('switch-modal-bg');
    window.openYearModal(null);
  });

  // ---- Another first day for a booked or a running semester ----

  var change = null;

  /** @param {object} row the row of this semester in the table of dates */
  function openDates(batch, row) {
    var booked = list.find(function (r) { return r.toTermId === row.trackId && r.open; });
    if (!booked && row.status !== 'active') { dbToast('The switch of this semester is still loading. Try again in a moment.', 'warn'); return; }
    change = { mode: booked ? 'booked' : 'running', switchId: booked && booked.trackId, window: booked && booked.window, termId: row.trackId, batch: batch, semester: row.semester, startDate: row.startDate, plannedEnd: row.plannedEnd || '' };
    var running = change.mode === 'running';
    $('dc-title').textContent = change.batch + ', semester ' + ROMAN[change.semester];
    $('dc-sub').textContent = running ? 'It is running since ' + fmtDate(change.startDate) + '. A new first day moves registers.' : 'Now booked for ' + fmtDate(change.startDate);
    $('dc-start').value = change.startDate;
    $('dc-end').value = change.plannedEnd;
    $('dc-window-row').hidden = running;
    $('dc-reason-row').hidden = !running;
    $('dc-reason').value = '';
    windowOf(change.startDate);
    $('dc-minutes').value = change.window ? String(Math.round((new Date(change.window.endTime) - new Date(change.window.startTime)) / 60000)) : '120';
    preview('');
    openModal('dates-modal-bg');
  }
  window.openDateChange = openDates;

  /** The window keeps its time of day on the evening before the new first day. */
  function windowOf(startDate) {
    var time = '20:00';
    var shift = -1;
    if (change.window) {
      var at = new Date(new Date(change.window.startTime).getTime() + 330 * 60000).toISOString();
      time = at.slice(11, 16);
      if (time < '12:00') shift = 0;
    }
    $('dc-window').value = startDate ? dayAfter(startDate, shift) + 'T' + time : '';
  }
  function preview(html, bad) { $('dc-preview').innerHTML = html; $('dc-preview').hidden = !html; $('dc-preview').className = 'mp-note' + (bad ? ' danger' : ' info'); $('dc-save').disabled = Boolean(bad); }

  function previewHtml(e) {
    if (!e.registers) return 'No register changes its semester.' + (e.pushes ? ' ' + plural(e.pushes, 'timetable') + ' waiting for this day get the new date.' : '');
    var days = e.days.map(function (d) { return new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }); });
    var said = days.length > 1 ? days.slice(0, -1).join(', ') + ' and ' + days[days.length - 1] : days[0];
    return '<strong>' + plural(e.registers, 'register') + ' of ' + esc(said) + (e.registers === 1 ? ' changes' : ' change') + ' from semester ' + e.fromSemester + ' to semester ' + e.toSemester + '.</strong> The students of ' + plural(e.classes, 'class', 'classes') + ' get new percentages.' +
      '<br>The subjects marked on those days stay as they are and appear in semester ' + e.toSemester + ': ' + e.subjects.map(function (s) { return esc(s.name) + ' (' + s.registers + ')'; }).join(', ') + '.';
  }

  var asked = 0;
  function ask() {
    var body = { startDate: field('dc-start'), plannedEnd: field('dc-end') };
    if (!body.startDate) return preview('Enter the first day.', true);
    var mine = ++asked;
    $('dc-save').disabled = true;
    apiCall('POST', '/terms/' + encodeURIComponent(change.termId) + '/dates/preview', body).then(function (res) { if (mine === asked) preview(previewHtml(res.data)); })
      .catch(function (err) {
        // A booking has its own window field: the check of the usual time is not its answer
        if (mine === asked) preview(esc(err.message), change.mode === 'running' || (err.data || {}).code !== 'WINDOW_TIME');
      });
  }
  $('dc-start').addEventListener('change', function () { if (change.mode === 'booked') windowOf(field('dc-start')); ask(); });
  $('dc-end').addEventListener('change', ask);

  $('dc-save').addEventListener('click', function () {
    var body = { startDate: field('dc-start'), plannedEnd: field('dc-end') };
    var running = change.mode === 'running';
    if (running) {
      body.reason = field('dc-reason').trim();
      if (body.reason.length < 3) { dbToast('Write the reason for the change', 'warn'); $('dc-reason').focus(); return; }
    } else {
      if (!field('dc-window')) { dbToast('Enter when the window starts', 'warn'); return; }
      Object.assign(body, { windowStart: new Date(field('dc-window') + ':00+05:30').toISOString(), minutes: Number(field('dc-minutes')) });
    }
    withBtn($('dc-save'), { busy: 'Saving…', done: 'Saved' }, function () {
      return running ? apiCall('PATCH', '/terms/' + encodeURIComponent(change.termId) + '/dates', body) : apiCall('PATCH', call(change.switchId), body);
    }).then(function (res) {
      if (!res) return;
      closeModal('dates-modal-bg');
      again();
    }).catch(function (err) { dbToast('The dates were not saved', 'error', err); });
  });
  document.querySelectorAll('#switch-modal-bg [data-close], #dates-modal-bg [data-close]').forEach(function (b) {
    b.addEventListener('click', function () { closeModal(b.closest('.modal-bg').id); });
  });

  // The rights can arrive after the list
  window.addEventListener('eams:guard:ready', function () { $('open-switch-form').hidden = isManageReadOnly(); if (window.termBatches) load(); });
  $('open-switch-form').addEventListener('click', function () { window.openSwitchForm(''); });
}());
