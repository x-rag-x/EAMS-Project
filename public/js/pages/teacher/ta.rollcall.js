/**
 * public/js/pages/teacher/ta.rollcall.js
 * Roll call (manual attendance). List view by default, grid view optional. Also used to fix saved attendance, to mark a late
 * class, and to review the result of Quick Pass / Scan Live / Rep Share (they pass `preset` marks and the session ids to save with).
 * Data: students, GET /api/attendance (saved), GET /api/attendance/entitlements (on-duty / leave locks), GET /api/leave/approved-for-date.
 * Save: POST /api/attendance (the server re-checks policy, lock window, backdate limit and entitlements).
 */
(function () {
  'use strict';
  var TA = window.TeacherTA, L = TA.L, esc = TA.esc;
  var root = null;
  var S = null;   // per-open state

  function fresh(opts) {
    return { rows: [], pctById: {}, q: '', f: 'all', view: 'list', undo: [], loading: true, error: '', msg: '', saving: false, saveJustSaved: false, savePct: 0, saveStage: '', saveTimer: null, saveDoneTimer: null, saveErr: '',
      saved: false, savedAt: null, readOnly: false, lockReason: '', editUntil: null, extra: (opts && opts.extra) || {}, method: (opts && opts.method) || '', preset: (opts && opts.preset) || null, built: false };
  }

  function stopSaveTimers() {
    if (!S) return;
    if (S.saveTimer) { clearInterval(S.saveTimer); S.saveTimer = null; }
    if (S.saveDoneTimer) { clearTimeout(S.saveDoneTimer); S.saveDoneTimer = null; }
  }

  function open(opts) {
    stopSaveTimers();
    root = TA.root('roll');
    TA.delegate(root, handlers);
    TA.onLeave('roll', stopSaveTimers);
    S = fresh(opts);
    TA.view('roll');
    shell();
    load();
  }

  function load() {
    var s = TA.sel;
    S.loading = true; S.error = ''; shell();
    Promise.all([
      TA.roster(s.classId),
      TA.get('/api/attendance?classId=' + encodeURIComponent(s.classId) + '&date=' + encodeURIComponent(s.date) + '&subjectId=' + encodeURIComponent(s.subjectId)).then(TA.list).catch(function () { return []; }),
      TA.dayFacts(s)
    ]).then(function (r) {
      var roster = r[0], recs = r[1].filter(function (a) {
        var nums = Array.isArray(a.periodNumbers) && a.periodNumbers.length ? a.periodNumbers.map(Number) : [Number(a.periodNumber)];
        return s.periodNumbers.some(function (p) { return nums.indexOf(p) >= 0; });
      });
      var existing = {};
      recs.forEach(function (a) { existing[a.studentTrackId] = a.status === 'present' ? 'present' : 'absent'; });
      if (S.preset) Object.keys(S.preset).forEach(function (k) { existing[k] = S.preset[k]; });
      if (!roster.length) { S.loading = false; S.error = 'No students found in this class.'; shell(); return; }
      var hasSaved = recs.length > 0;
      var facts = r[2];
      var pctById = {};
      roster.forEach(function (st) {
        var key = String(st.trackId || st._id || '');
        if (key && typeof st.attendancePercentage === 'number') pctById[key] = st.attendancePercentage;
      });
      S.pctById = pctById;
      S.rows = L.buildRows(roster, { defaultStatus: TA.defaultStatus(), existing: hasSaved || S.preset ? existing : {}, entitlements: facts.entitlements, leaves: facts.leaves });
      // saved + preset marks that the sheet did not cover keep the default; students outside the preset stay as defaulted
      S.saved = hasSaved && !S.preset;
      var att = s.attendance || {};
      S.savedAt = att.markedAt || null;
      if (hasSaved && recs[0]) { TA.topic = TA.topic || recs[0].topic || ''; TA.notes = TA.notes || recs[0].notes || ''; }
      lockCheck(hasSaved);
      S.loading = false; shell();
    }).catch(function (e) { S.loading = false; S.error = e.message || 'Could not load the class list.'; shell(); });
  }

  /** Read-only when marking is locked, editing is switched off for saved sheets, or the lock window has passed. */
  function lockCheck(hasSaved) {
    var p = TA.policy, s = TA.sel;
    S.readOnly = false; S.lockReason = ''; S.editUntil = null;
    if (p.canMark === false) { S.readOnly = true; S.lockReason = 'Attendance marking is locked by the administrator.'; return; }
    if (hasSaved && p.editAllowed === false) { S.readOnly = true; S.lockReason = 'Editing saved attendance is switched off by the administrator.'; return; }
    if (hasSaved && s.attendance && s.attendance.markedAt && Number(p.lockHours) > 0) {
      var until = new Date(s.attendance.markedAt).getTime() + Number(p.lockHours) * 3600000; S.editUntil = until;
      if (Date.now() >= until) { S.readOnly = true; S.lockReason = 'The edit window closed at ' + TA.fmtUntil(until) + '. Ask your HoD to reopen it.'; }
    }
    if (s.kind === 'lk') { S.readOnly = true; S.lockReason = S.lockReason || 'This attendance is locked. Ask your HoD to reopen it.'; }
  }

  // ── rendering ──
  function shell() {
    if (!root) return;
    var s = TA.sel;
    if (S.loading) { root.innerHTML = TA.sessionHeader({ tag: 'rc', tagIcon: 'clipboard-check', tagText: 'Roll call' }) + TA.loading('Loading students…'); return; }
    if (S.error) { root.innerHTML = TA.sessionHeader({ tag: 'rc', tagIcon: 'clipboard-check', tagText: 'Roll call' }) + TA.errorState(S.error, 'reload'); return; }
    root.innerHTML = '<div id="rc-head"></div><div id="rc-ban"></div><div id="rc-msg"></div><div class="cnts" id="rc-cnt" aria-live="polite"></div>' +
      '<div class="tb"><label class="srch">' + TA.icon('search', 16) + '<span class="ta-sr">Search students</span><input class="fi" type="search" id="rc-q" placeholder="Search name or last 3 digits" value="' + esc(S.q) + '" data-ta-input="q" autocomplete="off"></label>' +
      '<div class="seg" role="group" aria-label="Show" id="rc-filters"></div>' +
      '<div class="seg vt" role="group" aria-label="View" id="rc-view"></div>' +
      '<span style="margin-left:auto;display:flex;flex-wrap:wrap;gap:8px" id="rc-bulk"></span></div>' +
      '<p class="ta-note" id="rc-hint"></p><div id="rc-list"></div>' +
      '<div class="two" style="margin-top:20px"><div><label class="lb2" for="rc-topic">Topic covered ' + (TA.policy && TA.policy.remarkRequired ? '<span style="margin-left:6px;padding:1px 8px;border-radius:99px;background:#fdecec;color:#b42318;font-size:10px">Required</span>' : '<span style="margin-left:6px;font-size:11px;color:var(--tmu)">(optional)</span>') + '</label><input id="rc-topic" class="fi" value="' + esc(TA.topic) + '" data-ta-input="topic" placeholder="e.g. Normalization, 1NF to BCNF" autocomplete="off"' + (S.readOnly ? ' readonly' : '') + '></div>' +
      '<div><label class="lb2" for="rc-notes">Period notes</label><input id="rc-notes" class="fi" value="' + esc(TA.notes) + '" data-ta-input="notes" placeholder="e.g. Assignment 2 given, due Monday" autocomplete="off"' + (S.readOnly ? ' readonly' : '') + '></div></div>' +
      '<div id="rc-bar"></div>';
    S.built = true; paint();
  }

  function isDevEnv() {
    var pub = window._pubSettings || window._publicSettings || (window.Guard && window.Guard.publicSettings) || null;
    if (pub && typeof pub.isDev === 'boolean') return pub.isDev;
    if (pub && pub.security && typeof pub.security.isDev === 'boolean') return pub.security.isDev;
    var host = (window.location && window.location.hostname) || '';
    return host === 'localhost' || host === '127.0.0.1';
  }

  function shuffleInPlace(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  function markRandomAbsent(rows) {
    var unlockedIdx = [];
    var eligibleIdx = [];
    var skippedBelow75 = 0;
    var pctById = (S && S.pctById) || {};

    rows.forEach(function (r, idx) {
      if (r.locked) return;
      unlockedIdx.push(idx);
      var pct = pctById[String(r.id)];
      if (typeof pct === 'number' && pct < 75) {
        skippedBelow75++;
      } else {
        eligibleIdx.push(idx);
      }
    });

    if (!unlockedIdx.length) return { rows: rows, changed: false, msg: 'No unlocked students to randomize.' };
    if (!eligibleIdx.length) return { rows: rows, changed: false, msg: 'All unlocked students are below 75% attendance; none marked absent.' };

    // Pick between ~20% and ~60% of unlocked students (capped at eligible students >= 75%)
    var maxA = Math.max(1, Math.round(unlockedIdx.length * 0.60));
    var loA = Math.max(1, Math.floor(unlockedIdx.length * 0.20));
    var targetAbsent = Math.min(eligibleIdx.length, loA + Math.floor(Math.random() * Math.max(1, maxA - loA + 1)));

    shuffleInPlace(eligibleIdx);
    var absentSet = {};
    for (var k = 0; k < targetAbsent; k++) {
      absentSet[eligibleIdx[k]] = true;
    }

    var nextRows = rows.map(function (r, idx) {
      if (r.locked) return r;
      return Object.assign({}, r, { mark: absentSet[idx] ? 'a' : 'p' });
    });
    var c = L.counts(nextRows);
    var skipNote = skippedBelow75 > 0 ? (' (skipped ' + skippedBelow75 + ' below 75%)') : '';
    return { rows: nextRows, changed: true, msg: 'Dev random: marked ' + c.a + ' absent, ' + c.present + ' present' + skipNote + '.' };
  }

  function paint() {
    if (!S.built || !document.getElementById('rc-head')) return;
    if (root) {
      root.classList.toggle('ta-is-saving', Boolean(S.saving));
      root.setAttribute('aria-busy', S.saving ? 'true' : 'false');
    }
    var busy = Boolean(S.saving);
    var c = L.counts(S.rows), T = c.total, pct = function (n) { return T ? Math.round(n / T * 1000) / 10 : 0; };
    var chips = S.readOnly ? TA.chip('n', 'Locked', 'lock') : S.saved ? TA.chip('g', 'Saved' + (S.savedAt ? ' ' + TA.fmtTime(S.savedAt) : ''), 'check') : TA.chip('a', 'Not saved', 'clock');
    document.getElementById('rc-head').innerHTML = TA.sessionHeader({ tag: 'rc', tagIcon: 'clipboard-check', tagText: S.method || 'Roll call', students: T, chips: chips });
    var backBtn = root && root.querySelector('.sh .back');
    if (backBtn) backBtn.disabled = busy;
    document.getElementById('rc-ban').innerHTML = S.readOnly ? '<div class="ban r" role="note">' + TA.icon('lock', 16) + '<span><b>This attendance is locked.</b> ' + esc(S.lockReason) + '</span></div>' : '';
    document.getElementById('rc-msg').innerHTML = TA.toastBar(S.msg);
    document.getElementById('rc-cnt').innerHTML =
      '<div class="cn g"><b>' + c.present + '</b><span>Present</span></div><div class="cn r"><b>' + c.a + '</b><span>Absent</span></div><div class="cn u"><b>' + c.u + '</b><span>Unmarked</span></div>' +
      '<div class="cn"><b>' + T + '</b><span>Students</span><div class="pbar" aria-hidden="true"><i class="g" style="width:' + pct(c.p) + '%"></i><i class="o" style="width:' + pct(c.o) + '%"></i><i class="r" style="width:' + pct(c.a) + '%"></i></div></div>';
    var flagged = S.rows.filter(function (r) { return r.flagged; }).length;
    var FL = [['all', 'All ' + T], ['absent', 'Absent ' + c.a], ['flag', 'Leave / OD / self-absent' + (flagged ? ' ' + flagged : '')], ['unmarked', 'Unmarked ' + c.u]];
    document.getElementById('rc-filters').innerHTML = FL.map(function (f) { return '<button type="button" aria-pressed="' + (S.f === f[0]) + '" data-ta="filter" data-f="' + f[0] + '"' + (busy ? ' disabled' : '') + '>' + esc(f[1]) + '</button>'; }).join('');
    document.getElementById('rc-view').innerHTML = '<button type="button" aria-pressed="' + (S.view === 'list') + '" data-ta="view" data-v="list"' + (busy ? ' disabled' : '') + '>' + TA.icon('list', 14) + ' List</button><button type="button" aria-pressed="' + (S.view === 'grid') + '" data-ta="view" data-v="grid"' + (busy ? ' disabled' : '') + '>' + TA.icon('layout-grid', 14) + ' Grid</button>';
    var qEl = document.getElementById('rc-q');
    if (qEl) qEl.disabled = busy;
    var topicEl = document.getElementById('rc-topic');
    if (topicEl) topicEl.disabled = busy;
    var notesEl = document.getElementById('rc-notes');
    if (notesEl) notesEl.disabled = busy;
    var ro = S.readOnly || busy;
    var randBtn = isDevEnv()
      ? '<button class="bt sm ta-dev-rand" type="button" data-ta="rand" title="Development only: randomly mark students absent for testing"' + (ro ? ' disabled' : '') + '>' + TA.icon('sparkles', 15) + ' Random</button>'
      : '';
    document.getElementById('rc-bulk').innerHTML = randBtn + '<button class="bt sm" type="button" data-ta="allp"' + (ro ? ' disabled' : '') + '>' + TA.icon('check-circle', 15) + ' All present</button><button class="bt sm" type="button" data-ta="alla"' + (ro ? ' disabled' : '') + '>' + TA.icon('x-circle', 15) + ' All absent</button><button class="bt sm" type="button" data-ta="undo"' + (ro || !S.undo.length ? ' disabled' : '') + '>' + TA.icon('rotate-ccw', 15) + ' Undo</button>';
    document.getElementById('rc-hint').textContent = S.view === 'list' ? 'Click anywhere on a row to switch P ↔ A, or use the P / A buttons. On-duty students are locked as present.' : 'Tap a card to switch present ↔ absent. On-duty students are locked as present.';
    list();
    bar(c);
  }

  function list() {
    var host = document.getElementById('rc-list'); if (!host) return;
    var rows = L.filterRows(S.rows, S.q, S.f), ro = S.readOnly || Boolean(S.saving);
    if (!rows.length) { host.innerHTML = '<p style="padding:28px;text-align:center;color:var(--tmu);font-size:13px">' + (S.q ? 'No students match “' + esc(S.q) + '”.' : 'No students in this filter.') + '</p>'; return; }
    if (S.view === 'grid') {
      host.innerHTML = '<div class="grid" role="list">' + rows.map(function (r) {
        var word = r.mark === 'p' ? 'present' : r.mark === 'a' ? 'absent' : r.mark === 'o' ? 'on-duty, locked present' : 'not marked';
        return '<button class="st ' + r.mark + '" type="button" role="listitem" aria-label="' + esc(r.name + ', ' + r.reg + ', ' + word + (r.tag ? ', ' + r.tag : '')) + '"' + (ro ? ' disabled' : '') + ' data-ta="toggle" data-i="' + r.i + '"><span class="no">' + esc(r.no) + '</span><span class="nm">' + esc(r.name) + '</span>' +
          (r.tag ? '<span class="tg ' + r.tagCls + '">' + esc(r.tag) + '</span>' : '') + '<span class="mk">' + (r.mark === 'p' || r.mark === 'o' ? TA.icon('check', 14) : (r.mark === 'a' ? TA.icon('x', 14) : '')) + '</span></button>';
      }).join('') + '</div>'; return;
    }
    host.innerHTML = '<div class="lt" role="table" aria-label="Students in ' + esc(TA.sel.className) + '"><div class="lh" role="row"><span role="columnheader">S.No</span><span role="columnheader">Reg No</span><span role="columnheader">Student name</span><span role="columnheader" style="text-align:center">Present / Absent</span></div>' +
      rows.map(function (r) {
        var clk = ro || r.locked ? '' : 'clk', lockPA = ro || r.locked;
        return '<div class="lr ' + r.mark + ' ' + clk + '" role="row" title="' + esc(ro ? '' : r.locked ? 'Locked' : 'Click to switch present / absent') + '"' + (clk ? ' data-ta="toggle" data-i="' + r.i + '"' : '') + '>' +
          '<span class="sn" role="cell">' + (r.i + 1) + '</span><span class="rg" role="cell">' + esc(r.head) + '<b>' + esc(r.no) + '</b></span>' +
          '<span class="nmc" role="cell"><b>' + esc(r.name) + '</b>' + (r.tag ? '<span class="tg ' + r.tagCls + '">' + esc(r.tag) + '</span>' : '') + '</span>' +
          '<span class="pac" role="cell"><span class="pa" role="group" aria-label="Mark ' + esc(r.name) + '"><button class="p" type="button" aria-pressed="' + (r.mark === 'p' || r.mark === 'o') + '"' + (lockPA ? ' disabled' : '') + ' data-ta="setp" data-i="' + r.i + '">P</button>' +
          '<button class="a" type="button" aria-pressed="' + (r.mark === 'a') + '"' + (lockPA ? ' disabled' : '') + ' data-ta="seta" data-i="' + r.i + '">A</button></span></span></div>';
      }).join('') + '</div>';
  }

  function bar(c) {
    var host = document.getElementById('rc-bar'); if (!host) return;
    var st = L.saveState(S.rows, TA.topic, { readOnly: S.readOnly, topicRequired: !!(TA.policy && TA.policy.remarkRequired) });
    var title, sub, dot = '';
    if (S.saving) {
      title = 'Saving attendance · ' + c.total + ' student' + (c.total === 1 ? '' : 's');
      sub = S.saveStage || 'Sending attendance sheet to server…';
    } else if (S.readOnly) { dot = 'lk'; title = 'Locked · ' + c.present + ' of ' + c.total + ' present'; sub = 'Read-only. ' + S.lockReason; }
    else if (S.saved) { dot = 'ok'; title = 'Saved · ' + c.present + ' present, ' + c.a + ' absent'; sub = 'Students and their advisor can see it now.' + (S.editUntil ? ' You can edit until ' + TA.fmtUntil(S.editUntil) + '.' : ''); }
    else { title = c.u ? c.u + ' student' + (c.u === 1 ? '' : 's') + ' still unmarked' : 'Ready to save · ' + c.present + ' present, ' + c.a + ' absent'; sub = st.canSave ? 'Nothing is recorded until you save.' : st.reason; }
    var pct = Math.max(0, Math.min(100, Math.round(S.savePct || 0)));
    host.innerHTML = '<div class="sbar' + (S.saving ? ' is-saving' : '') + '"><span class="dot ' + dot + '" aria-hidden="true"></span><div><b>' + esc(title) + '</b><small id="rc-save-sub">' + esc(S.saveErr || sub) + '</small></div><span class="sp">' +
      (!S.saving && (S.saved || S.readOnly) ? '<button class="bt" type="button" data-ta="done">Done</button>' : '') +
      (S.readOnly ? '' : '<button class="bt pri" type="button" data-ta="save"' + (!st.canSave || S.saving || S.saveJustSaved ? ' disabled' : '') + '>' + (S.saving ? '<span class="ta-spin" aria-hidden="true"></span> <span id="rc-save-lbl">Saving… ' + pct + '%</span>' : (S.saveJustSaved ? TA.icon('check', 16) + ' Saved' : TA.icon('save', 16) + ' ' + (S.saved ? 'Save changes' : 'Save attendance'))) + '</button>') + '</span></div>';
  }

  function updateSaveProgressText() {
    var pct = Math.max(0, Math.min(100, Math.round(S.savePct || 0)));
    var lbl = document.getElementById('rc-save-lbl');
    if (lbl) lbl.textContent = 'Saving… ' + pct + '%';
    var sub = document.getElementById('rc-save-sub');
    if (sub && S.saveStage) sub.textContent = S.saveStage;
  }

  // ── actions ──
  function apply(res, msg) {
    if (!res.changed) { if (res.msg) { S.msg = res.msg; paint(); } return; }
    S.undo.push(S.rows); if (S.undo.length > 50) S.undo.shift();
    S.rows = res.rows; S.saved = false; S.saveErr = ''; S.msg = res.msg || msg || ''; paint();
  }
  var handlers = {
    reload: function () { if (S.saving) return; load(); },
    back: function () { if (S.saving) return; TA.back(); },
    done: function () { if (S.saving) return; TA.back(); },
    q: function (el) { if (S.saving) return; S.q = el.value; list(); },
    topic: function (el) { if (S.saving) return; TA.topic = el.value; S.saved = false; var c = L.counts(S.rows); bar(c); },
    notes: function (el) { if (S.saving) return; TA.notes = el.value; S.saved = false; bar(L.counts(S.rows)); },
    filter: function (el) { if (S.saving) return; S.f = el.getAttribute('data-f'); paint(); },
    view: function (el) { if (S.saving) return; S.view = el.getAttribute('data-v'); paint(); },
    toggle: function (el) { if (S.saving) return; apply(L.toggleRow(S.rows, +el.getAttribute('data-i'), null, S.readOnly)); },
    setp: function (el) { if (S.saving) return; apply(L.toggleRow(S.rows, +el.getAttribute('data-i'), 'p', S.readOnly)); },
    seta: function (el) { if (S.saving) return; apply(L.toggleRow(S.rows, +el.getAttribute('data-i'), 'a', S.readOnly)); },
    allp: function () { if (S.saving) return; var r = L.markAll(S.rows, 'p', S.readOnly); r.msg = S.rows.some(function (x) { return x.flagged && !x.locked; }) ? 'Everyone marked present. Students with leave or self-absent are now present too, so check them.' : ''; apply(r); },
    alla: function () { if (S.saving) return; var r = L.markAll(S.rows, 'a', S.readOnly); r.msg = 'Everyone marked absent except on-duty students.'; apply(r); },
    rand: function () { if (S.saving || S.readOnly || !isDevEnv()) return; apply(markRandomAbsent(S.rows)); },
    undo: function () { if (S.saving || S.readOnly || !S.undo.length) return; S.rows = S.undo.pop(); S.saved = false; S.msg = 'Undid the last change.'; paint(); },
    save: function () {
      var st = L.saveState(S.rows, TA.topic, { readOnly: S.readOnly, topicRequired: !!(TA.policy && TA.policy.remarkRequired) });
      if (!st.canSave || S.saving) return;
      stopSaveTimers();
      var total = S.rows.length || 1;
      var startedAt = Date.now();
      var estMs = Math.max(900, total * 22);
      S.saving = true;
      S.saveJustSaved = false;
      S.saveErr = '';
      S.savePct = 10;
      S.saveStage = 'Preparing ' + total + ' student record' + (total === 1 ? '' : 's') + '…';
      paint();
      S.saveTimer = setInterval(function () {
        if (!S.saving) { stopSaveTimers(); return; }
        var elapsed = Date.now() - startedAt;
        // Smooth asymptotic curve up to 99% so the indicator never stalls visibly at 92%
        var frac = 1 - Math.exp(-elapsed / estMs);
        var nextPct = Math.min(99, Math.max(S.savePct, Math.round(10 + frac * 89)));
        if (nextPct !== S.savePct) S.savePct = nextPct;
        if (S.savePct < 28) {
          S.saveStage = 'Preparing ' + total + ' student record' + (total === 1 ? '' : 's') + '…';
        } else if (S.savePct < 48) {
          S.saveStage = 'Saving attendance sheet…';
        } else {
          var estDone = Math.min(total, Math.max(1, Math.round(((S.savePct - 45) / 54) * total)));
          S.saveStage = 'Updating student counts (' + estDone + ' / ' + total + ')…';
        }
        // Update text nodes in-place so the CSS spinner element is never recreated or frozen
        updateSaveProgressText();
      }, 140);

      TA.saveAttendance(S.rows, S.extra).then(function () {
        stopSaveTimers();
        S.saved = true;
        S.saveJustSaved = true;
        S.savedAt = new Date().toISOString();
        S.undo = [];
        S.msg = '';
        S.savePct = 0;
        S.saveStage = '';
        var p = TA.policy;
        S.editUntil = Number(p.lockHours) > 0 ? Date.now() + Number(p.lockHours) * 3600000 : null;
        S.saveDoneTimer = setTimeout(function () {
          S.saveJustSaved = false;
          if (S.built) bar(L.counts(S.rows));
        }, 2000);
      }).catch(function (e) {
        stopSaveTimers();
        S.savePct = 0;
        S.saveStage = '';
        var rawMsg = (e && e.message) ? String(e.message).trim() : '';
        var isNetErr = !e || (!e.status && /failed to fetch|networkerror|load failed|network/i.test(rawMsg));
        S.saveErr = isNetErr
          ? 'Couldn’t reach the server. Check your connection and try again.'
          : (rawMsg || 'Could not save attendance.');
        TA.toast(S.saveErr, 'error');
      }).then(function () {
        S.saving = false;
        paint();
      });
    }
  };

  TA.rollcall = { open: open };
})();
