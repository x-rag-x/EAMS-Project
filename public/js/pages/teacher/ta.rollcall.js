/**
 * public/js/pages/teacher/ta.rollcall.js
 * Roll call (manual attendance). List view by default, grid view optional. Also used to fix saved attendance, to mark a late
 * class, and to review the result of Quick Pass / Scan Live / Rep Share (they pass `preset` marks and the session ids to save with).
 * Data: students, GET /api/attendance (saved), GET /api/attendance/entitlements (on-duty / leave locks), GET /api/leave/approved-for-date.
 * Save: POST /api/attendance (the server re-checks policy, lock window, backdate limit and entitlements).
 * Without network the sheet waits in the outbox (core/netStore.js). Marks not saved yet are kept on the device too, so a
 * reload or a closed tab does not lose them; that note holds student numbers and P/A, no names.
 */
(function () {
  'use strict';
  var TA = window.TeacherTA, L = TA.L, esc = TA.esc;
  var root = null;
  var S = null;   // per-open state

  function fresh(opts) {
    return { rows: [], pctById: {}, q: '', f: 'all', classTab: (opts && opts.classTab) || 'all', view: 'list', undo: [], loading: true, error: '', msg: '', saving: false, saveJustSaved: false, savePct: 0, saveStage: '', saveTimer: null, saveDoneTimer: null, saveErr: '',
      holdPhase: 'idle', holdStart: 0, holdLastSec: 0, holdCancelTimer: null, traceLevel: 0, traceTarget: 0, traceVel: 0, tracePerim: 540, traceRaf: 0, traceLastTs: 0,
      saved: false, savedAt: null, queued: null, savedByClass: {}, savedAtByClass: {}, queuedByClass: {}, readOnlyByClass: {}, lockReasonByClass: {}, editUntilByClass: {},
      notes: (opts && opts.notes) || null, readOnly: false, lockReason: '', editUntil: null, extra: (opts && opts.extra) || {}, method: (opts && opts.method) || '', preset: (opts && opts.preset) || null, built: false };
  }

  // ── marks not saved yet ──
  var TICKS = 'muster_roll_marks';
  function me() { var u = TA.ctx && TA.ctx.user; return String((u && (u.trackId || u._id)) || ''); }
  function keepTicks() {
    if (S.preset || S.readOnly) return;
    try { localStorage.setItem(TICKS, JSON.stringify({ user: me(), key: TA.sheetKey(TA.sel), at: Date.now(), topic: TA.topic || '', notes: TA.notes || '', marks: S.rows.reduce(function (o, r) { if (!r.locked) o[r.id] = r.mark; return o; }, {}) })); } catch (e) {}
  }
  function dropTicks() { try { localStorage.removeItem(TICKS); } catch (e) {} }
  function keptTicks() {
    try { var t = JSON.parse(localStorage.getItem(TICKS) || 'null'); return t && t.user === me() && t.key === TA.sheetKey(TA.sel) && Date.now() - t.at < 14 * 3600000 ? t : null; } catch (e) { return null; }
  }
  function putMarks(marks) { S.rows = S.rows.map(function (r) { return r.locked || !marks[r.id] ? r : Object.assign({}, r, { mark: marks[r.id] }); }); }

  function stopSaveTimers() {
    if (!S) return;
    if (S.saveTimer) { clearInterval(S.saveTimer); S.saveTimer = null; }
    if (S.saveDoneTimer) { clearTimeout(S.saveDoneTimer); S.saveDoneTimer = null; }
    if (S.holdCancelTimer) { clearTimeout(S.holdCancelTimer); S.holdCancelTimer = null; }
    if (S.traceRaf && typeof cancelAnimationFrame === 'function') { cancelAnimationFrame(S.traceRaf); S.traceRaf = 0; }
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
    var s = TA.sel, classes = TA.classesOf(s);
    S.loading = true; S.error = ''; shell();
    Promise.all([
      TA.combinedRoster(s),
      Promise.all(classes.map(function (c) {
        return TA.get(TA.savedMarksPath(c)).then(TA.list).catch(function () { return []; }).then(function (recs) { return { cls: c, recs: recs }; });
      })),
      TA.combinedDayFacts(s)
    ]).then(function (r) {
      var rosterBundle = r[0], roster = rosterBundle.all, recsByClass = r[1], facts = r[2];
      var existing = {}, hasAnySaved = false;
      S.savedByClass = {}; S.savedAtByClass = {}; S.queuedByClass = {};
      recsByClass.forEach(function (entry) {
        var c = entry.cls;
        var filtered = entry.recs.filter(function (a) {
          var nums = Array.isArray(a.periodNumbers) && a.periodNumbers.length ? a.periodNumbers.map(Number) : [Number(a.periodNumber)];
          return c.periodNumbers.some(function (p) { return nums.indexOf(p) >= 0; });
        });
        if (filtered.length > 0) {
          hasAnySaved = true;
          S.savedByClass[c.classId] = true;
          S.savedAtByClass[c.classId] = (c.attendance && c.attendance.markedAt) || (filtered[0] && filtered[0].markedAt) || null;
          filtered.forEach(function (a) { existing[a.studentTrackId] = a.status === 'present' ? 'present' : 'absent'; });
          if (!TA.topic && filtered[0].topic) TA.topic = filtered[0].topic;
          if (!TA.notes && filtered[0].notes) TA.notes = filtered[0].notes;
        }
      });
      if (S.preset) Object.keys(S.preset).forEach(function (k) { existing[k] = S.preset[k]; });
      if (!roster.length) { S.loading = false; S.error = 'No students found in this class.'; shell(); return; }
      var pctById = {};
      roster.forEach(function (st) {
        var key = String(st.trackId || st._id || '');
        if (key && typeof st.attendancePercentage === 'number') pctById[key] = st.attendancePercentage;
      });
      S.pctById = pctById;
      S.rows = L.buildRows(roster, { defaultStatus: TA.defaultStatus(), existing: hasAnySaved || S.preset ? existing : {}, entitlements: facts.entitlements, leaves: facts.leaves, notes: S.notes });
      S.saved = classes.length > 0 && classes.every(function (c) { return !!S.savedByClass[c.classId]; }) && !S.preset;
      var att = s.attendance || {};
      S.savedAt = att.markedAt || null;
      lockCheck(classes);
      var waitingSheet = !S.preset && window.MusterNet && window.MusterNet.find(TA.sheetKey(s)), ticks = !S.preset && keptTicks();
      if (waitingSheet) {
        putMarks((waitingSheet.body.records || []).reduce(function (o, rec) { o[rec.studentTrackId] = rec.status === 'P' || rec.status === 'present' ? 'p' : 'a'; return o; }, {}));
        TA.topic = waitingSheet.body.topic || TA.topic; TA.notes = waitingSheet.body.notes || TA.notes; S.queued = waitingSheet.at; S.saved = false;
      } else if (ticks && !S.readOnly && !(S.savedAt && new Date(S.savedAt).getTime() > ticks.at)) {
        putMarks(ticks.marks); TA.topic = TA.topic || ticks.topic; TA.notes = TA.notes || ticks.notes; S.saved = false;
        S.msg = 'Your marks from ' + TA.fmtTime(ticks.at) + ' are back. They are not saved yet.';
      }
      S.loading = false; shell();
    }).catch(function (e) { S.loading = false; S.error = e.message || 'Could not load the class list.'; shell(); });
  }

  /** Read-only check per class so a locked class stays read-only while an unsaved partner class remains editable. */
  function lockCheck(classes) {
    var p = TA.policy, s = TA.sel, list = classes || TA.classesOf(s);
    S.readOnlyByClass = {}; S.lockReasonByClass = {}; S.editUntilByClass = {};
    list.forEach(function (c) {
      var cid = c.classId, hasSaved = !!S.savedByClass[cid];
      if (p.canMark === false) { S.readOnlyByClass[cid] = true; S.lockReasonByClass[cid] = 'Attendance marking is locked by the administrator.'; return; }
      if (hasSaved && p.editAllowed === false) { S.readOnlyByClass[cid] = true; S.lockReasonByClass[cid] = 'Editing saved attendance is switched off by the administrator.'; return; }
      var markedAt = S.savedAtByClass[cid] || (c.attendance && c.attendance.markedAt) || null;
      if (hasSaved && markedAt && Number(p.lockHours) > 0) {
        var until = new Date(markedAt).getTime() + Number(p.lockHours) * 3600000;
        S.editUntilByClass[cid] = until;
        if (Date.now() >= until) { S.readOnlyByClass[cid] = true; S.lockReasonByClass[cid] = 'The edit window closed at ' + TA.fmtUntil(until) + '. Ask your HoD to reopen it.'; return; }
      }
      if (s.kind === 'lk' && hasSaved) { S.readOnlyByClass[cid] = true; S.lockReasonByClass[cid] = 'This attendance is locked. Ask your HoD to reopen it.'; }
    });
    syncActiveLock();
  }
  function syncActiveLock() {
    var classes = TA.classesOf(TA.sel);
    if (S.classTab !== 'all') {
      S.readOnly = !!S.readOnlyByClass[S.classTab];
      S.lockReason = S.lockReasonByClass[S.classTab] || '';
      S.editUntil = S.editUntilByClass[S.classTab] || null;
    } else {
      S.readOnly = classes.length > 0 && classes.every(function (c) { return !!S.readOnlyByClass[c.classId]; });
      S.lockReason = S.readOnly ? (S.lockReasonByClass[classes[0].classId] || 'This attendance is locked.') : '';
      var times = classes.map(function (c) { return S.editUntilByClass[c.classId]; }).filter(Boolean);
      S.editUntil = times.length ? Math.min.apply(null, times) : null;
    }
  }
  function visibleRows() {
    if (S.classTab === 'all') return S.rows;
    return S.rows.filter(function (r) { return String(r.classId) === String(S.classTab); });
  }
  function classTabMeta() {
    var meta = {}, byClass = L.splitRowsByClass(S.rows);
    TA.classesOf(TA.sel).forEach(function (c) {
      meta[c.classId] = {
        count: (byClass[c.classId] || []).length,
        saved: !!S.savedByClass[c.classId],
        suffix: S.readOnlyByClass[c.classId] ? 'Locked' : (S.savedByClass[c.classId] ? 'Saved' : (S.queuedByClass[c.classId] ? 'Queued' : ''))
      };
    });
    return meta;
  }
  function isRowLocked(r) { return Boolean(r.locked || S.readOnly || S.readOnlyByClass[r.classId]); }

  // ── rendering ──
  function shell() {
    if (!root) return;
    var s = TA.sel;
    if (S.loading) { root.innerHTML = TA.sessionHeader({ tag: 'rc', tagIcon: 'clipboard-check', tagText: 'Roll call' }) + TA.loading('Loading students…'); return; }
    if (S.error) { root.innerHTML = TA.sessionHeader({ tag: 'rc', tagIcon: 'clipboard-check', tagText: 'Roll call' }) + TA.errorState(S.error, 'reload'); return; }
    root.innerHTML = '<div id="rc-head"></div><div id="rc-clstabs"></div><div id="rc-ban"></div><div id="rc-msg"></div><div class="cnts" id="rc-cnt" aria-live="polite"></div>' +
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
      if (isRowLocked(r)) return;
      if (S.classTab !== 'all' && String(r.classId) !== String(S.classTab)) return;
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
      if (isRowLocked(r) || (S.classTab !== 'all' && String(r.classId) !== String(S.classTab))) return r;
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
    syncActiveLock();
    var busy = Boolean(S.saving);
    var vRows = visibleRows();
    var c = L.counts(vRows), T = c.total, pct = function (n) { return T ? Math.round(n / T * 1000) / 10 : 0; };
    var activeSaved = S.classTab === 'all' ? S.saved : !!S.savedByClass[S.classTab];
    var activeSavedAt = S.classTab === 'all' ? S.savedAt : S.savedAtByClass[S.classTab];
    var activeQueued = S.classTab === 'all' ? S.queued : !!S.queuedByClass[S.classTab];
    var chips = S.readOnly ? TA.chip('n', 'Locked', 'lock') : activeQueued ? TA.chip('a', 'Waiting for network', 'clock') : activeSaved ? TA.chip('g', 'Saved' + (activeSavedAt ? ' ' + TA.fmtTime(activeSavedAt) : ''), 'check') : TA.chip('a', 'Not saved', 'clock');
    document.getElementById('rc-head').innerHTML = TA.sessionHeader({ tag: 'rc', tagIcon: 'clipboard-check', tagText: S.method || 'Roll call', students: S.rows.length, chips: chips });
    var tabHost = document.getElementById('rc-clstabs');
    if (tabHost) tabHost.innerHTML = TA.classTabsHtml(TA.sel, S.classTab, classTabMeta(), busy);
    var backBtn = root && root.querySelector('.sh .back');
    if (backBtn) backBtn.disabled = busy;
    document.getElementById('rc-ban').innerHTML = S.readOnly ? '<div class="ban r" role="note">' + TA.icon('lock', 16) + '<span><b>This attendance is locked.</b> ' + esc(S.lockReason) + '</span></div>' : '';
    document.getElementById('rc-msg').innerHTML = TA.toastBar(S.msg);
    document.getElementById('rc-cnt').innerHTML =
      '<div class="cn g"><b>' + c.present + '</b><span>Present</span></div><div class="cn r"><b>' + c.a + '</b><span>Absent</span></div><div class="cn u"><b>' + c.u + '</b><span>Unmarked</span></div>' +
      '<div class="cn"><b>' + T + '</b><span>' + (S.classTab === 'all' ? 'Students' : 'In this class') + '</span><div class="pbar" aria-hidden="true"><i class="g" style="width:' + pct(c.p) + '%"></i><i class="o" style="width:' + pct(c.o) + '%"></i><i class="r" style="width:' + pct(c.a) + '%"></i></div></div>';
    var flagged = vRows.filter(function (r) { return r.flagged; }).length;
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
    var showClsTag = TA.isCombined(TA.sel) && S.classTab === 'all';
    var rows = L.filterRows(S.rows, S.q, S.f, S.classTab), ro = Boolean(S.saving);
    if (!rows.length) { host.innerHTML = '<p style="padding:28px;text-align:center;color:var(--tmu);font-size:13px">' + (S.q ? 'No students match “' + esc(S.q) + '”.' : 'No students in this filter.') + '</p>'; return; }
    if (S.view === 'grid') {
      host.innerHTML = '<div class="grid" role="list">' + rows.map(function (r) {
        var rLock = ro || isRowLocked(r);
        var word = r.mark === 'p' ? 'present' : r.mark === 'a' ? 'absent' : r.mark === 'o' ? 'on-duty, locked present' : 'not marked';
        return '<button class="st ' + r.mark + '" type="button" role="listitem" aria-label="' + esc(r.name + (showClsTag ? ', ' + r.className : '') + ', ' + r.reg + ', ' + word + (r.tag ? ', ' + r.tag : '')) + '"' + (rLock ? ' disabled' : '') + ' data-ta="toggle" data-i="' + r.i + '"><span class="no">' + esc(r.no) + '</span><span class="nm">' + esc(r.name) + '</span>' +
          (showClsTag ? TA.classTag(r.className) : '') +
          (r.tag ? '<span class="tg ' + r.tagCls + '">' + esc(r.tag) + '</span>' : '') + '<span class="mk">' + (r.mark === 'p' || r.mark === 'o' ? TA.icon('check', 14) : (r.mark === 'a' ? TA.icon('x', 14) : '')) + '</span></button>';
      }).join('') + '</div>'; return;
    }
    host.innerHTML = '<div class="lt" role="table" aria-label="Students in ' + esc(TA.sel.className) + '"><div class="lh" role="row"><span role="columnheader">S.No</span><span role="columnheader">Reg No</span><span role="columnheader">Student name</span><span role="columnheader" style="text-align:center">Present / Absent</span></div>' +
      rows.map(function (r) {
        var rLock = ro || isRowLocked(r);
        var clk = rLock ? '' : 'clk';
        return '<div class="lr ' + r.mark + ' ' + clk + '" role="row" title="' + esc(ro ? '' : rLock ? 'Locked' : 'Click to switch present / absent') + '"' + (clk ? ' data-ta="toggle" data-i="' + r.i + '"' : '') + '>' +
          '<span class="sn" role="cell">' + (r.i + 1) + '</span><span class="rg" role="cell">' + esc(r.head) + '<b>' + esc(r.no) + '</b></span>' +
          '<span class="nmc" role="cell"><b>' + esc(r.name) + '</b>' + (showClsTag ? TA.classTag(r.className) : '') + (r.tag ? '<span class="tg ' + r.tagCls + '">' + esc(r.tag) + '</span>' : '') + '</span>' +
          '<span class="pac" role="cell"><span class="pa" role="group" aria-label="Mark ' + esc(r.name) + '"><button class="p" type="button" aria-pressed="' + (r.mark === 'p' || r.mark === 'o') + '"' + (rLock ? ' disabled' : '') + ' data-ta="setp" data-i="' + r.i + '">P</button>' +
          '<button class="a" type="button" aria-pressed="' + (r.mark === 'a') + '"' + (rLock ? ' disabled' : '') + ' data-ta="seta" data-i="' + r.i + '">A</button></span></span></div>';
      }).join('') + '</div>';
  }

  function bar(c) {
    var host = document.getElementById('rc-bar'); if (!host) return;
    var isComb = TA.isCombined(TA.sel);
    var activeCls = (isComb && S.classTab !== 'all') ? TA.classesOf(TA.sel).find(function (x) { return x.classId === S.classTab; }) : null;
    var vRows = visibleRows();
    var st = L.saveState(vRows, TA.topic, { readOnly: S.readOnly, topicRequired: !!(TA.policy && TA.policy.remarkRequired) });
    var activeSaved = S.classTab === 'all' ? S.saved : !!S.savedByClass[S.classTab];
    var activeQueued = S.classTab === 'all' ? S.queued : !!S.queuedByClass[S.classTab];
    var title, sub, dot = '';
    if (S.saving) {
      title = 'Saving attendance · ' + c.total + ' student' + (c.total === 1 ? '' : 's');
      sub = S.saveStage || 'Sending attendance sheet to server…';
    } else if (S.readOnly) { dot = 'lk'; title = 'Locked · ' + c.present + ' of ' + c.total + ' present'; sub = 'Read-only. ' + S.lockReason; }
    else if (activeQueued) { title = 'Kept on this device · ' + c.present + ' present, ' + c.a + ' absent'; sub = 'No network. It is sent by itself when the network is back. Keep Muster open or open it again later today.'; }
    else if (activeSaved) { dot = 'ok'; title = 'Saved · ' + c.present + ' present, ' + c.a + ' absent'; sub = 'Students and their advisor can see it now.' + (S.editUntil ? ' You can edit until ' + TA.fmtUntil(S.editUntil) + '.' : ''); }
    else { title = c.u ? c.u + ' student' + (c.u === 1 ? '' : 's') + ' still unmarked' : 'Ready to save · ' + c.present + ' present, ' + c.a + ' absent'; sub = st.canSave ? (isComb && !activeCls ? 'Saves each class normally (' + TA.classesOf(TA.sel).map(function (x) { return x.className; }).join(', ') + ').' : 'Nothing is recorded until you save.') : st.reason; }
    var pct = Math.max(0, Math.min(100, Math.round(S.savePct || 0)));
    var saveLbl = 'Hold ' + HOLD_MS / 1000 + ' s to save' + (activeSaved ? ' changes' : (activeCls ? ' ' + esc(activeCls.className) : ''));
    var mode = S.saving ? 'saving' : (S.saveJustSaved ? 'saved' : (S.holdPhase === 'holding' ? 'holding' : 'idle'));
    var existingBtn = document.getElementById('rc-save-btn');
    var canKeepBtn = !S.readOnly && existingBtn && existingBtn.isConnected;

    if (canKeepBtn) {
      var barEl = host.querySelector('.sbar');
      if (barEl) barEl.classList.toggle('is-saving', Boolean(S.saving));
      var dotEl = host.querySelector('.sbar .dot');
      if (dotEl) dotEl.className = 'dot ' + dot;
      var titleEl = host.querySelector('.sbar b');
      if (titleEl) titleEl.textContent = title;
      var subEl = document.getElementById('rc-save-sub');
      if (subEl && S.holdPhase !== 'holding' && !S.holdCancelTimer) subEl.textContent = S.saveErr || sub;
      var doneWrap = document.getElementById('rc-done-slot');
      if (doneWrap) {
        doneWrap.innerHTML = (!S.saving && (activeSaved || activeQueued || S.readOnly)) ? '<button class="bt" type="button" data-ta="done">Done</button>' : '';
      }
      var idleTxt = document.getElementById('rc-save-idle-lbl');
      if (idleTxt) idleTxt.innerHTML = saveLbl;
      existingBtn.disabled = (!st.canSave || S.saving);
      if (S.saving) existingBtn.setAttribute('aria-busy', 'true');
      else existingBtn.removeAttribute('aria-busy');
      setSaveBtnMode(mode);
      updateSaveProgressText();
      return;
    }

    var saveBtnHtml = S.readOnly ? '' :
      '<div class="ta-save-shell' + (mode === 'holding' ? ' is-holding' : '') + '" id="rc-save-shell">' +
        '<div class="ta-save-halo" aria-hidden="true"></div>' +
        '<div class="ta-save-ripple" id="rc-save-ripple" aria-hidden="true"></div>' +
        '<svg class="ta-save-trace" id="rc-save-trace" aria-hidden="true">' +
          '<defs><linearGradient id="taSaveTraceGrad" x1="0%" y1="0%" x2="100%" y2="0%">' +
            '<stop offset="0%" stop-color="#1b5e20"/>' +
            '<stop offset="55%" stop-color="#4caf50"/>' +
            '<stop offset="100%" stop-color="#a5d6a7"/>' +
          '</linearGradient></defs>' +
          '<rect class="ta-save-trace-track" id="rc-trace-track" x="2" y="2" rx="28" ry="28"></rect>' +
          '<rect class="ta-save-trace-prog" id="rc-trace-prog" x="2" y="2" rx="28" ry="28" stroke="url(#taSaveTraceGrad)"></rect>' +
        '</svg>' +
        '<button type="button" id="rc-save-btn" class="ta-save-btn state-' + mode + '" aria-live="polite" aria-label="Hold for 3 seconds to save attendance"' + (!st.canSave || S.saving ? ' disabled' : '') + (S.saving ? ' aria-busy="true"' : '') + '>' +
          '<span class="ta-save-aurora" aria-hidden="true"></span>' +
          '<span class="ta-save-edge-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '" id="rc-save-edge-track">' +
            '<span class="ta-save-edge-fill" id="rc-save-edge-fill" style="width:' + pct + '%;"></span>' +
          '</span>' +
          '<span class="ta-save-sheen" aria-hidden="true"></span>' +
          '<span class="ta-save-layer ta-layer-idle">' + TA.icon('save', 15) + ' <span id="rc-save-idle-lbl">' + saveLbl + '</span></span>' +
          '<span class="ta-save-layer ta-layer-hold">' +
            '<span class="ta-hold-dots" aria-hidden="true">' +
              '<span class="ta-h-dot" id="rc-hdot-1"></span>' +
              '<span class="ta-h-dot" id="rc-hdot-2"></span>' +
              '<span class="ta-h-dot" id="rc-hdot-3"></span>' +
            '</span>' +
            '<span class="ta-hold-phrase"><span>Hold for</span><span class="ta-sec-window"><span class="ta-sec-num" id="rc-sec-num">3</span></span><span>s</span></span>' +
          '</span>' +
          '<span class="ta-save-layer ta-layer-save">' +
            '<span class="ta-wave-dots" aria-hidden="true"><span class="ta-orb-dot"></span><span class="ta-orb-dot"></span><span class="ta-orb-dot"></span></span>' +
            '<span class="ta-save-pct" id="rc-save-lbl">Saving… ' + pct + '%</span>' +
          '</span>' +
          '<span class="ta-save-layer ta-layer-saved">' +
            '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline class="ta-save-check-stroke" id="rc-check-stroke" points="20 6 9 17 4 12"/></svg>' +
            '<span>Saved</span>' +
          '</span>' +
        '</button>' +
      '</div>';

    host.innerHTML = '<div class="sbar' + (S.saving ? ' is-saving' : '') + '"><span class="dot ' + dot + '" aria-hidden="true"></span><div><b>' + esc(title) + '</b><small id="rc-save-sub" role="status">' + esc(S.saveErr || sub) + '</small></div><span class="sp">' +
      '<span id="rc-done-slot">' + (!S.saving && (activeSaved || activeQueued || S.readOnly) ? '<button class="bt" type="button" data-ta="done">Done</button>' : '') + '</span>' +
      saveBtnHtml + '</span></div>';

    if (!S.readOnly) bindSaveHoldBtn();
  }

  var HOLD_MS = 3000;
  var HOLD_HINT = 'Not saved yet. Keep the button pressed for ' + HOLD_MS / 1000 + ' seconds.';

  function setSaveBtnMode(mode) {
    var btn = document.getElementById('rc-save-btn');
    var shellEl = document.getElementById('rc-save-shell');
    if (btn) {
      btn.classList.remove('state-idle', 'state-holding', 'state-saving', 'state-saved');
      btn.classList.add('state-' + mode);
    }
    if (shellEl) shellEl.classList.toggle('is-holding', mode === 'holding');
  }

  function pingSaveRipple() {
    var r = document.getElementById('rc-save-ripple');
    if (!r) return;
    r.classList.remove('is-ping');
    void r.offsetWidth;
    r.classList.add('is-ping');
  }

  function triggerSaveSheen() {
    var btn = document.getElementById('rc-save-btn');
    if (!btn) return;
    btn.classList.remove('is-sheen');
    void btn.offsetWidth;
    btn.classList.add('is-sheen');
  }

  function syncTraceGeometry() {
    var shellEl = document.getElementById('rc-save-shell');
    var track = document.getElementById('rc-trace-track');
    var prog = document.getElementById('rc-trace-prog');
    if (!shellEl || !track || !prog) return false;
    var sw = shellEl.clientWidth || 232;
    var sh = shellEl.clientHeight || 58;
    var rw = Math.max(20, sw - 4);
    var rh = Math.max(20, sh - 4);
    var rx = Math.round(rh / 2);
    track.setAttribute('width', String(rw));
    track.setAttribute('height', String(rh));
    track.setAttribute('rx', String(rx));
    track.setAttribute('ry', String(rx));
    prog.setAttribute('width', String(rw));
    prog.setAttribute('height', String(rh));
    prog.setAttribute('rx', String(rx));
    prog.setAttribute('ry', String(rx));
    S.tracePerim = 2 * (rw - rh) + Math.PI * rh;
    prog.style.strokeDasharray = String(S.tracePerim.toFixed(1));
    return true;
  }

  function ensureTraceLoop() {
    if (!S || S.traceRaf || typeof requestAnimationFrame !== 'function') return;
    S.traceLastTs = performance.now();
    var step = function (now) {
      if (!S) return;
      S.traceRaf = 0;
      var dt = Math.min(0.04, Math.max(0.001, (now - S.traceLastTs) / 1000));
      S.traceLastTs = now;
      var shellEl = document.getElementById('rc-save-shell');
      var prog = document.getElementById('rc-trace-prog');
      if (!shellEl || !prog) return;

      if (S.holdPhase === 'holding') {
        var elapsed = now - S.holdStart;
        var frac = Math.min(1, elapsed / HOLD_MS);
        S.traceTarget = frac;
        var remSec = Math.max(1, Math.ceil((HOLD_MS - elapsed) / 1000));
        if (remSec !== S.holdLastSec) {
          S.holdLastSec = remSec;
          var secEl = document.getElementById('rc-sec-num');
          if (secEl) {
            secEl.textContent = String(remSec);
            secEl.classList.remove('is-roll');
            void secEl.offsetWidth;
            secEl.classList.add('is-roll');
          }
          var litCount = 4 - remSec;
          [1, 2, 3].forEach(function (n, idx) {
            var d = document.getElementById('rc-hdot-' + n);
            if (d) d.classList.toggle('lit', idx < litCount);
          });
          pingSaveRipple();
        }
        if (frac >= 1) {
          S.holdPhase = 'idle';
          S.holdLastSec = 0;
          S.traceTarget = 0;
          S.traceLevel = 0;
          S.traceVel = 0;
          shellEl.classList.remove('is-holding', 'is-unwinding');
          pingSaveRipple();
          triggerSaveSheen();
          handlers.save();
          return;
        }
      }

      var stiff = S.holdPhase === 'holding' ? 180 : 110;
      var damp = S.holdPhase === 'holding' ? 20 : 15;
      var force = (S.traceTarget - S.traceLevel) * stiff;
      S.traceVel = (S.traceVel + force * dt) * Math.exp(-damp * dt);
      S.traceLevel = Math.max(0, Math.min(1, S.traceLevel + S.traceVel * dt));

      syncTraceGeometry();
      prog.style.strokeDashoffset = String((S.tracePerim * (1 - S.traceLevel)).toFixed(1));

      if (S.holdPhase === 'holding' || S.traceLevel > 0.004 || Math.abs(S.traceVel) > 0.004) {
        S.traceRaf = requestAnimationFrame(step);
      } else {
        S.traceLevel = 0;
        S.traceVel = 0;
        shellEl.classList.remove('is-unwinding');
      }
    };
    S.traceRaf = requestAnimationFrame(step);
  }

  function startHoldSave(e) {
    if (!S || S.saving || S.saveJustSaved || S.readOnly) return;
    if (e && e.type === 'pointerdown' && e.button !== 0) return;
    var btn = document.getElementById('rc-save-btn');
    if (!btn || btn.disabled) return;
    var vRows = visibleRows();
    var st = L.saveState(vRows, TA.topic, { readOnly: S.readOnly, topicRequired: !!(TA.policy && TA.policy.remarkRequired) });
    if (!st.canSave) return;

    if (S.holdCancelTimer) { clearTimeout(S.holdCancelTimer); S.holdCancelTimer = null; }
    S.holdPhase = 'holding';
    S.holdStart = performance.now();
    S.holdLastSec = 0;
    btn.classList.remove('is-recoil');
    var shellEl = document.getElementById('rc-save-shell');
    if (shellEl) shellEl.classList.remove('is-unwinding');
    setSaveBtnMode('holding');
    var sub = document.getElementById('rc-save-sub');
    if (sub) sub.textContent = 'Nothing is recorded until you save.';
    ensureTraceLoop();
  }

  function cancelHoldSave() {
    if (!S || S.holdPhase !== 'holding') return;
    S.holdPhase = 'idle';
    S.holdLastSec = 0;
    S.traceTarget = 0;
    var btn = document.getElementById('rc-save-btn');
    var shellEl = document.getElementById('rc-save-shell');
    if (shellEl) shellEl.classList.add('is-unwinding');
    setSaveBtnMode('idle');
    if (btn) btn.classList.add('is-recoil');
    [1, 2, 3].forEach(function (n) {
      var d = document.getElementById('rc-hdot-' + n);
      if (d) d.classList.remove('lit');
    });
    var sub = document.getElementById('rc-save-sub');
    if (sub) sub.textContent = HOLD_HINT;
    if (S.holdCancelTimer) clearTimeout(S.holdCancelTimer);
    S.holdCancelTimer = setTimeout(function () {
      if (S) S.holdCancelTimer = null;
      var b2 = document.getElementById('rc-save-btn');
      if (b2) b2.classList.remove('is-recoil');
      if (S && !S.saving && !S.saveJustSaved && S.holdPhase === 'idle' && S.built) {
        bar(L.counts(visibleRows()));
      }
    }, 3500);
    ensureTraceLoop();
  }

  function bindSaveHoldBtn() {
    var btn = document.getElementById('rc-save-btn');
    if (!btn || btn.dataset.holdBound === '1') return;
    btn.dataset.holdBound = '1';
    btn.addEventListener('pointerdown', function (e) {
      if (btn.setPointerCapture && e.pointerId !== undefined) {
        try { btn.setPointerCapture(e.pointerId); } catch (_) {}
      }
      startHoldSave(e);
    });
    btn.addEventListener('pointerup', cancelHoldSave);
    btn.addEventListener('pointercancel', cancelHoldSave);
    btn.addEventListener('lostpointercapture', cancelHoldSave);
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    btn.addEventListener('keydown', function (e) {
      if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
        e.preventDefault();
        startHoldSave(e);
      }
    });
    btn.addEventListener('keyup', function (e) {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      e.preventDefault(); // or the browser adds a click, which would save at once
      cancelHoldSave();
    });
    // A screen reader or a switch presses the button without a pointer or a key, and cannot hold it: it saves at once
    btn.addEventListener('click', function (e) {
      if (e.detail === 0 && S && S.holdPhase === 'idle' && !btn.disabled) handlers.save();
    });
  }

  function updateSaveProgressText() {
    var pct = Math.max(0, Math.min(100, Math.round(S.savePct || 0)));
    var lbl = document.getElementById('rc-save-lbl');
    if (lbl && S.saving) lbl.textContent = 'Saving… ' + pct + '%';
    var edgeFill = document.getElementById('rc-save-edge-fill');
    if (edgeFill) edgeFill.style.width = pct + '%';
    var edgeTrack = document.getElementById('rc-save-edge-track');
    if (edgeTrack) edgeTrack.setAttribute('aria-valuenow', String(pct));
    var sub = document.getElementById('rc-save-sub');
    if (sub && S.saving && S.saveStage) sub.textContent = S.saveStage;
  }

  // ── actions ──
  function apply(res, msg) {
    if (!res.changed) { if (res.msg) { S.msg = res.msg; paint(); } return; }
    S.undo.push(S.rows); if (S.undo.length > 50) S.undo.shift();
    S.rows = res.rows;
    if (S.classTab === 'all') {
      TA.classesOf(TA.sel).forEach(function (c) { if (!S.readOnlyByClass[c.classId]) { S.savedByClass[c.classId] = false; S.queuedByClass[c.classId] = false; } });
    } else {
      S.savedByClass[S.classTab] = false; S.queuedByClass[S.classTab] = false;
    }
    S.saved = false; S.queued = null; S.saveErr = ''; S.msg = res.msg || msg || ''; keepTicks(); paint();
  }
  function markVisible(to, msg) {
    if (S.saving || S.readOnly) return;
    var changed = false;
    var next = S.rows.map(function (r) {
      if (isRowLocked(r) || (S.classTab !== 'all' && String(r.classId) !== String(S.classTab))) return r;
      if (r.mark !== to) changed = true;
      return Object.assign({}, r, { mark: to });
    });
    if (changed) apply({ rows: next, changed: true, msg: msg });
  }
  var handlers = {
    reload: function () { if (S.saving) return; load(); },
    back: function () { if (S.saving) return; TA.back(); },
    done: function () { if (S.saving) return; TA.back(); },
    clstab: function (el) { if (S.saving) return; S.classTab = el.getAttribute('data-cid') || 'all'; syncActiveLock(); paint(); },
    q: function (el) { if (S.saving) return; S.q = el.value; list(); },
    topic: function (el) { if (S.saving) return; TA.topic = el.value; S.saved = false; var c = L.counts(visibleRows()); bar(c); },
    notes: function (el) { if (S.saving) return; TA.notes = el.value; S.saved = false; bar(L.counts(visibleRows())); },
    filter: function (el) { if (S.saving) return; S.f = el.getAttribute('data-f'); paint(); },
    view: function (el) { if (S.saving) return; S.view = el.getAttribute('data-v'); paint(); },
    toggle: function (el) { if (S.saving) return; var idx = +el.getAttribute('data-i'), row = S.rows[idx]; if (!row || isRowLocked(row)) return; apply(L.toggleRow(S.rows, idx, null, false)); },
    setp: function (el) { if (S.saving) return; var idx = +el.getAttribute('data-i'), row = S.rows[idx]; if (!row || isRowLocked(row)) return; apply(L.toggleRow(S.rows, idx, 'p', false)); },
    seta: function (el) { if (S.saving) return; var idx = +el.getAttribute('data-i'), row = S.rows[idx]; if (!row || isRowLocked(row)) return; apply(L.toggleRow(S.rows, idx, 'a', false)); },
    allp: function () {
      var anyFlag = visibleRows().some(function (x) { return x.flagged && !isRowLocked(x); });
      markVisible('p', anyFlag ? 'Everyone shown marked present. Students with leave or self-absent are now present too, so check them.' : '');
    },
    alla: function () { markVisible('a', 'Everyone shown marked absent except on-duty students.'); },
    rand: function () { if (S.saving || S.readOnly || !isDevEnv()) return; apply(markRandomAbsent(S.rows)); },
    undo: function () { if (S.saving || S.readOnly || !S.undo.length) return; S.rows = S.undo.pop(); S.saved = false; S.queued = null; S.msg = 'Undid the last change.'; keepTicks(); paint(); },
    save: function () {
      var vRows = visibleRows();
      var st = L.saveState(vRows, TA.topic, { readOnly: S.readOnly, topicRequired: !!(TA.policy && TA.policy.remarkRequired) });
      if (!st.canSave || S.saving) return;
      stopSaveTimers();
      var total = vRows.length || 1;
      var onlyClassId = S.classTab === 'all' ? null : S.classTab;
      var skipMap = onlyClassId ? null : S.readOnlyByClass;
      var classCount = TA.isCombined(TA.sel)
        ? Math.max(1, TA.classesOf(TA.sel).filter(function (c) {
            if (onlyClassId && onlyClassId !== 'all' && c.classId !== String(onlyClassId)) return false;
            if (skipMap && skipMap[c.classId]) return false;
            return true;
          }).length)
        : 1;
      var startedAt = Date.now();
      var estMs = Math.max(2500, total * 45) * classCount;
      S.saving = true;
      S.saveJustSaved = false;
      S.saveErr = '';
      S.savePct = 10;
      S.saveStage = 'Preparing ' + total + ' student record' + (total === 1 ? '' : 's') + '…';
      paint();
      S.saveTimer = setInterval(function () {
        if (!S.saving) { stopSaveTimers(); return; }
        var elapsed = Date.now() - startedAt;
        // Ease smoothly up to 90% while waiting on the server so it never sits stuck at 98–99%
        var frac = 1 - Math.exp(-elapsed / estMs);
        var nextPct = Math.min(90, Math.max(S.savePct, Math.round(10 + frac * 80)));
        if (nextPct !== S.savePct) S.savePct = nextPct;
        if (S.savePct < 26) {
          S.saveStage = 'Preparing ' + total + ' student record' + (total === 1 ? '' : 's') + '…';
        } else if (S.savePct < 55) {
          S.saveStage = classCount > 1 ? 'Saving ' + classCount + ' attendance sheets…' : 'Saving attendance sheet…';
        } else if (elapsed > 8000) {
          S.saveStage = 'Still waiting for server — almost done…';
        } else if (S.savePct < 88) {
          S.saveStage = 'Updating student counts…';
        } else {
          S.saveStage = 'Finalizing save…';
        }
        // Update text nodes in-place so the CSS spinner element is never recreated or frozen
        updateSaveProgressText();
      }, 140);

      var savePromise = TA.isCombined(TA.sel)
        ? TA.saveAttendanceCombined(S.rows, S.extra, onlyClassId, skipMap)
        : TA.saveAttendance(S.rows, S.extra).then(function (d) {
            var c0 = TA.classesOf(TA.sel)[0];
            return { saved: [{ classId: c0.classId, className: c0.className, queued: !!(d && d.queued) }], queued: d && d.queued ? [c0.classId] : [], failed: [], queuedAt: d && d.at };
          });

      savePromise.then(function (res) {
        stopSaveTimers();
        S.savePct = 0; S.saveStage = '';
        var p = TA.policy;
        var nowIso = new Date().toISOString();
        var editUntil = Number(p.lockHours) > 0 ? Date.now() + Number(p.lockHours) * 3600000 : null;
        (res.saved || []).forEach(function (item) {
          if (item.queued) {
            S.queuedByClass[item.classId] = true;
          } else {
            S.savedByClass[item.classId] = true;
            S.savedAtByClass[item.classId] = nowIso;
            S.queuedByClass[item.classId] = false;
            if (editUntil) S.editUntilByClass[item.classId] = editUntil;
          }
        });
        var classes = TA.classesOf(TA.sel);
        var allSaved = classes.every(function (c) { return !!S.savedByClass[c.classId]; });
        var allQueued = classes.length > 0 && classes.every(function (c) { return !!S.queuedByClass[c.classId]; });
        if (allSaved) {
          dropTicks();
          S.saved = true; S.queued = null; S.savedAt = nowIso; S.undo = [];
        } else if (allQueued) {
          dropTicks();
          S.queued = res.queuedAt || Date.now(); S.undo = [];
        }
        if (res.failed && res.failed.length) {
          S.saveErr = res.failed.map(function (f) { return f.className + ': ' + f.error; }).join(' | ');
          TA.toast(S.saveErr, 'error');
        } else {
          S.saveErr = '';
          S.msg = onlyClassId
            ? (res.saved.length ? res.saved[0].className + ' saved.' : '')
            : (TA.isCombined(TA.sel) ? 'Saved ' + res.saved.map(function (x) { return x.className; }).join(', ') + '.' : '');
          S.saveJustSaved = true;
          S.savePct = 100;
          pingSaveRipple();
          triggerSaveSheen();
          var chkEl = document.getElementById('rc-check-stroke');
          if (chkEl) {
            chkEl.style.animation = 'none';
            void chkEl.getBoundingClientRect();
            chkEl.style.animation = '';
          }
          S.saveDoneTimer = setTimeout(function () {
            S.saveJustSaved = false;
            S.savePct = 0;
            if (S.built) bar(L.counts(visibleRows()));
          }, 2200);
        }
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

  // The waiting sheet was sent while this screen is open
  document.addEventListener('muster:sent', function (e) {
    if (!S || !S.queued || TA.current !== 'roll' || !TA.sel || e.detail.key !== TA.sheetKey(TA.sel)) return;
    S.queued = null; S.saved = true; S.savedAt = new Date().toISOString(); paint();
  });

  TA.rollcall = { open: open };
})();
