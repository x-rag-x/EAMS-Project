/**
 * public/js/pages/control.archive.js
 * Control Panel > Archive (muster-features Archive, screens 01-12). Sudo Admins only; the server
 * enforces that and the vault lock. The address holds the view, the batch name and the archive id,
 * never a database id. Nothing from the vault is kept after leaving a view.
 */
(function () {
  'use strict';

  var API = '/archive';
  var S = {
    status: null, batches: [], archives: [], job: null, dry: null, filter: 'all', search: '', classId: '',
    selected: {}, savedAt: null, lastRun: null,
    vault: { expiresAt: null, tab: 'students', list: [], classes: [], log: [], meta: null, results: null, query: '' }
  };
  var pollTimer = null;
  var clockTimer = null;
  var seq = 0; // a newer render wins over a slow older one

  var STEP_TEXT = {
    lock: ['Lock the classes', 'Nothing can be written to them while this runs'],
    export: ['Export', 'Attendance, leave, on duty, trust, devices, hostel and timetables'],
    snapshot: ['Safety snapshot', 'A copy of everything this archive touches, kept 7 days'],
    encrypt: ['Encrypt with AES-256-GCM', 'A new archive key, sealed by the Muster master key'],
    upload: ['Upload to Google Drive', 'Restricted vault folder'],
    verify: ['Download again and verify', 'Checksum, decryption and counts for every collection'],
    remove: ['Remove from Muster', 'Only after the check passes. Sign-ins turned off, devices unbound'],
    index: ['Write the archive index', 'Keyed search entries so you can find people later'],
    finish: ['Finish', 'Receipt, 7-day undo and a notification']
  };

  // ── Small helpers ──
  var h = function (v) { return escapeHtml(v === null || v === undefined ? '' : v); };
  var el = function (id) { return document.getElementById(id); };
  var root = function () { return el('pg-archive'); };
  var icon = function (name) { return '<re-icon icon="' + name + '"></re-icon>'; };
  var num = function (n) { return Number(n || 0).toLocaleString('en-IN'); };
  var plural = function (n, one, many) { return num(n) + ' ' + (n === 1 ? one : many || one + 's'); };

  function when(value, withTime) {
    if (!value) return '—';
    var o = { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' };
    if (withTime) { o.hour = '2-digit'; o.minute = '2-digit'; }
    return new Date(value).toLocaleString('en-IN', o);
  }
  function size(bytes) {
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
    return Math.max(1, Math.round((bytes || 0) / 1024)) + ' KB';
  }
  var batchName = function (b) { return String(b || '').replace('-', '–'); };
  var initials = function (name) {
    return String(name || '?').split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase();
  };
  var avatar = function (name) { return '<span class="arc-av" aria-hidden="true">' + h(initials(name)) + '</span>'; };

  function attendanceBar(pct) {
    if (pct === null || pct === undefined) return '<span class="arc-dim">—</span>';
    var n = Math.max(0, Math.min(100, Math.round(pct)));
    return '<span class="arc-att"><span class="arc-att-bar"><i class="' + (n < 80 ? 'is-low' : '') + '" style="width:' + n + '%"></i></span>' + n + '%</span>';
  }

  var get = function (path) { return apiCall('GET', API + path, null, { cache: false }); };
  var post = function (path, body) { return apiCall('POST', API + path, body || {}); };
  var data = function (r) { return r && r.data !== undefined ? r.data : r; };
  var say = function (message, type) { dbToast(message, type || 'info'); };

  /** A locked vault anywhere brings back the Locked screen (A-S6). */
  function failed(err) {
    if (err && err.status === 423) { closeDialog(); stopClock(); return renderLocked(); }
    if (typeof dbToast === 'function') dbToast('Unable to complete that action right now. Please try again.', 'error');
  }

  // ── Address ──
  function params() {
    var p = window.MusterRoute.legacyParams();
    return { view: p.get('view') || 'home', batch: p.get('batch') || '', step: p.get('step') || 'pick', a: p.get('a') || '', vtab: p.get('vtab') || 'students' };
  }
  function go(next) {
    var url = window.MusterRoute.legacyUrl();
    url.searchParams.set('tab', 'archive');
    ['view', 'batch', 'step', 'a', 'vtab', 'class'].forEach(function (k) {
      url.searchParams.delete(k);
      if (next[k]) url.searchParams.set(k, next[k]);
    });
    window.MusterRouter.legacy(url, { replace: true });
    route();
  }

  function stopPolling() { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } }
  function stopClock() { if (clockTimer) { clearInterval(clockTimer); clockTimer = null; } }
  var onPage = function () { return root() && root().classList.contains('act'); };

  function route() {
    stopPolling();
    stopClock();
    closeDialog();
    var p = params();
    var mine = ++seq;
    root().innerHTML = window.MusterSkeleton ? window.MusterSkeleton.page(4, 5) : '<div class="arc-loading">Loading…</div>';
    get('/status').then(data).then(function (status) {
      if (mine !== seq) return;
      S.status = status;
      if (!status.ready) return renderSetup();
      if (p.view === 'wizard' && (p.batch || p.a)) return openWizard(p, mine);
      if (p.view === 'vault') return openVault(p, mine);
      return openHome(mine);
    }).catch(function (err) {
      if (mine !== seq) return;
      if (err && err.status === 404) {
        root().innerHTML = '<div class="arc-card arc-center"><h2>Archive</h2><p>The archive is for Sudo Admins.</p></div>';
        return;
      }
      root().innerHTML = '<div class="arc-card arc-center"><h2>Archive could not load</h2><p>Unable to load archive status. Please try again.</p><button type="button" class="arc-btn" data-act="reload">Try again</button></div>';
    });
  }

  // ── Setup card ──
  function renderSetup() {
    var s = S.status;
    root().innerHTML = head('Archive', 'Close out a batch that has finished.') +
      '<div class="arc-card arc-setup"><h2>' + icon('vault') + ' Set up the archive</h2>' +
      (s.moduleOn ? '' : '<p>Turn on <b>Archive and Vault</b> in Settings &gt; Models &amp; Features.</p>') +
      (s.missing && s.missing.length
        ? '<p>The server still needs these settings in its environment (names only; never send the values to anyone):</p><ul>' +
          s.missing.map(function (n) { return '<li><code>' + h(n) + '</code></li>'; }).join('') + '</ul>'
        : '') +
      '<p class="arc-dim">Nothing is archived until this is done.</p></div>';
  }

  function head(title, intro, actions) {
    return '<header class="arc-head"><div><h1>' + h(title) + '</h1>' + (intro ? '<p>' + h(intro) + '</p>' : '') + '</div>' +
      '<div class="arc-actions">' + (actions || '') + '</div></header>';
  }

  // ── 1. Home ──
  function openHome(mine) {
    Promise.all([get('/batches').then(data), get('/').then(data)]).then(function (res) {
      if (mine !== seq) return;
      S.batches = res[0];
      S.archives = res[1];
      renderHome();
    }).catch(failed);
  }

  function band() {
    var checked = S.archives.filter(function (a) { return a.integrity && a.integrity.lastAt; });
    var latest = checked.map(function (a) { return a.integrity.lastAt; }).sort().pop();
    var bad = S.archives.filter(function (a) { return a.status === 'integrity_failed'; }).length;
    var integrity = bad
      ? ['Integrity problem', plural(bad, 'archive') + ' failed the check. Sudo Admins were told.']
      : latest
        ? ['Integrity checked ' + when(latest, true), plural(checked.length, 'archive') + ', every checksum and permission matched.']
        : ['Integrity checked nightly', 'No archive has been checked yet.'];
    var items = [
      ['lock', 'AES-256-GCM, one key per archive', 'Keys are sealed by the Muster server and never leave it.'],
      ['folder', 'Restricted Drive folder', 'Shared with no one, no links.'],
      [bad ? 'alert-triangle' : 'shield', integrity[0], integrity[1]],
      ['eye', 'Every open is logged', 'Sudo Admins get a weekly digest of vault activity.']
    ];
    return '<div class="arc-band' + (bad ? ' is-bad' : '') + '">' + items.map(function (i) {
      return '<div><span class="arc-band-ic">' + icon(i[0]) + '</span><div><b>' + h(i[1]) + '</b><small>' + h(i[2]) + '</small></div></div>';
    }).join('') + '</div>';
  }

  function batchCard(b) {
    var state = { ready: ['Ready', 'ok'], draft: ['Draft', 'warn'], not_yet: ['Not yet', 'off'] }[b.state];
    if (b.jobStatus === 'running') state = ['Running', 'warn'];
    if (b.jobStatus === 'failed') state = ['Stopped', 'bad'];
    var ends = b.endsAt ? (new Date(b.endsAt) <= new Date() ? 'Course ended ' : 'Course ends ') + when(b.endsAt) : 'No end date in the calendar';
    var foot;
    if (b.jobId) {
      foot = '<span>' + h(b.draftBy ? 'Draft by ' + b.draftBy + (b.draftAt ? ', ' + when(b.draftAt) : '') : '') + '</span>' +
        '<button type="button" class="arc-btn" data-act="continue" data-batch="' + h(b.batch) + '" data-status="' + h(b.jobStatus) + '">Continue ' + icon('arrow-right') + '</button>';
    } else if (b.state === 'ready') {
      foot = '<span></span><button type="button" class="arc-btn arc-btn-main" data-act="start" data-batch="' + h(b.batch) + '">Start ' + icon('arrow-right') + '</button>';
    } else {
      foot = '<span>Opens after its course end date</span><button type="button" class="arc-btn arc-btn-quiet" data-act="by-hand" data-batch="' + h(b.batch) + '">Mark ready by hand</button>';
    }
    return '<article class="arc-batch is-' + h(b.state) + '"><div class="arc-batch-top"><h3>' + h(batchName(b.batch)) + '</h3><span class="arc-pill is-' + state[1] + '">' + h(state[0]) + '</span></div>' +
      '<p class="arc-dim">' + h(ends) + '</p>' +
      '<div class="arc-chips">' + b.depts.map(function (d) { return '<span>' + h(d) + '</span>'; }).join('') + '</div>' +
      '<div class="arc-nums"><div><b>' + num(b.classes) + '</b><small>classes</small></div><div><b>' + num(b.students) + '</b><small>students</small></div>' +
      '<div><b>' + (b.arrears === null || b.arrears === undefined ? '–' : num(b.arrears)) + '</b><small>with arrears</small></div></div>' +
      '<div class="arc-batch-foot">' + foot + '</div></article>';
  }

  function archiveRow(a) {
    var grievance = a.kind === 'grievance';
    var integrity = a.status === 'integrity_failed' ? '<span class="arc-bad">' + icon('alert-triangle') + ' Failed</span>'
      : a.status === 'undone' ? '<span class="arc-dim">Undone</span>'
        : a.integrity && a.integrity.lastAt ? '<span class="arc-ok">' + icon('shield') + ' Matched</span>' : '<span class="arc-dim">Not checked yet</span>';
    var open = a.status === 'undone' ? '' : '<button type="button" class="arc-btn" data-act="open-archive" data-a="' + h(a.archiveId) + '">Open</button>';
    return '<tr><td><span class="arc-arch"><span class="arc-arch-ic">' + icon('vault') + '</span><span><b>' +
      h(grievance ? 'Grievances' : batchName(a.batch)) + '</b><code>' + h(a.archiveId) + '</code></span></span></td>' +
      '<td>' + (grievance ? '—' : num(a.classes)) + '</td><td>' + (grievance ? num(a.records) + ' records' : num(a.graduates)) + '</td>' +
      '<td>' + (grievance ? '—' : num(a.arrearsKept) + '<small>' + (a.arrearsKept ? 'with arrears' : 'none left') + '</small>') + '</td>' +
      '<td>' + h(when(a.createdAt)) + '<small>by ' + h(a.createdBy) + '</small></td><td>' + h(size(a.bytes)) + '</td><td>' + integrity + '</td>' +
      '<td class="arc-right">' + (a.status === 'active' && a.undoUntil && new Date(a.undoUntil) > new Date()
        ? '<button type="button" class="arc-btn arc-btn-quiet" data-act="receipt-view" data-a="' + h(a.archiveId) + '">Receipt</button> ' : '') + open + '</td></tr>';
  }

  function renderHome() {
    var ready = S.batches.filter(function (b) { return b.state !== 'not_yet'; });
    var first = S.batches.filter(function (b) { return b.state === 'ready'; })[0];
    root().innerHTML = head('Archive', 'Close out a batch that has finished. Graduates move to an encrypted vault on Google Drive; students with arrears stay in Muster until they clear.',
      '<button type="button" class="arc-btn" data-act="vault">' + icon('lock') + ' Open vault</button>' +
      (first ? '<button type="button" class="arc-btn arc-btn-main" data-act="start" data-batch="' + h(first.batch) + '">' + icon('vault') + ' Archive a batch</button>' : '')) +
      band() +
      '<h2 class="arc-sub">Batches <small>' + h(ready.length ? plural(ready.length, 'batch', 'batches') + ' ready or in progress' : 'None has reached its course end date') + '</small></h2>' +
      (S.batches.length ? '<div class="arc-batches">' + S.batches.map(batchCard).join('') + '</div>' : '<div class="arc-card arc-empty">No open batches.</div>') +
      '<h2 class="arc-sub">In the vault <small>Open them read-only from the vault.</small></h2>' +
      (S.archives.length
        ? '<div class="arc-card arc-scroll"><table class="arc-table"><thead><tr><th>Archive</th><th>Classes</th><th>Graduates</th><th>Still in Muster</th><th>Archived</th><th>Size</th><th>Integrity</th><th></th></tr></thead><tbody>' +
          S.archives.map(archiveRow).join('') + '</tbody></table></div>'
        : '<div class="arc-card arc-empty">Nothing has been archived yet.</div>');
  }

  function startBatch(batch, readyReason, button) {
    var task = function () {
      return post('/jobs', readyReason ? { batch: batch, readyReason: readyReason } : { batch: batch }).then(data).then(function () {
        closeDialog();
        go({ view: 'wizard', batch: batch, step: 'pick' });
      });
    };
    return (typeof withBtn === 'function' && button)
      ? withBtn(button, { busy: 'Starting…', done: 'Started' }, task).catch(failed)
      : task().catch(failed);
  }

  function markByHand(batch) {
    dialog('<h2>Mark ' + h(batchName(batch)) + ' ready by hand</h2><p>The course end date has not passed. The reason is recorded with your name.</p>' +
      '<label class="arc-label" for="arc-reason">Reason</label><textarea id="arc-reason" class="arc-input" maxlength="300" rows="3"></textarea>' +
      '<div class="arc-dialog-foot"><button type="button" class="arc-btn" data-act="close">Cancel</button>' +
      '<button type="button" class="arc-btn arc-btn-main" data-act="by-hand-go" data-batch="' + h(batch) + '">Mark ready and start</button></div>');
  }

  // ── 2-6. Wizard ──
  function openWizard(p, mine) {
    if (p.step === 'done' && p.a) return openDone(p.a, mine);
    get('/batches').then(data).then(function (batches) {
      var found = batches.filter(function (b) { return b.batch === p.batch; })[0];
      var jobId = (found && found.jobId) || (S.job && S.job.batch === p.batch && S.job.id);
      if (!jobId) return go({ view: 'home' });
      if (p.step === 'run') return openRun(jobId, mine);
      return get('/jobs/' + jobId).then(data).then(function (job) {
        if (mine !== seq) return;
        if (!S.job || S.job.id !== job.id) { S.classId = job.classes[0] ? job.classes[0].id : ''; S.selected = {}; S.filter = 'all'; S.search = ''; }
        S.job = job;
        // A stopped or running job can no longer be edited: show the run, or confirm again to resume it.
        if (job.status === 'running' || job.status === 'failed') {
          if (p.step === 'secure') return renderSecure();
          return go({ view: 'wizard', batch: job.batch, step: 'run' });
        }
        if (p.step === 'review' || p.step === 'secure') return review(p.step, mine);
        renderPick();
      });
    }).catch(failed);
  }

  function wizardHead(step) {
    var job = S.job;
    var ends = job.endsAt ? (new Date(job.endsAt) <= new Date() ? 'Course ended ' : 'Course ends ') + when(job.endsAt) + '.' : '';
    var names = ['Choose students', 'Review', 'Verify and encrypt', 'Done'];
    return head('Archive ' + batchName(job.batch), plural(job.classes.length, 'class', 'classes') + ' · ' + job.depts.join(', ') + '. ' + ends,
      (S.savedAt ? '<span class="arc-saved">' + icon('check') + ' Draft saved ' + h(S.savedAt) + '</span>' : '') +
      '<button type="button" class="arc-btn arc-btn-quiet" data-act="home">Close</button>') +
      '<ol class="arc-steps">' + names.map(function (name, i) {
        var state = i + 1 < step ? 'is-done' : i + 1 === step ? 'is-now' : '';
        return '<li class="' + state + '"' + (i + 1 === step ? ' aria-current="step"' : '') + '><span>' + (i + 1 < step ? icon('check') : i + 1) + '</span>' + h(name) + '</li>';
      }).join('') + '</ol>';
  }

  // A student with no mark yet is shown as Completed, and saved as that on "Next".
  var outcomeOf = function (s) { return s.outcome || 'graduated'; };

  function shownStudents() {
    var q = S.search.trim().toLowerCase();
    return S.job.students.filter(function (s) {
      if (S.classId && s.classId !== S.classId) return false;
      if (S.filter === 'completed' && outcomeOf(s) !== 'graduated') return false;
      if (S.filter === 'arrear' && outcomeOf(s) !== 'arrear') return false;
      return !q || s.name.toLowerCase().indexOf(q) !== -1 || String(s.regNo).toLowerCase().indexOf(q) !== -1;
    });
  }

  function pickRows() {
    var list = shownStudents();
    if (!list.length) return '<tr><td colspan="6" class="arc-empty">No students match.</td></tr>';
    return list.map(function (s) {
      var arrear = outcomeOf(s) === 'arrear';
      return '<tr class="' + (arrear ? 'is-arrear ' : '') + (S.selected[s.id] ? 'is-picked' : '') + '">' +
        '<td><input type="checkbox" data-act="pick" data-id="' + h(s.id) + '" aria-label="Select ' + h(s.name) + '"' + (S.selected[s.id] ? ' checked' : '') + '></td>' +
        '<td><span class="arc-person">' + avatar(s.name) + '<span><b>' + h(s.name) + '</b><code>' + h(s.regNo) + '</code></span></span></td>' +
        '<td class="arc-nowrap"><b>' + h(s.className) + '</b></td><td>' + attendanceBar(s.attendance) + '</td>' +
        '<td><span class="arc-seg" role="group" aria-label="Outcome for ' + h(s.name) + '">' +
        '<button type="button" data-act="mark" data-id="' + h(s.id) + '" data-outcome="graduated" aria-pressed="' + !arrear + '">Completed</button>' +
        '<button type="button" class="is-warn" data-act="mark" data-id="' + h(s.id) + '" data-outcome="arrear" aria-pressed="' + arrear + '">Arrear</button></span></td>' +
        '<td class="arc-dim">' + (arrear ? 'Stays in Muster. Keeps sign-in, exam attendance and totals.' : 'Archived and removed from Muster') + '</td></tr>';
    }).join('');
  }

  function tally() {
    var arrears = S.job.students.filter(function (s) { return outcomeOf(s) === 'arrear'; }).length;
    return { arrears: arrears, graduates: S.job.students.length - arrears };
  }

  function renderPick() {
    var job = S.job;
    var inClass = job.students.filter(function (s) { return !S.classId || s.classId === S.classId; });
    var arr = inClass.filter(function (s) { return outcomeOf(s) === 'arrear'; }).length;
    var t = tally();
    var classButton = function (id, name, students, arrears) {
      return '<button type="button" data-act="class" data-id="' + h(id) + '"' + (S.classId === id ? ' class="is-on" aria-current="true"' : '') + '><b>' + h(name) + '</b>' +
        '<small>' + h(plural(students, 'student')) + '</small>' + (arrears ? '<span class="arc-pill is-warn">' + num(arrears) + ' arrear</span>' : '') + '</button>';
    };
    var tab = function (key, label, n) {
      return '<button type="button" data-act="filter" data-filter="' + key + '" aria-pressed="' + (S.filter === key) + '">' + label + ' <b>' + num(n) + '</b></button>';
    };
    var selected = Object.keys(S.selected).length;
    var classes = job.classes.map(function (c) {
      var arrears = job.students.filter(function (s) { return s.classId === c.id && outcomeOf(s) === 'arrear'; }).length;
      return classButton(c.id, c.name, c.students, arrears);
    }).join('');

    root().innerHTML = wizardHead(1) +
      '<div class="arc-pick"><aside class="arc-card arc-classes"><h3>Classes</h3>' + classButton('', 'All classes', job.students.length, t.arrears) + classes + '</aside>' +
      '<section class="arc-card"><div class="arc-toolbar"><input type="search" id="arc-search" class="arc-input" placeholder="Search name or register no." aria-label="Search name or register number" value="' + h(S.search) + '">' +
      '<span class="arc-seg">' + tab('all', 'All', inClass.length) + tab('completed', 'Completed', inClass.length - arr) + tab('arrear', 'Arrear', arr) + '</span>' +
      '<label class="arc-btn arc-file">' + icon('upload') + ' Import arrear list<input type="file" id="arc-import" accept=".csv,.txt,text/csv,text/plain" hidden></label></div>' +
      '<div class="arc-scroll"><table class="arc-table"><thead><tr><th><input type="checkbox" data-act="pick-all" aria-label="Select all shown"></th><th>Student</th><th>Class</th><th>Attendance</th><th>Outcome</th><th>What happens</th></tr></thead>' +
      '<tbody id="arc-rows">' + pickRows() + '</tbody></table></div></section></div>' +
      (selected ? '<div class="arc-bulk" role="toolbar"><b>' + num(selected) + ' selected</b><button type="button" data-act="bulk" data-outcome="graduated">' + icon('check') + ' Mark completed</button>' +
        '<button type="button" class="is-warn" data-act="bulk" data-outcome="arrear">' + icon('hourglass') + ' Mark arrear</button><button type="button" data-act="clear">Clear</button></div>' : '') +
      '<footer class="arc-foot"><span><b>' + num(t.graduates) + '</b> graduates move to the vault</span><span class="arc-warn-text"><b>' + num(t.arrears) + '</b> with arrears stay in Muster</span>' +
      '<span class="arc-spacer"></span><button type="button" class="arc-btn arc-btn-quiet" data-act="home">Save and close</button>' +
      '<button type="button" class="arc-btn arc-btn-main" data-act="to-review">Next: review ' + icon('arrow-right') + '</button></footer>';
  }

  /** Saves outcomes in the API's chunks of 500, then updates the screen. */
  function save(ids, outcome) {
    var chunks = [];
    for (var i = 0; i < ids.length; i += 500) chunks.push(ids.slice(i, i + 500));
    return chunks.reduce(function (done, chunk) {
      return done.then(function () {
        return apiCall('PATCH', API + '/jobs/' + S.job.id + '/students', { set: chunk.map(function (id) { return { studentId: id, outcome: outcome }; }) });
      });
    }, Promise.resolve()).then(function () {
      var wanted = {};
      ids.forEach(function (id) { wanted[id] = true; });
      S.job.students.forEach(function (s) { if (wanted[s.id]) s.outcome = outcome; });
      S.savedAt = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    });
  }

  function toReview(button) {
    var undecided = S.job.students.filter(function (s) { return !s.outcome; }).map(function (s) { return s.id; });
    var run = function () {
      var first = undecided.length ? save(undecided, 'graduated') : Promise.resolve();
      return first.then(function () { go({ view: 'wizard', batch: S.job.batch, step: 'review' }); });
    };
    var onFail = function (err) {
      if (err && err.status === 423) { closeDialog(); stopClock(); return renderLocked(); }
      if (typeof dbToast === 'function') dbToast('The changes weren’t saved. Give it another try.', 'error');
    };
    if (typeof withBtn === 'function' && button) {
      return withBtn(button, { busy: 'Saving…', done: 'Saved', doneMs: 300 }, run).catch(onFail);
    }
    return run().catch(onFail);
  }

  function importList(file) {
    if (!file) return;
    if (file.size > 1024 * 1024) return say('Choose a list under 1 MB', 'danger');
    var reader = new FileReader();
    reader.onload = function () {
      var found = String(reader.result).split(/[\s,;"]+/).filter(function (x) { return x.length >= 5 && x.length <= 32 && /\d/.test(x); }).slice(0, 5000);
      if (!found.length) return say('No register numbers found in that file', 'danger');
      post('/jobs/' + S.job.id + '/arrear-import', { registerNos: found }).then(data).then(function () {
        return get('/jobs/' + S.job.id).then(data).then(function (job) { S.job = job; renderPick(); });
      }).catch(failed);
    };
    reader.readAsText(file);
  }

  function review(step, mine) {
    // The dry run is repeated on each visit, so the counts are never stale.
    return post('/jobs/' + S.job.id + '/review').then(data).then(function (dry) {
      if (mine !== seq) return;
      S.dry = dry;
      if (step === 'secure' && dry.ready) return renderSecure();
      renderReview();
    }).catch(failed);
  }

  var GROUPS = [
    ['check-circle', 'Attendance records', 'Daily registers of these classes and the graduates’ totals', ['ClassAttendance', 'ClassSession', 'StudentAttendance', 'AttendanceAdjustment', 'AttendanceEntitlement', 'LiveSessionsAtt', 'ExamAttendance', 'QuickPassSession', 'ScanLiveSession', 'LiveSession', 'RepShareSession']],
    ['arrow-right', 'Leave and on-duty requests', 'With approvals and evidence records', ['LeaveRequest', 'ODRequest', 'GroupODInvite', 'ActivityEvidence']],
    ['shield', 'Trust and devices', 'Ledger and disputes (arrear students’ too), devices and movement events', ['TrustEvent', 'TrustDispute', 'StudentDevice', 'DeviceBinding', 'DeviceRegistrationTicket', 'DeviceReplacementRequest', 'DeviceShareCase', 'MovementEvent', 'LoginSession']],
    ['calendar', 'Timetables of these classes', 'Live rows, section timetables, day and week copies', ['Timetable', 'SectionTimetable', 'Override', 'DayInstance', 'WeekInstance', 'HallShift']],
    ['home', 'Hostel records', 'Allocations are freed', ['HostelAllocation', 'HostelAttendance', 'HostelLeave']],
    ['bell', 'Notifications to these students', 'Deleted, not archived. Nobody else’s inbox changes', ['Notification', 'Inbox', 'NotificationPref']]
  ];
  var WARNINGS = {
    NO_OUTCOME: ['student has no outcome yet.', 'students have no outcome yet.'],
    PENDING_LEAVES: ['leave or on-duty request of a graduate is still pending. It is archived as it is.', 'leave or on-duty requests of graduates are still pending. They are archived as they are.'],
    UNMARKED_SESSIONS: ['period of the final semester was never marked.', 'periods of the final semester were never marked.']
  };

  function line(ic, title, hint, value, warn) {
    return '<li><span class="arc-li-ic' + (warn ? ' is-warn' : '') + '">' + icon(ic) + '</span><span><b>' + h(title) + '</b><small>' + h(hint) + '</small></span><em>' + h(value) + '</em></li>';
  }

  function renderReview() {
    var dry = S.dry;
    var total = function (models) { return models.reduce(function (n, m) { return n + (dry.counts[m] || 0); }, 0); };
    root().innerHTML = wizardHead(2) +
      (dry.warnings.length ? '<div class="arc-warnings">' + dry.warnings.map(function (w) {
        var text = WARNINGS[w.code] ? WARNINGS[w.code][w.count === 1 ? 0 : 1] : w.code;
        return '<p>' + icon('alert-triangle') + ' <b>' + num(w.count) + '</b> ' + h(text) + '</p>';
      }).join('') + '</div>' : '') +
      '<div class="arc-two"><section class="arc-card"><header class="arc-card-head"><span class="arc-arch-ic">' + icon('vault') + '</span><div><h3>Moves to the vault</h3><small>Encrypted, then removed from Muster after it is verified</small></div></header><ul class="arc-lines">' +
      line('graduation-cap', 'Graduates', 'Profiles and history. Sign-in turned off, devices unbound.', num(dry.graduates)) +
      GROUPS.map(function (g) { return line(g[0], g[1], g[2], num(total(g[3]))); }).join('') +
      '</ul></section><div><section class="arc-card"><header class="arc-card-head"><span class="arc-li-ic">' + icon('home') + '</span><div><h3>Stays in Muster</h3><small>Nothing here changes for anyone else</small></div></header><ul class="arc-lines">' +
      line('hourglass', 'Students with arrears', 'Keep sign-in, exam attendance and totals. Trust score and daily marks are archived.', num(dry.arrears), true) +
      line('users', 'Teachers, departments, subjects', 'Unchanged.', '–') +
      line('search', 'Archive index', 'Keyed entries for names and register numbers, to find people later.', num(dry.graduates)) +
      line('clipboard-list', 'Activity logs and sign-in history', 'Kept in Muster, including this archive.', '–') +
      '</ul></section><section class="arc-card arc-note"><h3>The ' + h(plural(dry.classes, 'class', 'classes')) + '</h3><p>They stay in Muster with their subjects, marked archived: hidden from dropdowns, still shown in the Classes and Subjects tabs.</p></section></div></div>' +
      '<footer class="arc-foot"><span><b>' + num(dry.graduates) + '</b> graduates</span><span><b>' + num(dry.classes) + '</b> classes marked archived</span><span class="arc-warn-text"><b>' + num(dry.arrears) + '</b> ' + (dry.arrears === 1 ? 'stays' : 'stay') + ' in Muster</span><span class="arc-spacer"></span>' +
      '<button type="button" class="arc-btn arc-btn-quiet" data-act="to-pick">' + icon('arrow-left') + ' Back</button>' +
      '<button type="button" class="arc-btn arc-btn-main" data-act="to-secure"' + (dry.ready ? '' : ' disabled title="Give every student an outcome first; at least one must have completed"') + '>Next: verify and encrypt ' + icon('arrow-right') + '</button></footer>';
  }

  // ── Step-up: password, then the emailed code (A-S2) ──
  function stepUpFields(purpose) {
    return '<div class="arc-stepup" data-purpose="' + purpose + '">' +
      '<label class="arc-label" for="arc-pw">Your password</label>' +
      '<div class="arc-row"><input type="password" id="arc-pw" class="arc-input" maxlength="128" autocomplete="current-password">' +
      '<button type="button" class="arc-btn" data-act="send-code">Email me a code</button></div>' +
      '<label class="arc-label" for="arc-code">6-digit code <span id="arc-sent" class="arc-dim"></span></label>' +
      '<input type="text" id="arc-code" class="arc-input arc-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="••••••">' +
      '<p class="arc-error" id="arc-error" role="alert"></p></div>';
  }
  function stepError(message) {
    var e = el('arc-error');
    if (e) e.textContent = message || '';
    else if (message && typeof dbToast === 'function') dbToast(message, 'error');
  }

  function sendCode(button) {
    var purpose = button.closest('.arc-stepup').getAttribute('data-purpose');
    withBtn(button, { busy: 'Sending…', done: 'Code sent' }, function () {
      return post('/step-up/start', { purpose: purpose }).then(data).then(function (r) {
        stepError('');
        el('arc-sent').textContent = 'sent to ' + r.sentTo + ', works for 5 minutes';
        el('arc-code').focus();
        return r;
      });
    }).catch(function (err) {
      if (err && err.status === 423) { closeDialog(); stopClock(); return renderLocked(); }
      stepError('Unable to send the verification code right now. Please try again.');
      if (typeof dbToast === 'function') dbToast('Unable to complete that action right now. Please try again.', 'error');
    });
  }

  /** Verifies the two fields and hands the step-up id to `then`. */
  function confirmSelf(button, then) {
    var purpose = document.querySelector('.arc-stepup').getAttribute('data-purpose');
    var password = el('arc-pw').value;
    var code = el('arc-code').value.trim();
    if (!password) return stepError('Enter your password');
    if (!/^\d{6}$/.test(code)) return stepError('Enter the 6-digit code from your email');
    withBtn(button, { busy: 'Verifying…', done: 'Done' }, function () {
      return post('/step-up/verify', { purpose: purpose, password: password, code: code }).then(data)
        .then(function (r) { return then(r.stepUpId); });
    }).catch(function (err) {
      if (err && err.status === 423) { closeDialog(); stopClock(); return renderLocked(); }
      stepError('Verification failed. Please check your password and code and try again.');
      if (typeof dbToast === 'function') dbToast('Unable to complete that action right now. Please try again.', 'error');
    });
  }

  var PROTECTS = [
    ['A new random key for this archive.', 'It is sealed with the Muster master key, which lives only in the server’s environment. Drive and the browser never see either key.'],
    ['A file name that says nothing and a restricted folder.', 'The file is called by its archive ID. Sharing is removed from it and checked.'],
    ['Checked before anything is removed.', 'Muster downloads the file again, decrypts it and compares counts and a SHA-256 checksum.'],
    ['A 7-day safety net.', 'A safety snapshot is kept so you can undo the archive within a week.'],
    ['Watched every night.', 'A job re-checks every archive’s checksum and Drive permissions, and alerts Sudo Admins if anything changed.'],
    ['Opened only inside Muster.', 'A Sudo Admin unlocks the vault with password and code for 15 minutes, and every open is logged.']
  ];

  function renderSecure() {
    var resuming = S.job.status === 'running' || S.job.status === 'failed';
    var arrears = tally().arrears;
    root().innerHTML = wizardHead(3) +
      '<div class="arc-two"><section class="arc-card arc-pad"><h2>Confirm it’s you</h2><p class="arc-dim">Only a Sudo Admin can archive, and only after these checks.</p>' +
      stepUpFields('run') +
      '<label class="arc-label" for="arc-typed">Type the batch to confirm: <code>' + h(S.job.batch) + '</code></label>' +
      '<input type="text" id="arc-typed" class="arc-input" maxlength="32" autocomplete="off">' +
      '<label class="arc-check"><input type="checkbox" id="arc-attest"> I checked the arrear list with the HODs of ' + h(S.job.depts.join(', ')) + '. ' + h(plural(arrears, 'student stays', 'students stay')) + ' in Muster.</label>' +
      '<div class="arc-row arc-between"><button type="button" class="arc-btn arc-btn-quiet" data-act="' + (resuming ? 'home' : 'to-review-back') + '">' + icon('arrow-left') + ' Back</button>' +
      '<button type="button" class="arc-btn arc-btn-dark" data-act="run">' + icon('lock') + ' Encrypt and archive</button></div></section>' +
      '<section class="arc-card arc-dark"><h2>How the vault protects this data</h2><ol>' + PROTECTS.map(function (p) {
        return '<li><b>' + h(p[0]) + '</b> ' + h(p[1]) + '</li>';
      }).join('') + '</ol></section></div>';
  }

  function startRun(button) {
    var typed = el('arc-typed').value.trim();
    if (typed !== S.job.batch) return stepError('Type the batch exactly as shown');
    if (!el('arc-attest').checked) return stepError('Tick the box to confirm the arrear list was checked');
    confirmSelf(button, function (stepUpId) {
      return post('/jobs/' + S.job.id + '/run', { stepUpId: stepUpId, typedBatch: typed, attest: true })
        .then(function () { go({ view: 'wizard', batch: S.job.batch, step: 'run' }); });
    });
  }

  function openRun(jobId, mine) {
    S.lastRun = jobId;
    var tick = function () {
      if (mine !== seq || !onPage()) return;
      get('/jobs/' + jobId + '/progress').then(data).then(function (p) {
        if (mine !== seq) return;
        if (p.status === 'done') return go({ view: 'wizard', batch: p.batch, step: 'done', a: p.archiveId });
        renderRun(p);
        if (p.status !== 'failed' && !p.stalled) pollTimer = setTimeout(tick, 2000);
      }).catch(failed);
    };
    tick();
  }

  var FAILURES = {
    CHECKSUM: 'The copy on Drive did not match what was sent.',
    COUNT_MISMATCH: 'The copy did not hold every record.',
    CHANGED: 'Records changed while it was running.',
    BUSY: 'Another archive is running.',
    NOT_READY: 'Every student needs an outcome first.'
  };

  function renderRun(p) {
    var done = p.steps.filter(function (s) { return s.state === 'done'; }).length;
    var percent = Math.round(done / p.steps.length * 100);
    var stopped = p.status === 'failed' || p.stalled;
    var removing = p.steps.some(function (s) { return s.key === 'remove' && s.state !== 'todo'; });
    var broken = p.steps.filter(function (s) { return s.state === 'failed'; })[0];
    root().innerHTML = '<section class="arc-card arc-run"><div class="arc-run-head"><span class="arc-ring' + (stopped ? ' is-bad' : '') + '" style="--p:' + percent + '"><span><b>' + percent + '%</b><small>overall</small></span></span>' +
      '<div><h1>' + (stopped ? 'Archive stopped' : 'Archiving ' + h(batchName(p.batch))) + '</h1><p class="arc-dim">' + (p.startedAt ? 'Started ' + h(when(p.startedAt, true)) + ' by ' + h(p.startedBy) : 'Starting…') + '</p></div></div>' +
      '<ul class="arc-run-steps" aria-live="polite">' + p.steps.map(function (s) {
        var text = STEP_TEXT[s.key] || [s.key, ''];
        var took = s.startedAt && s.endedAt ? Math.max(0, Math.round((new Date(s.endedAt) - new Date(s.startedAt)) / 1000)) + ' s' : '';
        return '<li class="is-' + h(s.state) + '"><span class="arc-dot">' + (s.state === 'done' ? icon('check') : s.state === 'failed' ? icon('x') : '') + '</span><span><b>' + h(text[0]) + '</b><small>' + h(text[1]) + '</small></span><em>' + h(took) + '</em></li>';
      }).join('') + '</ul>' +
      (stopped
        ? '<div class="arc-warnings"><p>' + icon('alert-triangle') + ' ' + h((broken && FAILURES[broken.errorCode]) || 'A step failed.') + ' ' +
          (removing ? 'Removal stopped part way. The vault copy is verified; run it again to finish.' : 'Nothing was removed from Muster.') + '</p></div>' +
          '<div class="arc-row arc-between"><button type="button" class="arc-btn arc-btn-quiet" data-act="home">Close</button><button type="button" class="arc-btn arc-btn-main" data-act="to-secure">Try again</button></div>'
        : '<p class="arc-safe">' + icon('shield') + ' Nothing is removed from Muster until the copy is downloaded and verified. If anything fails, Muster stops, keeps every record and tells you why. You can leave this page; you’ll get a notification when it finishes.</p>') +
      '</section>';
  }

  function openDone(archiveId, mine) {
    get('/').then(data).then(function (list) {
      if (mine !== seq) return;
      S.archives = list;
      var a = list.filter(function (x) { return x.archiveId === archiveId; })[0];
      if (!a) return go({ view: 'home' });
      renderDone(a);
    }).catch(failed);
  }

  function renderDone(a) {
    var file = a.file || {};
    var undo = a.status === 'active' && a.undoUntil && new Date(a.undoUntil) > new Date();
    var row = function (k, v, mono) { return '<tr><th>' + h(k) + '</th><td>' + (mono ? '<code>' + h(v) + '</code>' : h(v)) + '</td></tr>'; };
    root().innerHTML = '<section class="arc-done"><span class="arc-tick">' + icon('check') + '</span><h1>' + h(batchName(a.batch)) + ' is in the vault</h1>' +
      '<p class="arc-dim">' + h(plural(a.graduates, 'graduate')) + ' encrypted, uploaded, verified and removed from Muster. ' + h(plural(a.arrearsKept, 'student with arrears keeps', 'students with arrears keep')) + ' working as before.</p>' +
      '<div class="arc-card"><table class="arc-receipt"><tbody>' +
      row('Archive ID', a.archiveId, true) +
      row('Batch', batchName(a.batch) + ' · ' + plural(a.classes, 'class', 'classes')) +
      row('Moved to the vault', plural(a.graduates, 'graduate') + ' · ' + plural(a.records, 'record')) +
      row('Still in Muster', plural(a.arrearsKept, 'student') + ' with arrears') +
      row('File', (file.name || '—') + ' · ' + size(a.bytes)) +
      row('SHA-256', file.sha256 ? file.sha256.slice(0, 16) + ' … ' + file.sha256.slice(-8) : '—', true) +
      row('Verified', when(file.verifiedAt, true)) +
      row('Done by', a.createdBy) +
      '</tbody></table>' +
      (undo ? '<div class="arc-undo">' + icon('undo') + '<span>You can undo this until <b>' + h(when(a.undoUntil, true)) + '</b>. After that the safety snapshot is deleted and the vault copy is the only one.</span><button type="button" class="arc-btn arc-btn-danger" data-act="undo" data-a="' + h(a.archiveId) + '">Undo archive</button></div>' : '') +
      '</div><div class="arc-row arc-center-row"><button type="button" class="arc-btn arc-btn-quiet" data-act="home">Close</button><button type="button" class="arc-btn" data-act="receipt" data-a="' + h(a.archiveId) + '">' + icon('download') + ' Download receipt (PDF)</button>' +
      '<button type="button" class="arc-btn arc-btn-dark" data-act="open-archive" data-a="' + h(a.archiveId) + '">' + icon('lock') + ' Open in vault</button></div></section>';
  }

  function askUndo(archiveId) {
    dialog('<h2>Undo ' + h(archiveId) + '?</h2><p>Everything goes back into Muster as it was, and the vault copy is moved to the Drive bin.</p>' + stepUpFields('undo') +
      '<div class="arc-dialog-foot"><button type="button" class="arc-btn" data-act="close">Cancel</button><button type="button" class="arc-btn arc-btn-danger" data-act="undo-go" data-a="' + h(archiveId) + '">Undo archive</button></div>');
  }

  // ── 7-12. Vault ──
  function openVault(p, mine) {
    get('/vault/status').then(data).then(function (v) {
      if (mine !== seq) return;
      if (!v.unlocked) return renderLocked();
      S.vault.expiresAt = v.expiresAt;
      S.vault.tab = p.vtab;
      S.vault.results = null;
      S.vault.query = '';
      return get('/').then(data).then(function (list) {
        if (mine !== seq) return;
        S.archives = list.filter(function (a) { return a.status !== 'undone'; });
        var current = S.archives.filter(function (a) { return a.archiveId === p.a; })[0] || S.archives[0];
        S.vault.archive = current || null;
        if (!current) return renderVault();
        if (current.kind === 'grievance' && S.vault.tab === 'classes') S.vault.tab = 'students';
        return loadTab().then(function () { if (mine === seq) renderVault(); });
      });
    }).catch(failed);
  }

  function loadTab() {
    var id = S.vault.archive.archiveId;
    var tab = S.vault.tab;
    var path = '/vault/' + id + '/' + (tab === 'classes' ? 'classes' : tab === 'log' ? 'access-log' : 'students');
    return apiCall('GET', API + path, null, { cache: false }).then(function (r) {
      if (tab === 'classes') S.vault.classes = r.data;
      else if (tab === 'log') S.vault.log = r.data;
      else { S.vault.list = r.data; S.vault.meta = r.meta; }
    });
  }

  function renderLocked() {
    stopClock();
    root().innerHTML = '<section class="arc-card arc-locked"><span class="arc-lock-ic">' + icon('lock') + '</span><h1>The vault is locked</h1>' +
      '<p class="arc-dim">Unlock it for 15 minutes to search archived students and classes. Records are decrypted in memory only and every one you open is logged.</p>' +
      stepUpFields('unlock') +
      '<button type="button" class="arc-btn arc-btn-dark arc-wide" data-act="unlock">' + icon('lock-open') + ' Unlock for 15 minutes</button>' +
      '<button type="button" class="arc-btn arc-btn-quiet arc-wide" data-act="home">Back to Archive</button></section>';
  }

  function countdown() {
    var left = Math.max(0, Math.round((new Date(S.vault.expiresAt) - Date.now()) / 1000));
    var node = el('arc-clock');
    if (node) node.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    if (!left) { closeDialog(); renderLocked(); }
  }

  function startClock() {
    stopClock();
    countdown();
    clockTimer = setInterval(function () { if (!onPage()) return stopClock(); countdown(); }, 1000);
  }

  var timerPill = function () {
    return '<span class="arc-timer"><i></i>Vault unlocked <b id="arc-clock"></b><button type="button" data-act="lock">Lock</button></span>';
  };

  var personRow = function (s, archiveId, showArchive) {
    var grievance = s.ticketNo !== undefined;
    var second = grievance ? [s.ticketNo, s.name].join(' · ') : s.regNo;
    return '<tr><td><button type="button" class="arc-link arc-person" data-act="record" data-a="' + h(archiveId) + '" data-ref="' + h(s.ref) + '" data-kind="' + (grievance ? 'grievance' : 'student') + '">' +
      avatar(s.name) + '<span><b>' + h(grievance ? s.subject : s.name) + '</b><code>' + h(second) + '</code></span></button></td>' +
      '<td>' + h(grievance ? s.category : s.className) + '</td><td>' + (grievance ? h(when(s.solvedAt)) : attendanceBar(s.attendance)) + '</td>' +
      '<td>' + (grievance ? '<span class="arc-pill is-ok">Finished</span>' : s.outcome === 'arrear' ? '<span class="arc-pill is-warn">Arrear</span>' : '<span class="arc-pill is-ok">Graduated</span>') + '</td>' +
      '<td class="arc-dim">' + h(showArchive ? archiveId : '') + '</td></tr>';
  };

  function peopleTable(rows, grievance) {
    if (!rows) return '<div class="arc-empty">Nothing found.</div>';
    return '<div class="arc-scroll"><table class="arc-table"><thead><tr><th>' + (grievance ? 'Grievance' : 'Graduate') + '</th><th>' + (grievance ? 'Category' : 'Class') + '</th><th>' + (grievance ? 'Finished' : 'Attendance') + '</th><th>Outcome</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  var LOG_TEXT = {
    unlock: ['lock-open', 'unlocked the vault for 15 minutes'], lock: ['lock', 'locked the vault'], search: ['search', 'searched the vault'],
    list: ['table', 'opened a list'], open_student: ['eye', 'opened a record'], open_class: ['eye', 'opened a class'],
    export_pdf: ['download', 'exported a record as PDF'], restore: ['undo', 'restored a student to Muster'], undo: ['undo', 'undid the archive'], run: ['vault', 'created and verified the archive']
  };

  function vaultBody() {
    var v = S.vault;
    var a = v.archive;
    if (v.results) {
      return '<h3>' + h(plural(v.results.length, 'result')) + ' for “' + h(v.query) + '” <button type="button" class="arc-btn arc-btn-quiet" data-act="clear-search">Clear</button></h3>' +
        (v.results.length ? peopleTable(v.results.map(function (r) { return personRow(r, r.archiveId, true); }).join(''), v.results[0].kind === 'grievance') : '<div class="arc-empty">No one matches. Search by whole words of a name, or at least 6 characters of a register number.</div>');
    }
    if (!a) return '<div class="arc-empty">Nothing has been archived yet.</div>';
    var grievance = a.kind === 'grievance';
    var tab = function (key, label) { return '<button type="button" role="tab" data-act="vtab" data-vtab="' + key + '" aria-selected="' + (v.tab === key) + '">' + label + '</button>'; };
    var body;
    if (v.tab === 'classes') {
      body = '<div class="arc-class-grid">' + v.classes.map(function (c) {
        return '<button type="button" class="arc-card arc-pad" data-act="class-view" data-a="' + h(a.archiveId) + '" data-ref="' + h(c.ref) + '"><b>' + h(c.name) + '</b><small>' + h(c.deptCode || '') + (c.sem ? ' · semester ' + h(c.sem) : '') + '</small></button>';
      }).join('') + '</div>';
    } else if (v.tab === 'log') {
      body = v.log.length ? '<ul class="arc-lines">' + v.log.map(function (e) {
        var t = LOG_TEXT[e.action] || ['eye', e.action];
        return '<li><span class="arc-li-ic">' + icon(t[0]) + '</span><span><b>' + h(e.who) + ' ' + h(t[1]) + '</b><small>' + h(e.ip || '') + (e.results ? ' · ' + num(e.results) + ' rows' : '') + '</small></span><em>' + h(when(e.at, true)) + '</em></li>';
      }).join('') + '</ul>' : '<div class="arc-empty">No one has opened this archive yet.</div>';
    } else {
      var total = (v.meta && v.meta.total) || 0;
      body = '<p class="arc-safe">' + icon('eye') + ' Read-only. Opening a record is logged with your name, device and time.</p>' +
        (v.list.length ? peopleTable(v.list.map(function (r) { return personRow(r, a.archiveId, false); }).join(''), grievance) : '<div class="arc-empty">This archive holds no one.</div>') +
        (total > v.list.length ? '<p class="arc-dim arc-pad">Showing ' + num(v.list.length) + ' of ' + num(total) + '. Search to find anyone else.</p>' : '');
    }
    return '<header class="arc-card-head"><div><h2>' + h(grievance ? 'Grievances' : batchName(a.batch)) + '</h2><small>' + h(a.archiveId) + ' · archived ' + h(when(a.createdAt)) + ' by ' + h(a.createdBy) + ' · ' + h(size(a.bytes)) + '</small></div></header>' +
      (a.status === 'integrity_failed' ? '<div class="arc-warnings"><p>' + icon('alert-triangle') + ' This archive failed its last check.</p></div>' : '') +
      '<div class="arc-tabs" role="tablist">' + tab('students', grievance ? 'Grievances' : 'Graduates') + (grievance ? '' : tab('classes', 'Classes')) + tab('log', 'Access log') + '</div>' + body;
  }

  function renderVault() {
    var v = S.vault;
    root().innerHTML = head('Vault', 'Read-only copies of archived batches. Search uses a keyed index kept in Muster; full records are decrypted in memory only while the vault is unlocked.',
      timerPill() + '<button type="button" class="arc-btn arc-btn-quiet" data-act="home">Back to Archive</button>') +
      '<form class="arc-card arc-vsearch" id="arc-vsearch" role="search">' + icon('search') + '<input type="search" id="arc-q" maxlength="80" placeholder="Search every archive by name or register number, then press Enter" aria-label="Search every archive" value="' + h(v.query) + '">' +
      '<span class="arc-pill is-off">' + h(plural(S.archives.length, 'archive')) + '</span></form>' +
      '<div class="arc-vault"><aside>' + S.archives.map(function (a) {
        return '<button type="button" class="arc-card' + (v.archive && v.archive.archiveId === a.archiveId ? ' is-on' : '') + '" data-act="pick-archive" data-a="' + h(a.archiveId) + '"><b>' + h(a.kind === 'grievance' ? 'Grievances' : batchName(a.batch)) + '</b><code>' + h(a.archiveId) + '</code>' +
          '<small>' + h(a.kind === 'grievance' ? plural(a.records, 'record') : plural(a.graduates, 'graduate') + ' · ' + plural(a.classes, 'class', 'classes')) + '</small></button>';
      }).join('') + '</aside><section class="arc-card">' + vaultBody() + '</section></div>';
    startClock();
  }

  function searchVault(q) {
    q = q.trim();
    if (!q) { S.vault.results = null; S.vault.query = ''; return renderVault(); }
    get('/vault/search?q=' + encodeURIComponent(q)).then(data).then(function (rows) {
      S.vault.results = rows;
      S.vault.query = q;
      renderVault();
    }).catch(failed);
  }

  // ── Record drawer ──
  function openRecord(archiveId, ref, kind) {
    get('/vault/' + archiveId + '/students/' + ref).then(data).then(function (r) {
      if (kind === 'grievance') return showGrievance(archiveId, r);
      S.record = { archiveId: archiveId, data: r, tab: 'overview', openedAt: new Date() };
      showRecord();
    }).catch(failed);
  }

  function showGrievance(archiveId, r) {
    var g = r.grievance || {};
    dialog('<h2>' + h(g.subject) + '</h2><p class="arc-dim">' + h(g.ticketNo) + ' · ' + h(g.teacherName || g.studentName) + ' · ' + h(g.category) + ' · ' + h(archiveId) + '</p>' +
      (g.description ? '<p>' + h(g.description) + '</p>' : '') +
      '<ul class="arc-lines">' + (r.messages || []).map(function (m) {
        return '<li><span class="arc-li-ic">' + icon('arrow-right') + '</span><span><b>' + h(m.senderName || m.authorName || m.kind) + '</b><small>' + h(m.body || m.message || '') + '</small></span><em>' + h(when(m.createdAt)) + '</em></li>';
      }).join('') + '</ul><div class="arc-dialog-foot"><button type="button" class="arc-btn" data-act="close">Close</button></div>', 'is-wide');
  }

  function showRecord() {
    var rec = S.record;
    var s = rec.data.student;
    var records = rec.data.records || {};
    var profile = (records.Student && records.Student[0]) || {};
    var totals = (records.StudentAttendance && records.StudentAttendance[0]) || null;
    var leaves = records.LeaveRequest || [];
    var duty = records.ODRequest || [];
    var graduate = s.outcome === 'graduated';
    var stat = function (label, value, hint) { return '<div><small>' + h(label) + '</small><b>' + h(value) + '</b><span>' + h(hint) + '</span></div>'; };
    var field = function (k, v) { return '<div><span>' + h(k) + '</span><b>' + h(v || '—') + '</b></div>'; };
    var list = function (rows) { return rows.length ? '<ul class="arc-lines">' + rows.join('') + '</ul>' : '<div class="arc-empty">None recorded.</div>'; };
    var body;
    if (rec.tab === 'attendance') {
      body = list(((totals && totals.records) || []).map(function (r) {
        return line('book-open', r.subjectName || r.subjectTrackId, num(r.classesAttended) + ' of ' + num(r.classesHeld) + ' periods', r.classesHeld ? Math.round(r.classesAttended / r.classesHeld * 100) + '%' : '—');
      }));
      if (!graduate) body = '<p class="arc-safe">' + icon('home') + ' Attendance totals of arrear students stay in Muster.</p>' + body;
    } else if (rec.tab === 'leave') {
      body = list(leaves.map(function (l) {
        return line('calendar', (l.leaveType || l.type || 'Leave') + ' · ' + (l.reason || ''), [l.fromDate || l.from, l.toDate || l.to].filter(Boolean).join(' to '), l.status || '');
      }).concat(duty.map(function (o) {
        return line('arrow-right', 'On duty · ' + ((o.eventDetails && o.eventDetails.name) || ''), (o.dates || []).join(', '), o.status || '');
      })));
    } else if (rec.tab === 'classes') {
      body = '<ul class="arc-lines"><li><span class="arc-li-ic">' + icon('users') + '</span><span><b>' + h(s.className) + '</b><small>' + h(s.deptCode) + ' · ' + h(batchName(s.batch)) + '</small></span><em><button type="button" class="arc-btn" data-act="class-view" data-a="' + h(rec.archiveId) + '" data-ref="' + h(s.classRef) + '">Open class</button></em></li></ul>';
    } else {
      var overall = totals ? totals.overallPercentage + '%' : '—';
      body = '<div class="arc-stats">' + stat('Attendance', overall, graduate ? 'overall' : 'kept in Muster') + stat('Leave requests', num(leaves.length), leaves.length ? 'see Leave and OD' : 'none') +
        stat('On duty', num(duty.length), 'requests') + stat('Trust score', profile.trust ? profile.trust.score : '—', graduate ? 'at archiving' : num((records.TrustEvent || []).length) + ' ledger lines archived') + '</div>' +
        (graduate ? '<div class="arc-fields">' + field('Roll no.', profile.rollNo) + field('Email', profile.email) + field('Gender', profile.gender) + field('Residency', profile.residency) +
          field('Admission', profile.admissionType) + field('Admission year', profile.admissionYear) + field('Devices', (records.StudentDevice || []).length ? num(records.StudentDevice.length) + ' unbound' : 'none') + field('Sign-in', 'Turned off') + '</div>'
          : '<p class="arc-safe">' + icon('home') + ' This student is still in Muster with arrears. The vault holds their trust ledger and daily marks.</p>');
    }
    var tab = function (key, label) { return '<button type="button" role="tab" data-act="rtab" data-rtab="' + key + '" aria-selected="' + (rec.tab === key) + '">' + label + '</button>'; };
    dialog('<header class="arc-rec-head">' + avatar(s.name) + '<div><span class="arc-chip-dark">' + icon('lock') + ' Archived · read-only</span><h2>' + h(s.name) + '</h2><p class="arc-dim"><code>' + h(s.regNo) + '</code> · ' + h(s.className) + ' · ' + h(batchName(s.batch)) + '</p></div>' +
      '<div class="arc-rec-actions"><button type="button" class="arc-btn" data-act="export" data-a="' + h(rec.archiveId) + '" data-ref="' + h(s.ref) + '">' + icon('download') + ' Export PDF</button>' +
      (graduate ? '<button type="button" class="arc-btn arc-btn-danger" data-act="restore" data-a="' + h(rec.archiveId) + '" data-ref="' + h(s.ref) + '">' + icon('undo') + ' Restore to Muster</button>' : '') +
      '<button type="button" class="arc-btn arc-btn-quiet" data-act="close" aria-label="Close">' + icon('x') + '</button></div></header>' +
      '<div class="arc-tabs" role="tablist">' + tab('overview', 'Overview') + tab('attendance', 'Attendance') + tab('leave', 'Leave and OD') + tab('classes', 'Classes') + '</div>' +
      '<p class="arc-safe">' + icon('eye') + ' Decrypted from ' + h(rec.archiveId) + ' for this view only. Opened ' + h(rec.openedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })) + ', logged.</p>' + body, 'is-wide');
  }

  function askRestore(archiveId, ref) {
    dialog('<h2>Restore this student to Muster?</h2><p>Their records are put back. Their old password is not in the vault: reset it from the Students tab before they can sign in.</p>' + stepUpFields('restore') +
      '<div class="arc-dialog-foot"><button type="button" class="arc-btn" data-act="close">Cancel</button><button type="button" class="arc-btn arc-btn-danger" data-act="restore-go" data-a="' + h(archiveId) + '" data-ref="' + h(ref) + '">Restore</button></div>');
  }

  // ── Class view ──
  function openClass(archiveId, ref) {
    get('/vault/' + archiveId + '/classes/' + ref).then(data).then(function (c) {
      closeDialog();
      renderClass(archiveId, c);
    }).catch(failed);
  }

  function timetable(rows) {
    if (!rows.length) return '<div class="arc-empty">No timetable was live for this class.</div>';
    var days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].filter(function (d) { return rows.some(function (r) { return r.day === d; }); });
    var starts = rows.map(function (r) { return r.start; }).filter(function (v, i, all) { return all.indexOf(v) === i; }).sort();
    return '<div class="arc-scroll"><table class="arc-tt"><thead><tr><th></th>' + starts.map(function (s) { return '<th>' + h(s) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      days.map(function (d) {
        return '<tr><th>' + d + '</th>' + starts.map(function (s) {
          var here = rows.filter(function (r) { return r.day === d && r.start === s; })[0];
          return here ? '<td><span title="' + h(here.teacherName) + '">' + h(here.subjectName || here.activityLabel) + '</span></td>' : '<td></td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>';
  }

  function renderClass(archiveId, c) {
    var rows = (c.records && c.records.Timetable) || [];
    root().innerHTML = head(c['class'].name, (c['class'].deptCode || '') + '. Archived into ' + archiveId + '. Read-only.',
      timerPill() + '<button type="button" class="arc-btn" data-act="open-archive" data-a="' + h(archiveId) + '">' + icon('arrow-left') + ' Back to vault</button>') +
      '<div class="arc-two arc-two-wide"><section class="arc-card"><header class="arc-card-head"><span class="arc-li-ic">' + icon('calendar') + '</span><div><h3>Final timetable</h3><small>' + h(plural((c.registers || []).length, 'daily register')) + ' in the vault</small></div></header>' + timetable(rows) + '</section>' +
      '<div><section class="arc-card"><header class="arc-card-head"><span class="arc-li-ic">' + icon('book-open') + '</span><div><h3>Subjects and staff</h3></div></header>' +
      (c.assignments.length ? '<ul class="arc-lines">' + c.assignments.map(function (a) { return line('book-open', a.subjectName || 'Subject', a.teacherName, ''); }).join('') + '</ul>' : '<div class="arc-empty">No staff assignments.</div>') +
      '</section><section class="arc-card"><header class="arc-card-head"><span class="arc-li-ic is-warn">' + icon('hourglass') + '</span><div><h3>Still in Muster</h3><small>arrears</small></div></header>' +
      (c.stillInMuster.length ? '<ul class="arc-lines">' + c.stillInMuster.map(function (s) { return line('user', s.name, s.regNo, ''); }).join('') + '</ul>' : '<div class="arc-empty">No one.</div>') +
      '</section></div></div>';
    startClock();
  }

  // ── Dialog ──
  var opener = null;
  function dialog(html, cls) {
    var overlay = el('arc-overlay');
    if (!overlay) {
      opener = document.activeElement;
      overlay = document.createElement('div');
      overlay.id = 'arc-overlay';
      overlay.className = 'arc-overlay';
      overlay.addEventListener('click', onClick);
      document.body.appendChild(overlay);
    }
    overlay.innerHTML = '<div class="arc-dialog ' + (cls || '') + '" role="dialog" aria-modal="true" tabindex="-1">' + html + '</div>';
    overlay.firstChild.focus();
  }
  function closeDialog() {
    var overlay = el('arc-overlay');
    if (!overlay) return;
    overlay.remove(); // the decrypted record goes with it
    S.record = null;
    if (opener && opener.focus && document.contains(opener)) opener.focus();
    opener = null;
  }

  // ── Events ──
  function onClick(e) {
    if (e.target.id === 'arc-overlay') return closeDialog();
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var d = b.dataset;
    var act = d.act;
    if (act === 'reload') return route();
    if (act === 'home') return go({ view: 'home' });
    if (act === 'vault') return go({ view: 'vault' });
    if (act === 'close') return closeDialog();
    if (act === 'start') return startBatch(d.batch, null, b);
    if (act === 'by-hand') return markByHand(d.batch);
    if (act === 'by-hand-go') {
      var reason = el('arc-reason').value.trim();
      return reason ? startBatch(d.batch, reason, b) : say('Give a reason', 'danger');
    }
    if (act === 'continue') return go({ view: 'wizard', batch: d.batch, step: d.status === 'running' || d.status === 'failed' ? 'run' : 'pick' });
    if (act === 'class') { S.classId = d.id; return renderPick(); }
    if (act === 'filter') { S.filter = d.filter; return renderPick(); }
    if (act === 'pick') { if (b.checked) S.selected[d.id] = true; else delete S.selected[d.id]; return renderPick(); }
    if (act === 'pick-all') { shownStudents().forEach(function (s) { if (b.checked) S.selected[s.id] = true; else delete S.selected[s.id]; }); return renderPick(); }
    if (act === 'clear') { S.selected = {}; return renderPick(); }
    if (act === 'mark') {
      return withBtn(b, { busy: 'Saving…', done: 'Saved', doneMs: 300 }, function () {
        return save([d.id], d.outcome).then(renderPick);
      }).catch(function (err) {
        if (err && err.status === 423) { closeDialog(); stopClock(); return renderLocked(); }
        if (typeof dbToast === 'function') dbToast('The changes weren’t saved. Give it another try.', 'error');
      });
    }
    if (act === 'bulk') {
      return withBtn(b, { busy: 'Saving…', done: 'Saved', doneMs: 300 }, function () {
        return save(Object.keys(S.selected), d.outcome).then(function () { S.selected = {}; renderPick(); });
      }).catch(function (err) {
        if (err && err.status === 423) { closeDialog(); stopClock(); return renderLocked(); }
        if (typeof dbToast === 'function') dbToast('The changes weren’t saved. Give it another try.', 'error');
      });
    }
    if (act === 'to-pick') return go({ view: 'wizard', batch: S.job.batch, step: 'pick' });
    if (act === 'to-review') return toReview(b);
    if (act === 'to-review-back') return go({ view: 'wizard', batch: S.job.batch, step: 'review' });
    if (act === 'to-secure') return go({ view: 'wizard', batch: params().batch, step: 'secure' });
    if (act === 'send-code') return sendCode(b);
    if (act === 'run') return startRun(b);
    if (act === 'receipt-view') return go({ view: 'wizard', step: 'done', a: d.a });
    if (act === 'receipt') return window.MusterExport.trigger({ button: b, reportType: 'archive-receipt-pdf', format: 'pdf', sourcePortal: 'control', sourcePage: window.location.pathname, title: 'Archive Receipt (' + d.a + ')', options: { archiveId: d.a } }).catch(failed);
    if (act === 'undo') return askUndo(d.a);
    if (act === 'undo-go') {
      return confirmSelf(b, function (stepUpId) {
        return post('/' + d.a + '/undo', { stepUpId: stepUpId }).then(function () { go({ view: 'home' }); });
      });
    }
    if (act === 'open-archive') return go({ view: 'vault', a: d.a });
    if (act === 'unlock') {
      return confirmSelf(b, function (stepUpId) { return post('/vault/unlock', { stepUpId: stepUpId }).then(function () { route(); }); });
    }
    if (act === 'lock') return withBtn(b, { busy: 'Locking…', done: 'Locked' }, function () { return post('/vault/lock').then(function () { stopClock(); renderLocked(); }); }).catch(failed);
    if (act === 'pick-archive') return go({ view: 'vault', a: d.a });
    if (act === 'vtab') return go({ view: 'vault', a: S.vault.archive.archiveId, vtab: d.vtab });
    if (act === 'clear-search') { S.vault.results = null; S.vault.query = ''; return renderVault(); }
    if (act === 'record') return openRecord(d.a, d.ref, d.kind);
    if (act === 'rtab') { S.record.tab = d.rtab; return showRecord(); }
    if (act === 'class-view') return openClass(d.a, d.ref);
    if (act === 'export') return window.MusterExport.trigger({ button: b, reportType: 'archive-student-pdf', format: 'pdf', sourcePortal: 'control', sourcePage: window.location.pathname, title: 'Archive Vault Record (' + d.a + ')', options: { archiveId: d.a, docId: d.ref } }).catch(failed);
    if (act === 'restore') return askRestore(d.a, d.ref);
    if (act === 'restore-go') {
      return confirmSelf(b, function (stepUpId) {
        return post('/vault/' + d.a + '/students/' + d.ref + '/restore', { stepUpId: stepUpId }).then(function () {
          closeDialog();
        });
      });
    }
  }

  var bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    var page = root();
    page.addEventListener('click', onClick);
    page.addEventListener('input', function (e) {
      if (e.target.id !== 'arc-search') return;
      S.search = e.target.value;
      el('arc-rows').innerHTML = pickRows();
    });
    page.addEventListener('change', function (e) {
      if (e.target.id === 'arc-import') importList(e.target.files[0]);
    });
    page.addEventListener('submit', function (e) {
      if (e.target.id !== 'arc-vsearch') return;
      e.preventDefault();
      searchVault(el('arc-q').value);
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDialog(); });
  }

  window.archiveInit = function () {
    if (!root()) return;
    bind();
    route();
  };
})();
