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
    return { rows: [], q: '', f: 'all', view: 'list', undo: [], loading: true, error: '', msg: '', saving: false, saveErr: '',
      saved: false, savedAt: null, readOnly: false, lockReason: '', editUntil: null, extra: (opts && opts.extra) || {}, method: (opts && opts.method) || '', preset: (opts && opts.preset) || null, built: false };
  }

  function open(opts) {
    root = TA.root('roll');
    TA.delegate(root, handlers);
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

  function paint() {
    if (!S.built || !document.getElementById('rc-head')) return;
    var c = L.counts(S.rows), T = c.total, pct = function (n) { return T ? Math.round(n / T * 1000) / 10 : 0; };
    var chips = S.readOnly ? TA.chip('n', 'Locked', 'lock') : S.saved ? TA.chip('g', 'Saved' + (S.savedAt ? ' ' + TA.fmtTime(S.savedAt) : ''), 'check') : TA.chip('a', 'Not saved', 'clock');
    document.getElementById('rc-head').innerHTML = TA.sessionHeader({ tag: 'rc', tagIcon: 'clipboard-check', tagText: S.method || 'Roll call', students: T, chips: chips });
    document.getElementById('rc-ban').innerHTML = S.readOnly ? '<div class="ban r" role="note">' + TA.icon('lock', 16) + '<span><b>This attendance is locked.</b> ' + esc(S.lockReason) + '</span></div>' : '';
    document.getElementById('rc-msg').innerHTML = TA.toastBar(S.msg);
    document.getElementById('rc-cnt').innerHTML =
      '<div class="cn g"><b>' + c.present + '</b><span>Present</span></div><div class="cn r"><b>' + c.a + '</b><span>Absent</span></div><div class="cn u"><b>' + c.u + '</b><span>Unmarked</span></div>' +
      '<div class="cn"><b>' + T + '</b><span>Students</span><div class="pbar" aria-hidden="true"><i class="g" style="width:' + pct(c.p) + '%"></i><i class="o" style="width:' + pct(c.o) + '%"></i><i class="r" style="width:' + pct(c.a) + '%"></i></div></div>';
    var flagged = S.rows.filter(function (r) { return r.flagged; }).length;
    var FL = [['all', 'All ' + T], ['absent', 'Absent ' + c.a], ['flag', 'Leave / OD / self-absent' + (flagged ? ' ' + flagged : '')], ['unmarked', 'Unmarked ' + c.u]];
    document.getElementById('rc-filters').innerHTML = FL.map(function (f) { return '<button type="button" aria-pressed="' + (S.f === f[0]) + '" data-ta="filter" data-f="' + f[0] + '">' + esc(f[1]) + '</button>'; }).join('');
    document.getElementById('rc-view').innerHTML = '<button type="button" aria-pressed="' + (S.view === 'list') + '" data-ta="view" data-v="list">' + TA.icon('list', 14) + ' List</button><button type="button" aria-pressed="' + (S.view === 'grid') + '" data-ta="view" data-v="grid">' + TA.icon('layout-grid', 14) + ' Grid</button>';
    var ro = S.readOnly;
    document.getElementById('rc-bulk').innerHTML = '<button class="bt sm" type="button" data-ta="allp"' + (ro ? ' disabled' : '') + '>' + TA.icon('check-circle', 15) + ' All present</button><button class="bt sm" type="button" data-ta="alla"' + (ro ? ' disabled' : '') + '>' + TA.icon('x-circle', 15) + ' All absent</button><button class="bt sm" type="button" data-ta="undo"' + (ro || !S.undo.length ? ' disabled' : '') + '>' + TA.icon('rotate-ccw', 15) + ' Undo</button>';
    document.getElementById('rc-hint').textContent = S.view === 'list' ? 'Click anywhere on a row to switch P ↔ A, or use the P / A buttons. On-duty students are locked as present.' : 'Tap a card to switch present ↔ absent. On-duty students are locked as present.';
    list();
    bar(c);
  }

  function list() {
    var host = document.getElementById('rc-list'); if (!host) return;
    var rows = L.filterRows(S.rows, S.q, S.f), ro = S.readOnly;
    if (!rows.length) { host.innerHTML = '<p style="padding:28px;text-align:center;color:var(--tmu);font-size:13px">' + (S.q ? 'No students match “' + esc(S.q) + '”.' : 'No students in this filter.') + '</p>'; return; }
    if (S.view === 'grid') {
      host.innerHTML = '<div class="grid" role="list">' + rows.map(function (r) {
        var word = r.mark === 'p' ? 'present' : r.mark === 'a' ? 'absent' : r.mark === 'o' ? 'on-duty, locked present' : 'not marked';
        return '<button class="st ' + r.mark + '" type="button" role="listitem" aria-label="' + esc(r.name + ', ' + r.reg + ', ' + word + (r.tag ? ', ' + r.tag : '')) + '"' + (ro ? ' disabled' : '') + ' data-ta="toggle" data-i="' + r.i + '"><span class="no">' + esc(r.no) + '</span><span class="nm">' + esc(r.name) + '</span>' +
          (r.tag ? '<span class="tg ' + r.tagCls + '">' + esc(r.tag) + '</span>' : '') + '<span class="mk">' + (r.mark === 'p' || r.mark === 'o' ? TA.icon('check', 14) : '') + '</span></button>';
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
    if (S.readOnly) { dot = 'lk'; title = 'Locked · ' + c.present + ' of ' + c.total + ' present'; sub = 'Read-only. ' + S.lockReason; }
    else if (S.saved) { dot = 'ok'; title = 'Saved · ' + c.present + ' present, ' + c.a + ' absent'; sub = 'Students and their advisor can see it now.' + (S.editUntil ? ' You can edit until ' + TA.fmtUntil(S.editUntil) + '.' : ''); }
    else { title = c.u ? c.u + ' student' + (c.u === 1 ? '' : 's') + ' still unmarked' : 'Ready to save · ' + c.present + ' present, ' + c.a + ' absent'; sub = st.canSave ? 'Nothing is recorded until you save.' : st.reason; }
    host.innerHTML = '<div class="sbar"><span class="dot ' + dot + '" aria-hidden="true"></span><div><b>' + esc(title) + '</b><small>' + esc(S.saveErr || sub) + '</small></div><span class="sp">' +
      (S.saved || S.readOnly ? '<button class="bt" type="button" data-ta="done">Done</button>' : '') +
      (S.readOnly ? '' : '<button class="bt pri" type="button" data-ta="save"' + (!st.canSave || S.saving ? ' disabled' : '') + '>' + (S.saving ? '<span class="ta-spin" aria-hidden="true"></span> Saving…' : TA.icon('save', 16) + ' ' + (S.saved ? 'Save changes' : 'Save attendance')) + '</button>') + '</span></div>';
  }

  // ── actions ──
  function apply(res, msg) {
    if (!res.changed) { if (res.msg) { S.msg = res.msg; paint(); } return; }
    S.undo.push(S.rows); if (S.undo.length > 50) S.undo.shift();
    S.rows = res.rows; S.saved = false; S.saveErr = ''; S.msg = res.msg || msg || ''; paint();
  }
  var handlers = {
    reload: function () { load(); },
    back: function () { TA.back(); },
    done: function () { TA.back(); },
    q: function (el) { S.q = el.value; list(); },
    topic: function (el) { TA.topic = el.value; S.saved = false; var c = L.counts(S.rows); bar(c); },
    notes: function (el) { TA.notes = el.value; S.saved = false; bar(L.counts(S.rows)); },
    filter: function (el) { S.f = el.getAttribute('data-f'); paint(); },
    view: function (el) { S.view = el.getAttribute('data-v'); paint(); },
    toggle: function (el) { apply(L.toggleRow(S.rows, +el.getAttribute('data-i'), null, S.readOnly)); },
    setp: function (el) { apply(L.toggleRow(S.rows, +el.getAttribute('data-i'), 'p', S.readOnly)); },
    seta: function (el) { apply(L.toggleRow(S.rows, +el.getAttribute('data-i'), 'a', S.readOnly)); },
    allp: function () { var r = L.markAll(S.rows, 'p', S.readOnly); r.msg = S.rows.some(function (x) { return x.flagged && !x.locked; }) ? 'Everyone marked present. Students with leave or self-absent are now present too, so check them.' : ''; apply(r); },
    alla: function () { var r = L.markAll(S.rows, 'a', S.readOnly); r.msg = 'Everyone marked absent except on-duty students.'; apply(r); },
    undo: function () { if (S.readOnly || !S.undo.length) return; S.rows = S.undo.pop(); S.saved = false; S.msg = 'Undid the last change.'; paint(); },
    save: function (el) {
      var st = L.saveState(S.rows, TA.topic, { readOnly: S.readOnly, topicRequired: !!(TA.policy && TA.policy.remarkRequired) });
      if (!st.canSave || S.saving) return;
      S.saving = true; S.saveErr = ''; paint();
      TA.saveAttendance(S.rows, S.extra).then(function () {
        S.saved = true; S.savedAt = new Date().toISOString(); S.undo = []; S.msg = ''; var p = TA.policy; S.editUntil = Number(p.lockHours) > 0 ? Date.now() + Number(p.lockHours) * 3600000 : null;
      }).catch(function (e) { S.saveErr = (e && e.message) || 'Could not save attendance.'; TA.toast('The attendance wasn’t saved. Check your connection and try again.', 'error'); })
        .then(function () { S.saving = false; paint(); });
    }
  };

  TA.rollcall = { open: open };
})();
