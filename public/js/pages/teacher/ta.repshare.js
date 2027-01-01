/**
 * public/js/pages/teacher/ta.repshare.js
 * Rep Share: 1 send to reps -> 2 reps marking one shared draft -> 3 review the draft (flags to resolve) -> 4 saved.
 * Endpoints: GET /api/rep-share/reps/:classId?date= | POST /request | GET /session/:id | POST /remind/:id | /cancel/:id |
 *            GET /draft/:id | POST /send-back/:id | POST /api/attendance (repShareSessionId).
 */
(function () {
  'use strict';
  var TA = window.TeacherTA, L = TA.L, esc = TA.esc;
  var root = null, S = null, poll = null;

  function fresh() {
    return { step: 1, loading: true, loadErr: '', recipients: [], unavailable: [], classReps: 0, sending: false, busy: '', err: '', msg: '', id: '', session: null, progress: null,
      draft: null, mine: {}, res: {}, facts: { entitlements: {}, leaves: {} }, saved: false, savedAt: null, saving: false };
  }

  var CS = null; // combined-class multi-session state (each class has its own RepShareSession)

  function open() {
    root = TA.root('rs'); TA.delegate(root, handlers);
    if (TA.isCombined(TA.sel)) { openCombined(); return; }
    CS = null;
    S = fresh(); TA.view('rs'); TA.onLeave('rs', stop);
    render();
    var s = TA.sel;
    TA.get('/api/rep-share/reps/' + encodeURIComponent(s.classId) + '?date=' + encodeURIComponent(s.date)).then(function (d) {
      S.recipients = d.recipients || []; S.unavailable = d.unavailable || []; S.classReps = d.classReps || 0; S.loading = false;
      if (!S.recipients.length && (d.reps || []).length && !S.classReps) S.loadErr = 'This class has no class representative set. Ask the admin office to set one.';
      // An open request for this class, subject and date (after a reload): carry on where it stopped.
      return TA.get('/api/rep-share/open?classId=' + encodeURIComponent(s.classId) + '&subjectId=' + encodeURIComponent(s.subjectId) + '&date=' + encodeURIComponent(s.date)).then(function (o) {
        if (o && o.session) { S.id = String(o.session._id); S.session = o.session; S.step = 2; S.msg = 'Picked up the request you sent at ' + TA.fmtTime(o.session.notifiedAt || o.session.createdAt) + '.'; S.progress = { marked: 0, total: 0, perRep: [] }; begin(); }
      }).catch(function () {}).then(render);
    }).catch(function (e) { S.loading = false; S.loadErr = e.message || 'Could not load the class reps.'; render(); });
  }
  function stop() { if (poll) clearInterval(poll); poll = null; }

  // ── actions ──
  function send(btn) {
    var s = TA.sel; S.err = '';
    TA.busy(btn, function () {
      S.sending = true; render();
      return TA.post('/api/rep-share/request', { classId: s.classId, subjectId: s.subjectId, date: s.date, periodNumber: s.periodNumbers[0], periodNumbers: s.periodNumbers, topic: TA.topic || '' }).then(function (d) {
        S.id = String(d.session._id); S.session = d.session; S.recipients = d.recipients || S.recipients; S.step = 2;
        S.msg = names() + ' have been notified. Either can start.'; S.progress = { marked: 0, total: 0, perRep: [] };
        begin();
      });
    }, function (e) { S.err = e.message; }).then(function () { S.sending = false; render(); });
  }
  function begin() { stop(); poll = setInterval(refresh, TA.every(3000)); refresh(); }
  function refresh() {
    if (!S.id || S.step !== 2) return;
    TA.get('/api/rep-share/session/' + encodeURIComponent(S.id), { background: true }).then(function (d) {
      var prevSig = JSON.stringify([S.step, S.session && S.session.status, S.progress && S.progress.marked, S.progress && S.progress.total, S.progress && S.progress.perRep, S.msg, S.err]);
      S.session = d.session; S.progress = d.progress;
      if (d.session.status === 'rejected' || d.session.status === 'finalized') { stop(); S.step = 1; S.id = ''; S.msg = d.session.status === 'finalized' ? 'Attendance saved and request closed.' : 'Request closed.'; }
      var nextSig = JSON.stringify([S.step, S.session && S.session.status, S.progress && S.progress.marked, S.progress && S.progress.total, S.progress && S.progress.perRep, S.msg, S.err]);
      // BUG-099: Only redraw when displayed state actually changes so polling never steals focus from buttons
      if (nextSig !== prevSig) render();
    }).catch(function (e) { if (e.status === 403 || e.status === 404) { stop(); S.err = e.message; render(); } });
  }
  function remind(btn) { TA.busy(btn, function () { return TA.post('/api/rep-share/remind/' + encodeURIComponent(S.id)).then(function () { S.msg = 'Reminder sent to ' + names() + '.'; S.err = ''; render(); }); }, function (e) { S.err = e.message; render(); }); }
  function cancel(btn, then) {
    TA.busy(btn, function () { return TA.post('/api/rep-share/cancel/' + encodeURIComponent(S.id)).then(function () { stop(); var was = S.id; S.id = ''; S.step = 1; S.msg = 'Request cancelled. ' + names() + ' were told.'; if (then) then(was); }); },
      function (e) { S.err = e.message; }).then(render);
  }
  function review(btn) {
    TA.busy(btn, function () {
      return Promise.all([TA.get('/api/rep-share/draft/' + encodeURIComponent(S.id)), TA.dayFacts(TA.sel)]).then(function (r) {
        S.draft = r[0]; S.facts = r[1]; S.mine = {}; S.res = {}; S.step = 3; stop(); S.err = '';
      });
    }, function (e) { S.err = e.message; }).then(render);
  }
  function sendBack(btn) {
    TA.busy(btn, function () { return TA.post('/api/rep-share/send-back/' + encodeURIComponent(S.id)).then(function () { S.step = 2; S.msg = 'Sent back to ' + names() + ' to recheck.'; S.err = ''; begin(); }); },
      function (e) { S.err = e.message; }).then(render);
  }

  // ── draft model for step 3 ──
  function marks() {
    var m = {}; (S.draft.records && S.draft.records.length ? S.draft.records : S.draft.draft || []).forEach(function (r) { m[r.studentTrackId] = r.status === 'Present' ? 'p' : 'a'; });
    return m;
  }
  function flags() { return (S.draft.flags || []).map(function (f) { var r = S.res[f.studentTrackId]; return Object.assign({}, f, { done: f.resolved || !!r, choice: r }); }); }
  function openFlags() { return flags().filter(function (f) { return !f.done; }).length; }
  function finalMark(trackId, base) { return S.mine[trackId] || base[trackId] || 'a'; }
  function tiles() {
    var base = marks(), locks = S.facts.entitlements;
    return (S.draft.roster || []).map(function (s) {
      var e = locks[s.trackId], m = e && e.locked ? (e.countsAs === 'present' ? 'o' : 'a') : finalMark(s.trackId, base), ch = !!S.mine[s.trackId] && S.mine[s.trackId] !== base[s.trackId];
      var tag = ch ? 'Changed by you' : e && e.reason === 'od' ? 'On-duty' : e && e.locked ? 'Leave' : S.facts.leaves[s.trackId] ? (S.facts.leaves[s.trackId].self ? 'Self-absent' : 'Leave') : isSub(s.trackId) ? 'Sub rep today' : isRep(s.trackId) ? 'Class rep' : '';
      var tagCls = ch ? 'cg' : e && e.reason === 'od' ? 'od' : (e && e.locked) || (S.facts.leaves[s.trackId] && !S.facts.leaves[s.trackId].self) ? 'lv' : S.facts.leaves[s.trackId] ? 'sa' : (isSub(s.trackId) || isRep(s.trackId)) ? 'rp' : '';
      return { id: s.trackId, name: s.name, no: String(s.regNo || '').slice(-3), m: m, ch: ch, tag: tag, tagCls: tagCls, locked: !!(e && e.locked) };
    });
  }
  function isRep(t) { return (S.session && S.session.reps || []).some(function (r) { return r.trackId === t && !r.isSubstitute; }); }
  function isSub(t) { return (S.session && S.session.reps || []).some(function (r) { return r.trackId === t && r.isSubstitute; }); }
  function counts() { var c = { p: 0, a: 0 }; tiles().forEach(function (t) { if (t.m === 'a') c.a++; else c.p++; }); return c; }
  function names() { var r = (S.session && S.session.reps) || S.recipients; return r.length ? r.map(function (x) { return firstName(x.name); }).join(' and ') : 'the class reps'; }
  function firstName(n) { var p = String(n || '').trim().split(/\s+/); var f = p[0] || ''; return f.charAt(0) + f.slice(1).toLowerCase() + (p[1] ? ' ' + p[1] : ''); }

  function approve(btn) {
    if (openFlags() > 0) return;
    var base = marks(), ex = {}; (S.draft.roster || []).forEach(function (s) { ex[s.trackId] = finalMark(s.trackId, base) === 'p' ? 'present' : 'absent'; });
    var roster = (S.draft.roster || []).map(function (s) { return { _id: s._id, trackId: s.trackId, registerNo: s.regNo, fullName: s.name }; });
    var rows = L.buildRows(roster, { defaultStatus: 'absent', existing: ex, entitlements: S.facts.entitlements, leaves: {} });
    var topic = TA.topic || (S.session && S.session.topic) || ''; if (!TA.topic) TA.topic = topic;
    var st = L.saveState(rows, TA.topic, { topicRequired: !!(TA.policy && TA.policy.remarkRequired) }); if (!st.canSave) { S.err = st.reason + ' Add the topic on the start screen.'; render(); return; }
    TA.busy(btn, function () {
      S.saving = true; render();
      return TA.saveAttendance(rows, { repShareSessionId: S.id }).then(function () {
        S.step = 4; S.saved = true; S.savedAt = new Date().toISOString(); S.err = '';
      });
    }, function (e) {
      S.saving = false;
      S.err = (e && e.message) || 'Could not save attendance. Please try again.';
      render();
    }, { maxBusyMs: 25000 }).then(function () { S.saving = false; render(); });
  }

  // ── rendering ──
  function render() {
    if (!root || TA.current !== 'rs') return;
    if (CS) { renderCombined(); return; }
    var chip = S.step === 1 ? TA.chip('n', 'Not delegated') : S.step === 2 ? '<span class="chip v"><i style="width:8px;height:8px;border-radius:50%;background:#7c3aed;animation:ta-blink 1.4s infinite" aria-hidden="true"></i><span class="mt">Reps are marking</span></span>' : S.step === 3 ? TA.chip('a', 'Draft waiting for you', 'clock') : TA.chip('g', 'Saved ' + TA.fmtTime(S.savedAt), 'check');
    var LBL = ['Send to reps', 'Reps are marking', 'Review & save'];
    var steps = '<ol class="steps" aria-label="Progress">' + LBL.map(function (l, k) { var n = k + 1; return '<li class="' + (n < S.step ? 'dn' : n === S.step ? 'cur' : '') + '"' + (n === S.step ? ' aria-current="step"' : '') + '><i>' + (n < S.step ? '✓' : n) + '</i>' + esc(l) + '</li>'; }).join('') + '</ol>';
    root.innerHTML = TA.sessionHeader({ tag: 'rs', tagIcon: 'users', tagText: 'Rep Share', chips: chip }) + steps + TA.errBox(S.err || S.loadErr) + TA.toastBar(S.msg) + (S.step === 1 ? step1() : S.step === 2 ? step2() : S.step === 3 ? step3() : step4());
  }

  function step1() {
    if (S.loading) return TA.loading('Looking up the class reps…');
    var recs = S.recipients.map(function (r) {
      var ini = String(r.name).split(/\s+/).map(function (w) { return w[0] || ''; }).join('').slice(0, 2);
      return '<div class="rep ' + (r.isSubstitute ? 'sub' : '') + '"><span class="ra">' + esc(ini) + '</span><div><b>' + esc(r.name) + '</b><small>' + esc(r.regNo) + ' · ' + (r.isSubstitute ? 'Substitute class rep' : 'Class rep · in class today') + '</small>' +
        (r.isSubstitute ? '<span class="away">' + TA.icon('plane', 14) + ' ' + esc(r.substituteForName) + ' is away today · ' + esc(r.reason) + '</span><span class="subn">' + TA.icon('user-check', 14) + ' Picked by ' + esc(firstName(r.substituteForName)) + ' when applying, like a teacher substitution. Can mark attendance only on ' + esc(L.dmy(TA.sel.date)) + '.</span>' : '') + '</div>' +
        '<span class="chip ' + (r.isSubstitute ? 'v' : 'g') + '"><span class="mt">' + (r.isSubstitute ? 'Substitute · today only' : 'Will be notified') + '</span></span></div>';
    }).join('');
    var gone = S.unavailable.map(function (u) { return '<div class="rep"><span class="ra">–</span><div><b>' + esc(u.name) + '</b><small>Away today · ' + esc(u.reason) + ' · no substitute named</small></div><span class="chip a"><span class="mt">Not available</span></span></div>'; }).join('');
    var can = S.recipients.length > 0;
    return '<section aria-labelledby="s1-h"><div class="ban v">' + TA.icon('users', 16) + '<span><b>Both class reps get the request.</b> Either of them can start marking, and both can edit the same draft. Nothing counts until you approve it.</span></div>' +
      '<h3 id="s1-h" class="lb2">Who gets it today · ' + esc(TA.sel.className) + '</h3><div class="reps">' + (recs || TA.empty('No class rep available', 'Take attendance with roll call instead.')) + gone + '</div>' +
      '<div class="sendrow"><button class="bt pri" type="button" data-ta="send"' + (!can || S.sending ? ' disabled' : '') + '>' + (S.sending ? '<span class="ta-spin" aria-hidden="true"></span> Sending…' : TA.icon('send', 16) + ' Send to ' + esc(names())) + '</button>' +
      '<p>Reps going on leave or OD choose a substitute rep in their application. On those days the substitute gets access to mark attendance, and loses it afterwards.</p></div></section>';
  }

  function step2() {
    var pr = S.progress || { marked: 0, total: 0, perRep: [] }, total = pr.total || 0, done = S.session && S.session.status === 'submitted', pct = total ? Math.round(pr.marked / total * 100) : 0;
    var sentAt = S.session && S.session.notifiedAt ? TA.fmtTime(S.session.notifiedAt) : '';
    return '<section class="wait" aria-label="Rep is marking"><div class="wcard"><small>Sent to ' + esc(names()) + (sentAt ? ' · ' + esc(sentAt) : '') + '</small><div class="big" aria-live="polite">' + pr.marked + ' <span>of ' + total + ' marked</span></div><div class="bar" aria-hidden="true"><i style="width:' + pct + '%"></i></div>' +
      '<div class="who" aria-live="polite">' + pr.perRep.map(function (w) { return '<span>' + esc(firstName(w.name)) + (w.isSubstitute ? ' (substitute)' : '') + ' · ' + w.count + ' marked</span>'; }).join('') + '</div>' +
      '<p>' + (done ? 'The reps submitted the shared draft. Review it, then approve.' : 'Both are marking the same draft on their phones. You can keep teaching; this page updates by itself.') + '</p>' +
      (done ? '<button class="bt pri" type="button" style="align-self:flex-start;background:#fff;color:#2e1065;box-shadow:none" data-ta="review">Review the draft ' + TA.icon('arrow-right', 15) + '</button>' : '') +
      '<div style="display:flex;flex-wrap:wrap;gap:8px"><button class="bt" type="button" data-ta="remind"' + (done ? ' disabled' : '') + '>' + TA.icon('bell', 15) + ' Remind</button><button class="bt" type="button" data-ta="takeover">' + TA.icon('list', 15) + ' Take over with roll call</button><button class="bt" type="button" data-ta="cancel">' + TA.icon('x', 15) + ' Cancel request</button></div></div>' +
      '<div class="card"><div class="ch"><span class="ti2" style="background:#efe9ff;color:#5b21b6">' + TA.icon('list', 20) + '</span><div><h3>What happens next</h3></div></div><ul class="tl2"><li class="dn"><i></i><span><b>Sent to both</b><small>' + esc(sentAt) + (TA.topic ? ' · with the topic “' + esc(TA.topic) + '”' : '') + '</small></span></li>' +
      '<li class="' + (done ? 'dn' : 'cur') + '"><i></i><span><b>They mark one shared draft</b><small>Either can mark or fix any student. On-duty students are filled in and locked.</small></span></li>' +
      '<li class="' + (done ? 'cur' : '') + '"><i></i><span><b>One of them submits it to you</b><small>Anything that clashes with leave or self-absent is flagged</small></span></li><li><i></i><span><b>You approve and save</b><small>Only then does it count</small></span></li></ul></div></section>';
  }

  function jumpToOpenFlag() {
    var root = document.getElementById('pg-att');
    if (!root) return;
    var target = root.querySelector('.flg.is-open') || root.querySelector('#s3-h') || root.querySelector('.st.is-flagged');
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    root.querySelectorAll('.is-spotlight').forEach(function (el) { el.classList.remove('is-spotlight'); });
    void target.offsetWidth;
    target.classList.add('is-spotlight');
    setTimeout(function () { target.classList.remove('is-spotlight'); }, 1800);
  }

  function step3() {
    var c = counts(), fl = flags(), openN = openFlags(), changed = tiles().filter(function (t) { return t.ch; }).length, pr = S.draft.progress || { perRep: [] };
    var openFlagIds = {};
    fl.forEach(function (f) { if (!f.done && f.studentTrackId) openFlagIds[String(f.studentTrackId)] = true; });
    var by = (S.session && S.session.reps || []).map(function (r) { return firstName(r.name); }).join(' and ');
    return '<section aria-labelledby="s3-h"><div class="dsum"><div class="cn g"><b>' + c.p + '</b><span>Present</span></div><div class="cn r"><b>' + c.a + '</b><span>Absent</span></div><div class="cn' + (openN ? ' flg-kpi-open' : '') + '" style="border-color:#fcd38d"><b style="color:#92400e">' + openN + '</b><span>Flags to resolve</span></div><div class="cn"><b>' + changed + '</b><span>Changed by you</span></div></div>' +
      (fl.length ? '<h3 id="s3-h" class="lb2">Check these before approving</h3><div class="flags">' + fl.map(function (f) {
        return '<div class="flg ' + (f.type === 'od' ? 'info' : f.done ? 'ok' : 'is-open') + '" data-flag-id="' + esc(f.studentTrackId) + '"><span class="no">' + esc(String(f.regNo || '').slice(-3)) + '</span><b>' + esc(f.name) + (!f.done ? ' <span class="flg-badge">Action needed</span>' : '') + '</b><p>' + esc(f.detail) + '</p>' +
          (!f.done ? '<span class="sp"><button class="bt sm" type="button" data-ta="keep" data-id="' + esc(f.studentTrackId) + '">Keep present</button><button class="bt sm" type="button" style="color:#b42318;border-color:#f1c0c0" data-ta="mkabs" data-id="' + esc(f.studentTrackId) + '">Mark absent</button></span>' :
            '<span class="chip ' + (f.type === 'od' ? 'v' : f.choice === 'a' ? 'r' : 'g') + '"><span class="mt">' + (f.type === 'od' ? 'Auto present' : f.choice === 'a' ? 'Marked absent' : 'Kept present') + '</span></span>') + '</div>'; }).join('') + '</div>' : '') +
      '<h3 class="lb2">Draft by ' + esc(by) + ' · tap to change</h3><div class="grid" role="list">' + tiles().map(function (t) {
        var isFlg = Boolean(openFlagIds[String(t.id)]);
        return '<button class="st ' + t.m + (t.ch ? ' ch' : '') + (isFlg ? ' is-flagged' : '') + '" type="button" role="listitem" aria-label="' + esc(t.name + ', ' + (t.m === 'p' ? 'present' : t.m === 'a' ? 'absent' : 'on-duty, locked') + (isFlg ? ', flag to resolve' : '') + (t.tag ? ', ' + t.tag : '')) + '" data-ta="tile" data-id="' + esc(t.id) + '"><span class="no">' + esc(t.no) + '</span><span class="nm">' + esc(t.name) + '</span>' + (isFlg ? '<span class="tg flg-tg">Flag</span>' : (t.tag ? '<span class="tg ' + t.tagCls + '">' + esc(t.tag) + '</span>' : '')) + '<span class="mk">' + (t.m === 'p' || t.m === 'o' ? TA.icon('check', 14) : (t.m === 'a' ? TA.icon('x', 14) : '')) + '</span></button>'; }).join('') + '</div></section>' +
      '<div class="sbar' + (openN ? ' has-flags' : '') + '"><span class="dot ' + (openN ? '' : 'ok') + '" aria-hidden="true"></span>' +
      (openN
        ? '<button type="button" class="sbar-flag-jump" data-ta="jumpflag"><b>' + openN + ' flag' + (openN === 1 ? '' : 's') + ' to resolve</b><small>Click to highlight &amp; decide on each flagged student first ↑</small></button>'
        : '<div><b>Ready to approve · ' + c.p + ' present, ' + c.a + ' absent</b><small>Approving saves it as your attendance for this period.</small></div>') +
      '<span class="sp">' +
      '<button class="bt" type="button" data-ta="sendback">' + TA.icon('rotate-ccw', 15) + ' Send back to reps</button>' +
      (openN
        ? '<button class="bt pri is-blocked" type="button" data-ta="jumpflag" aria-disabled="true" data-disabled-title="Resolve flagged students first" data-disabled-reason="Review and decide on every flagged student in the list before saving attendance.">' + TA.icon('alert-triangle', 15) + ' Resolve ' + openN + ' flag' + (openN === 1 ? '' : 's') + '</button>'
        : '<button class="bt pri" type="button" data-ta="approve"' + (S.saving ? ' disabled' : '') + '>' + (S.saving ? '<span class="ta-spin" aria-hidden="true"></span> Saving…' : TA.icon('check', 15) + ' Approve &amp; save') + '</button>') +
      '</span></div>';
  }

  function step4() {
    var c = counts(), by = (S.session && S.session.reps || []).map(function (r) { return r.isSubstitute ? firstName(r.name) + ' (substitute for ' + firstName(r.substituteForName) + ')' : firstName(r.name); }).join(' and ');
    return '<section class="card" aria-label="Saved"><div class="ch"><span class="ti2">' + TA.icon('check-circle', 20) + '</span><div><h3>Attendance saved · ' + c.p + ' present, ' + c.a + ' absent</h3><p>Marked by ' + esc(by) + ', approved by you at ' + esc(TA.fmtTime(S.savedAt)) + '. You can still edit it in roll call until the edit window closes.</p></div></div>' +
      '<div class="ta-rw"><button class="bt" type="button" data-ta="back">Edit in roll call</button><button class="bt pri" type="button" data-ta="back">Done</button></div></section>';
  }

  // ── Combined class Rep Share: each class's reps are informed separately and mark their own class roster ──
  function freshCombItem(cls) {
    return { cls: cls, loading: true, loadErr: '', recipients: [], unavailable: [], classReps: 0, id: '', session: null, progress: { marked: 0, total: 0, perRep: [] },
      draft: null, mine: {}, res: {}, facts: { entitlements: {}, leaves: {} }, saved: false, savedAt: null, saving: false, err: '', msg: '' };
  }
  function combList() { return CS ? CS.order.map(function (cid) { return CS.items[cid]; }) : []; }
  function combNames(item) {
    var r = (item.session && item.session.reps) || item.recipients || [];
    return r.length ? r.map(function (x) { return firstName(x.name); }).join(' and ') : 'the class reps';
  }
  function openCombined() {
    var classes = TA.classesOf(TA.sel);
    CS = {
      step: 1, loading: true, sending: false, saving: false, err: '', msg: '', tab: 'all',
      groupId: 'CG_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      order: classes.map(function (c) { return c.classId; }),
      items: {}
    };
    classes.forEach(function (c) { CS.items[c.classId] = freshCombItem(c); });
    TA.view('rs'); TA.onLeave('rs', stop);
    renderCombined();
    Promise.all(classes.map(function (c) {
      var item = CS.items[c.classId];
      return TA.get('/api/rep-share/reps/' + encodeURIComponent(c.classId) + '?date=' + encodeURIComponent(c.date || TA.sel.date)).then(function (d) {
        item.recipients = d.recipients || []; item.unavailable = d.unavailable || []; item.classReps = d.classReps || 0;
        if (!item.recipients.length && (d.reps || []).length && !item.classReps) item.loadErr = 'No class representative is set for ' + esc(c.className) + '.';
        return TA.get('/api/rep-share/open?classId=' + encodeURIComponent(c.classId) + '&subjectId=' + encodeURIComponent(c.subjectId) + '&date=' + encodeURIComponent(c.date || TA.sel.date)).then(function (o) {
          if (o && o.session) {
            item.id = String(o.session._id); item.session = o.session;
            if (o.session.combinedGroupId) CS.groupId = o.session.combinedGroupId;
          }
        }).catch(function () {});
      }).catch(function (e) { item.loadErr = e.message || ('Could not load reps for ' + esc(c.className) + '.'); })
        .then(function () { item.loading = false; });
    })).then(function () {
      CS.loading = false;
      var anyOpen = combList().some(function (it) { return !!it.id; });
      if (anyOpen) { CS.step = 2; CS.msg = 'Picked up open rep requests for this combined class.'; beginCombined(); }
      renderCombined();
    });
  }
  function beginCombined() { stop(); poll = setInterval(refreshCombined, TA.every(3000)); refreshCombined(); }
  function refreshCombined() {
    if (!CS || CS.step !== 2) return;
    var active = combList().filter(function (it) { return it.id && !it.saved && (!it.session || it.session.status !== 'rejected'); });
    if (!active.length) return;
    Promise.all(active.map(function (it) {
      return TA.get('/api/rep-share/session/' + encodeURIComponent(it.id), { background: true }).then(function (d) {
        it.session = d.session; it.progress = d.progress || it.progress;
      }).catch(function (e) { if (e.status === 403 || e.status === 404) it.err = e.message; });
    })).then(function () { if (CS && CS.step === 2) renderCombined(); });
  }
  function sendCombined(btn) {
    if (!CS) return;
    var ready = combList().filter(function (it) { return !it.id && it.recipients.length > 0; });
    if (!ready.length) { CS.err = 'No class has an available representative today. Take attendance with roll call instead.'; renderCombined(); return; }
    CS.err = '';
    TA.busy(btn, function () {
      CS.sending = true; renderCombined();
      return Promise.all(ready.map(function (it) {
        var c = it.cls;
        return TA.post('/api/rep-share/request', {
          classId: c.classId, subjectId: c.subjectId, date: c.date || TA.sel.date,
          periodNumber: c.periodNumbers[0], periodNumbers: c.periodNumbers,
          topic: TA.topic || '', combinedGroupId: CS.groupId
        }).then(function (d) {
          it.id = String(d.session._id); it.session = d.session; it.recipients = d.recipients || it.recipients;
          it.progress = { marked: 0, total: 0, perRep: [] }; it.err = '';
        }).catch(function (e) { it.err = e.message || 'Failed to notify reps.'; });
      })).then(function () {
        var sentCount = combList().filter(function (it) { return !!it.id; }).length;
        if (sentCount > 0) {
          CS.step = 2;
          CS.msg = 'Each class’s reps were informed separately and will mark their own roster.';
          beginCombined();
        } else {
          CS.err = 'Could not send rep requests. Check the error under each class.';
        }
      });
    }).then(function () { if (CS) CS.sending = false; renderCombined(); });
  }
  function loadCombinedDrafts(onlyCid, btn) {
    var targets = combList().filter(function (it) {
      if (!it.id || it.saved || !it.session || it.session.status !== 'submitted') return false;
      return !onlyCid || it.cls.classId === onlyCid;
    });
    if (!targets.length) { CS.err = 'No submitted draft is ready to review yet.'; renderCombined(); return; }
    TA.busy(btn, function () {
      return Promise.all(targets.map(function (it) {
        return Promise.all([TA.get('/api/rep-share/draft/' + encodeURIComponent(it.id)), TA.dayFacts(it.cls)]).then(function (r) {
          it.draft = r[0]; it.facts = r[1]; it.mine = {}; it.res = {}; it.err = '';
        }).catch(function (e) { it.err = e.message || 'Failed to load draft.'; });
      })).then(function () {
        CS.tab = onlyCid || (targets.length === 1 ? targets[0].cls.classId : 'all');
        CS.step = 3; CS.err = ''; stop();
      });
    }, function (e) { CS.err = e.message; }).then(renderCombined);
  }
  function itemMarks(it) {
    var m = {};
    if (!it.draft) return m;
    (it.draft.records && it.draft.records.length ? it.draft.records : it.draft.draft || []).forEach(function (r) { m[r.studentTrackId] = r.status === 'Present' ? 'p' : 'a'; });
    return m;
  }
  function itemFlags(it) {
    if (!it.draft) return [];
    return (it.draft.flags || []).map(function (f) {
      var r = it.res[f.studentTrackId];
      return Object.assign({}, f, { classId: it.cls.classId, className: it.cls.className, done: f.resolved || !!r, choice: r });
    });
  }
  function itemTiles(it) {
    if (!it.draft) return [];
    var base = itemMarks(it), locks = (it.facts && it.facts.entitlements) || {}, leaves = (it.facts && it.facts.leaves) || {};
    var isRepC = function (t) { return ((it.session && it.session.reps) || []).some(function (r) { return r.trackId === t && !r.isSubstitute; }); };
    var isSubC = function (t) { return ((it.session && it.session.reps) || []).some(function (r) { return r.trackId === t && r.isSubstitute; }); };
    return (it.draft.roster || []).map(function (s) {
      var e = locks[s.trackId], m = e && e.locked ? (e.countsAs === 'present' ? 'o' : 'a') : (it.mine[s.trackId] || base[s.trackId] || 'a');
      var ch = !!it.mine[s.trackId] && it.mine[s.trackId] !== base[s.trackId];
      var tag = ch ? 'Changed by you' : e && e.reason === 'od' ? 'On-duty' : e && e.locked ? 'Leave' : leaves[s.trackId] ? (leaves[s.trackId].self ? 'Self-absent' : 'Leave') : isSubC(s.trackId) ? 'Sub rep today' : isRepC(s.trackId) ? 'Class rep' : '';
      var tagCls = ch ? 'cg' : e && e.reason === 'od' ? 'od' : (e && e.locked) || (leaves[s.trackId] && !leaves[s.trackId].self) ? 'lv' : leaves[s.trackId] ? 'sa' : (isSubC(s.trackId) || isRepC(s.trackId)) ? 'rp' : '';
      return { classId: it.cls.classId, className: it.cls.className, id: s.trackId, name: s.name, no: String(s.regNo || '').slice(-3), m: m, ch: ch, tag: tag, tagCls: tagCls, locked: !!(e && e.locked) || it.saved };
    });
  }
  function approveCombined(btn, onlyCid) {
    var ready = combList().filter(function (it) {
      if (!it.draft || it.saved) return false;
      return !onlyCid || onlyCid === 'all' || it.cls.classId === onlyCid;
    });
    if (!ready.length) return;
    var unresolved = ready.reduce(function (n, it) { return n + itemFlags(it).filter(function (f) { return !f.done; }).length; }, 0);
    if (unresolved > 0) { CS.err = 'Resolve every flagged student before approving.'; renderCombined(); return; }
    var topic = TA.topic || (ready[0].session && ready[0].session.topic) || '';
    if (!TA.topic) TA.topic = topic;
    if (!String(TA.topic || '').trim()) { CS.err = 'Add the topic covered on the start screen to save.'; renderCombined(); return; }
    CS.err = '';
    TA.busy(btn, function () {
      CS.saving = true; renderCombined();
      return ready.reduce(function (p, it) {
        return p.then(function () {
          var base = itemMarks(it), ex = {};
          (it.draft.roster || []).forEach(function (s) { ex[s.trackId] = (it.mine[s.trackId] || base[s.trackId] || 'a') === 'p' ? 'present' : 'absent'; });
          var roster = (it.draft.roster || []).map(function (s) { return { _id: s._id, trackId: s.trackId, registerNo: s.regNo, fullName: s.name }; });
          var rows = L.buildRows(roster, { defaultStatus: 'absent', existing: ex, entitlements: it.facts.entitlements, leaves: {} });
          return TA.saveAttendanceForClass(it.cls, rows, { repShareSessionId: it.id }).then(function () {
            it.saved = true; it.savedAt = new Date().toISOString(); it.err = '';
          }).catch(function (e) { it.err = e.message || 'Could not save attendance.'; });
        });
      }, Promise.resolve()).then(function () {
        var failed = ready.filter(function (it) { return !it.saved; });
        if (failed.length) {
          CS.err = failed.map(function (it) { return it.cls.className + ': ' + it.err; }).join(' | ');
        } else {
          var allDone = combList().every(function (it) { return it.saved || !it.id || (it.session && it.session.status === 'rejected'); });
          CS.msg = 'Saved ' + ready.map(function (it) { return it.cls.className; }).join(', ') + '.';
          if (allDone) CS.step = 4;
        }
      });
    }, function (e) {
      if (CS) {
        CS.saving = false;
        CS.err = (e && e.message) || 'Could not save attendance. Please try again.';
        renderCombined();
      }
    }, { maxBusyMs: 25000 }).then(function () { if (CS) CS.saving = false; renderCombined(); });
  }
  function renderCombined() {
    if (!root || TA.current !== 'rs' || !CS) return;
    var items = combList();
    var anySaved = items.some(function (it) { return it.saved; });
    var chip = CS.step === 1 ? TA.chip('n', 'Not delegated') : CS.step === 2 ? '<span class="chip v"><i style="width:8px;height:8px;border-radius:50%;background:#7c3aed;animation:ta-blink 1.4s infinite" aria-hidden="true"></i><span class="mt">Reps are marking</span></span>' : CS.step === 3 ? TA.chip('a', 'Review drafts', 'clock') : TA.chip('g', anySaved ? 'Saved' : 'Done', 'check');
    var LBL = ['Send per class', 'Reps mark separately', 'Review & save'];
    var steps = '<ol class="steps" aria-label="Progress">' + LBL.map(function (l, k) { var n = k + 1; return '<li class="' + (n < CS.step ? 'dn' : n === CS.step ? 'cur' : '') + '"' + (n === CS.step ? ' aria-current="step"' : '') + '><i>' + (n < CS.step ? '✓' : n) + '</i>' + esc(l) + '</li>'; }).join('') + '</ol>';
    var body = CS.step === 1 ? combinedStep1() : CS.step === 2 ? combinedStep2() : CS.step === 3 ? combinedStep3() : combinedStep4();
    root.innerHTML = TA.sessionHeader({ tag: 'rs', tagIcon: 'users', tagText: 'Rep Share', chips: chip }) + steps + TA.errBox(CS.err) + TA.toastBar(CS.msg) + body;
  }
  function combinedStep1() {
    if (CS.loading) return TA.loading('Looking up class reps for each combined class…');
    var items = combList();
    var sections = items.map(function (it) {
      var recs = it.recipients.map(function (r) {
        var ini = String(r.name).split(/\s+/).map(function (w) { return w[0] || ''; }).join('').slice(0, 2);
        return '<div class="rep ' + (r.isSubstitute ? 'sub' : '') + '"><span class="ra">' + esc(ini) + '</span><div><b>' + esc(r.name) + '</b><small>' + esc(r.regNo) + ' · ' + (r.isSubstitute ? 'Substitute class rep' : 'Class rep · in class today') + '</small>' +
          (r.isSubstitute ? '<span class="away">' + TA.icon('plane', 14) + ' ' + esc(r.substituteForName) + ' is away today · ' + esc(r.reason) + '</span>' : '') + '</div>' +
          '<span class="chip ' + (r.isSubstitute ? 'v' : 'g') + '"><span class="mt">' + (r.isSubstitute ? 'Substitute' : 'Will be notified') + '</span></span></div>';
      }).join('');
      var gone = it.unavailable.map(function (u) { return '<div class="rep"><span class="ra">–</span><div><b>' + esc(u.name) + '</b><small>Away today · ' + esc(u.reason) + ' · no substitute named</small></div><span class="chip a"><span class="mt">Not available</span></span></div>'; }).join('');
      var badge = it.recipients.length ? TA.chip('g', it.recipients.length + ' rep' + (it.recipients.length === 1 ? '' : 's') + ' ready') : TA.chip('a', 'No rep available');
      return '<section class="rs-comb-group"><div class="rs-comb-hd"><h3>' + esc(it.cls.className) + ' reps</h3><span class="sp">' + badge + '</span></div>' +
        TA.errBox(it.err || it.loadErr) +
        '<div class="reps" style="margin-bottom:0">' + (recs || TA.empty('No class rep available', 'Mark ' + esc(it.cls.className) + ' with roll call.')) + gone + '</div></section>';
    }).join('');
    var canAny = items.some(function (it) { return it.recipients.length > 0; });
    var sendLabel = items.filter(function (it) { return it.recipients.length > 0; }).map(function (it) { return it.cls.className; }).join(' & ');
    return '<div class="ban v">' + TA.icon('users', 16) + '<span><b>Separate per-class marking.</b> Each class’s reps are informed separately and mark only their own class roster with their own headcount verification. You approve and save each class.</span></div>' +
      sections +
      '<div class="sendrow"><button class="bt pri" type="button" data-ta="csend"' + (!canAny || CS.sending ? ' disabled' : '') + '>' + (CS.sending ? '<span class="ta-spin" aria-hidden="true"></span> Sending…' : TA.icon('send', 16) + ' Send to ' + esc(sendLabel || 'all') + ' reps') + '</button>' +
      '<p>Each class gets its own request and its own draft, so reps never see or mark another class’s students.</p></div>';
  }
  function combinedStep2() {
    var items = combList();
    var totMarked = items.reduce(function (s, it) { return s + ((it.progress && it.progress.marked) || 0); }, 0);
    var totStudents = items.reduce(function (s, it) { return s + ((it.progress && it.progress.total) || 0); }, 0);
    var submittedItems = items.filter(function (it) { return it.id && !it.saved && it.session && it.session.status === 'submitted'; });
    var openItems = items.filter(function (it) { return it.id && !it.saved && it.session && ['pending', 'in-progress'].indexOf(it.session.status) >= 0; });
    var pct = totStudents ? Math.round(totMarked / totStudents * 100) : 0;
    var summaryCard = '<div class="wcard" style="margin-bottom:16px"><small>Combined progress · separate rep drafts</small><div class="big" aria-live="polite">' + totMarked + ' <span>of ' + totStudents + ' marked across classes · ' + submittedItems.length + ' ready to review</span></div>' +
      '<div class="bar" aria-hidden="true"><i style="width:' + pct + '%"></i></div>' +
      '<p>Each class’s reps mark only their own roster. You can review a class as soon as its reps submit, or wait until all submit.</p>' +
      '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
      (submittedItems.length ? '<button class="bt pri" type="button" style="background:#fff;color:#2e1065;box-shadow:none" data-ta="creview" data-cid="">Review ready drafts (' + submittedItems.length + ') ' + TA.icon('arrow-right', 15) + '</button>' : '') +
      (openItems.length ? '<button class="bt" type="button" data-ta="cremindall">' + TA.icon('bell', 15) + ' Remind waiting classes</button>' : '') +
      '</div></div>';
    var cards = '<div class="rs-comb-wait">' + items.map(function (it) {
      var st = it.saved ? 'saved' : (!it.id ? (it.recipients.length ? 'none' : 'norep') : (it.session ? it.session.status : 'pending'));
      var pr = it.progress || { marked: 0, total: 0, perRep: [] };
      var cpct = pr.total ? Math.round(pr.marked / pr.total * 100) : 0;
      var chip = st === 'saved' ? TA.chip('g', 'Saved', 'check') : st === 'submitted' ? TA.chip('g', 'Submitted', 'check') : st === 'in-progress' ? TA.chip('v', 'Marking') : st === 'pending' ? TA.chip('a', 'Notified') : st === 'rejected' ? TA.chip('r', 'Cancelled') : TA.chip('n', 'No rep');
      var actions = '';
      if (st === 'submitted') actions += '<button class="bt pri sm" type="button" data-ta="creview" data-cid="' + esc(it.cls.classId) + '">Review draft ' + TA.icon('arrow-right', 14) + '</button>';
      if (st === 'pending' || st === 'in-progress') {
        actions += '<button class="bt sm" type="button" data-ta="cremind" data-cid="' + esc(it.cls.classId) + '">' + TA.icon('bell', 14) + ' Remind</button>' +
          '<button class="bt sm" type="button" data-ta="ctakeover" data-cid="' + esc(it.cls.classId) + '">' + TA.icon('list', 14) + ' Take over</button>' +
          '<button class="bt sm" type="button" data-ta="ccancel" data-cid="' + esc(it.cls.classId) + '">' + TA.icon('x', 14) + ' Cancel</button>';
      }
      if (st === 'norep' || st === 'rejected' || st === 'saved') {
        actions += '<button class="bt sm" type="button" data-ta="croll" data-cid="' + esc(it.cls.classId) + '">' + TA.icon('list', 14) + (st === 'saved' ? ' Edit in roll call' : ' Open roll call') + '</button>';
      }
      return '<article class="rs-wait-card' + (st === 'submitted' || st === 'saved' ? ' subm' : '') + '"><div class="rs-comb-hd" style="margin-bottom:0"><h3>' + esc(it.cls.className) + '</h3><span class="sp">' + chip + '</span></div>' +
        TA.errBox(it.err) +
        (it.id ? '<div class="big">' + pr.marked + ' <span>of ' + pr.total + ' marked</span></div><div class="bar"><i style="width:' + cpct + '%"></i></div>' +
          '<div class="who">' + (pr.perRep || []).map(function (w) { return '<span>' + esc(firstName(w.name)) + (w.isSubstitute ? ' (sub)' : '') + ' · ' + w.count + '</span>'; }).join('') + '</div>' : '<small style="color:var(--tmu)">' + esc(it.loadErr || 'Mark this class using roll call.') + '</small>') +
        '<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:auto">' + actions + '</div></article>';
    }).join('') + '</div>';
    return summaryCard + cards;
  }
  function combinedStep3() {
    var items = combList(), loaded = items.filter(function (it) { return !!it.draft; });
    var activeItem = CS.tab !== 'all' ? CS.items[CS.tab] : null;
    var showCls = CS.tab === 'all';
    var targetItems = activeItem ? (activeItem.draft ? [activeItem] : []) : loaded;
    var allTiles = targetItems.reduce(function (arr, it) { return arr.concat(itemTiles(it)); }, []);
    var allFlags = targetItems.reduce(function (arr, it) { return arr.concat(itemFlags(it)); }, []);
    var c = { p: 0, a: 0 }; allTiles.forEach(function (t) { if (t.m === 'a') c.a++; else c.p++; });
    var openN = allFlags.filter(function (f) { return !f.done; }).length;
    var changed = allTiles.filter(function (t) { return t.ch; }).length;
    var meta = {};
    items.forEach(function (it) {
      meta[it.cls.classId] = {
        count: it.draft && it.draft.roster ? it.draft.roster.length : null,
        saved: it.saved,
        pending: !it.saved && !it.draft && it.id && it.session && it.session.status !== 'rejected',
        suffix: it.saved ? 'Saved' : (it.draft ? 'Ready' : 'Waiting')
      };
    });
    var readyUnsaved = targetItems.filter(function (it) { return !it.saved; });
    var saveLabel = activeItem ? ('Approve & save ' + esc(activeItem.cls.className)) : ('Approve & save ready classes (' + readyUnsaved.length + ')');
    var openFlagIds = {};
    allFlags.forEach(function (f) { if (!f.done && f.studentTrackId) openFlagIds[String(f.studentTrackId)] = true; });
    var gridHtml = targetItems.length
      ? '<div class="grid" role="list">' + allTiles.map(function (t) {
          var isFlg = Boolean(openFlagIds[String(t.id)]);
          return '<button class="st ' + t.m + (t.ch ? ' ch' : '') + (isFlg ? ' is-flagged' : '') + '" type="button" role="listitem" aria-label="' + esc(t.name + (showCls ? ', ' + t.className : '') + ', ' + (t.m === 'p' ? 'present' : t.m === 'a' ? 'absent' : 'on-duty, locked') + (isFlg ? ', flag to resolve' : '')) + '" data-ta="ctile" data-cid="' + esc(t.classId) + '" data-id="' + esc(t.id) + '"><span class="no">' + esc(t.no) + '</span><span class="nm">' + esc(t.name) + '</span>' + (showCls ? TA.classTag(t.className) : '') + (isFlg ? '<span class="tg flg-tg">Flag</span>' : (t.tag ? '<span class="tg ' + t.tagCls + '">' + esc(t.tag) + '</span>' : '')) + '<span class="mk">' + (t.m === 'p' || t.m === 'o' ? TA.icon('check', 14) : (t.m === 'a' ? TA.icon('x', 14) : '')) + '</span></button>';
        }).join('') + '</div>'
      : TA.empty('Draft not submitted yet', 'Go back to progress to remind this class’s reps or take over with roll call.');
    var flagsHtml = allFlags.length
      ? '<h3 id="s3-h" class="lb2">Check these before approving</h3><div class="flags">' + allFlags.map(function (f) {
          return '<div class="flg ' + (f.type === 'od' ? 'info' : f.done ? 'ok' : 'is-open') + '" data-flag-id="' + esc(f.studentTrackId) + '"><span class="no">' + esc(String(f.regNo || '').slice(-3)) + '</span><b>' + esc(f.name) + (showCls ? TA.classTag(f.className) : '') + (!f.done ? ' <span class="flg-badge">Action needed</span>' : '') + '</b><p>' + esc(f.detail) + '</p>' +
            (!f.done ? '<span class="sp"><button class="bt sm" type="button" data-ta="ckeep" data-cid="' + esc(f.classId) + '" data-id="' + esc(f.studentTrackId) + '">Keep present</button><button class="bt sm" type="button" style="color:#b42318;border-color:#f1c0c0" data-ta="cmkabs" data-cid="' + esc(f.classId) + '" data-id="' + esc(f.studentTrackId) + '">Mark absent</button></span>' :
              '<span class="chip ' + (f.type === 'od' ? 'v' : f.choice === 'a' ? 'r' : 'g') + '"><span class="mt">' + (f.type === 'od' ? 'Auto present' : f.choice === 'a' ? 'Marked absent' : 'Kept present') + '</span></span>') + '</div>';
        }).join('') + '</div>'
      : '';
    return TA.classTabsHtml(TA.sel, CS.tab, meta, Boolean(CS.saving)) +
      '<section aria-labelledby="s3-h"><div class="dsum"><div class="cn g"><b>' + c.p + '</b><span>Present</span></div><div class="cn r"><b>' + c.a + '</b><span>Absent</span></div><div class="cn' + (openN ? ' flg-kpi-open' : '') + '" style="border-color:#fcd38d"><b style="color:#92400e">' + openN + '</b><span>Flags to resolve</span></div><div class="cn"><b>' + changed + '</b><span>Changed by you</span></div></div>' +
      flagsHtml + '<h3 class="lb2">Tap to change before approving</h3>' + gridHtml + '</section>' +
      '<div class="sbar' + (openN && readyUnsaved.length ? ' has-flags' : '') + '"><span class="dot ' + (openN || !readyUnsaved.length ? '' : 'ok') + '" aria-hidden="true"></span>' +
      (openN && readyUnsaved.length
        ? '<button type="button" class="sbar-flag-jump" data-ta="jumpflag"><b>' + openN + ' flag' + (openN === 1 ? '' : 's') + ' to resolve</b><small>Click to highlight &amp; decide on each flagged student first ↑</small></button>'
        : '<div><b>' + (!readyUnsaved.length ? 'Selected class already saved' : 'Ready to approve · ' + c.p + ' present, ' + c.a + ' absent') + '</b><small>Each class is saved normally to its own register.</small></div>') +
      '<span class="sp">' +
      '<button class="bt" type="button" data-ta="cprog">' + TA.icon('arrow-left', 15) + ' Class progress</button>' +
      (activeItem && !activeItem.saved && activeItem.draft ? '<button class="bt" type="button" data-ta="csendback" data-cid="' + esc(activeItem.cls.classId) + '">' + TA.icon('rotate-ccw', 15) + ' Send back</button>' : '') +
      (readyUnsaved.length
        ? (openN
          ? '<button class="bt pri is-blocked" type="button" data-ta="jumpflag" aria-disabled="true" data-disabled-title="Resolve flagged students first" data-disabled-reason="Review and decide on every flagged student in the list before saving attendance.">' + TA.icon('alert-triangle', 15) + ' Resolve ' + openN + ' flag' + (openN === 1 ? '' : 's') + '</button>'
          : '<button class="bt pri" type="button" data-ta="capprove"' + (CS.saving ? ' disabled' : '') + '>' + (CS.saving ? '<span class="ta-spin" aria-hidden="true"></span> Saving…' : TA.icon('check', 15) + ' ' + saveLabel) + '</button>')
        : '<button class="bt pri" type="button" data-ta="back">Done</button>') +
      '</span></div>';
  }
  function combinedStep4() {
    var items = combList();
    var summary = items.map(function (it) {
      var tiles = it.draft ? itemTiles(it) : [];
      var p = tiles.filter(function (t) { return t.m !== 'a'; }).length;
      return '<span class="cb-item' + (it.saved ? ' saved' : '') + '">' + esc(it.cls.className) + ': ' + (it.saved ? (p + '/' + tiles.length + ' present · Saved') : 'Not saved') + '</span>';
    }).join('');
    return '<section class="card" aria-label="Saved"><div class="ch"><span class="ti2">' + TA.icon('check-circle', 20) + '</span><div><h3>Combined Rep Share completed</h3><p>Each class’s reps marked their own class roster and you approved and saved each class normally.</p></div></div>' +
      '<div class="comb-breakdown" style="margin-bottom:16px">' + summary + '</div>' +
      '<div class="ta-rw"><button class="bt" type="button" data-ta="back">Done</button></div></section>';
  }

  var handlers = {
    back: function () { TA.back(); },
    send: function (el) { send(el); },
    remind: function (el) { remind(el); },
    cancel: function (el) { cancel(el); },
    takeover: function (el) { cancel(el, function () { TA.rollcall.open(); }); },
    review: function (el) { review(el); },
    sendback: function (el) { sendBack(el); },
    approve: function (el) { approve(el); },
    jumpflag: function () { jumpToOpenFlag(); },
    keep: function (el) { var id = el.getAttribute('data-id'); S.res[id] = 'p'; S.mine[id] = 'p'; render(); },
    mkabs: function (el) { var id = el.getAttribute('data-id'); S.res[id] = 'a'; S.mine[id] = 'a'; render(); },
    tile: function (el) {
      var id = el.getAttribute('data-id'), t = tiles().find(function (x) { return x.id === id; });
      if (!t) return; if (t.locked || t.m === 'o') { S.msg = t.name + ' is on approved OD and stays present.'; render(); return; }
      S.mine[id] = t.m === 'p' ? 'a' : 'p'; S.msg = ''; render();
    },
    // Combined Rep Share handlers
    csend: function (el) { sendCombined(el); },
    clstab: function (el) { if (!CS) return; CS.tab = el.getAttribute('data-cid') || 'all'; renderCombined(); },
    cprog: function () { if (!CS) return; CS.step = 2; beginCombined(); renderCombined(); },
    creview: function (el) { if (!CS) return; loadCombinedDrafts(el.getAttribute('data-cid') || '', el); },
    cremind: function (el) {
      var it = CS && CS.items[el.getAttribute('data-cid')]; if (!it || !it.id) return;
      TA.busy(el, function () { return TA.post('/api/rep-share/remind/' + encodeURIComponent(it.id)).then(function () { CS.msg = 'Reminder sent to ' + combNames(it) + ' (' + esc(it.cls.className) + ').'; it.err = ''; renderCombined(); }); }, function (e) { it.err = e.message; renderCombined(); });
    },
    cremindall: function (el) {
      var openItems = combList().filter(function (it) { return it.id && !it.saved && it.session && ['pending', 'in-progress'].indexOf(it.session.status) >= 0; });
      TA.busy(el, function () {
        return Promise.all(openItems.map(function (it) { return TA.post('/api/rep-share/remind/' + encodeURIComponent(it.id)).catch(function () {}); })).then(function () {
          CS.msg = 'Reminders sent to all waiting class reps.'; renderCombined();
        });
      });
    },
    ccancel: function (el) {
      var it = CS && CS.items[el.getAttribute('data-cid')]; if (!it || !it.id) return;
      TA.busy(el, function () {
        return TA.post('/api/rep-share/cancel/' + encodeURIComponent(it.id)).then(function () {
          if (it.session) it.session.status = 'rejected';
          CS.msg = 'Cancelled rep request for ' + esc(it.cls.className) + '.'; renderCombined();
        });
      }, function (e) { it.err = e.message; renderCombined(); });
    },
    ctakeover: function (el) {
      var cid = el.getAttribute('data-cid'), it = CS && CS.items[cid]; if (!it) return;
      var go = function () { stop(); TA.rollcall.open({ classTab: cid }); };
      if (!it.id) { go(); return; }
      TA.busy(el, function () { return TA.post('/api/rep-share/cancel/' + encodeURIComponent(it.id)).then(go); }, function (e) { it.err = e.message; renderCombined(); });
    },
    croll: function (el) { stop(); TA.rollcall.open({ classTab: el.getAttribute('data-cid') || 'all' }); },
    csendback: function (el) {
      var it = CS && CS.items[el.getAttribute('data-cid')]; if (!it || !it.id) return;
      TA.busy(el, function () {
        return TA.post('/api/rep-share/send-back/' + encodeURIComponent(it.id)).then(function () {
          it.draft = null; if (it.session) it.session.status = 'in-progress';
          CS.msg = 'Sent ' + esc(it.cls.className) + ' draft back to its reps.';
          CS.step = 2; beginCombined(); renderCombined();
        });
      }, function (e) { CS.err = e.message; renderCombined(); });
    },
    capprove: function (el) { if (!CS) return; approveCombined(el, CS.tab); },
    ckeep: function (el) { var it = CS && CS.items[el.getAttribute('data-cid')]; if (!it) return; var id = el.getAttribute('data-id'); it.res[id] = 'p'; it.mine[id] = 'p'; renderCombined(); },
    cmkabs: function (el) { var it = CS && CS.items[el.getAttribute('data-cid')]; if (!it) return; var id = el.getAttribute('data-id'); it.res[id] = 'a'; it.mine[id] = 'a'; renderCombined(); },
    ctile: function (el) {
      var it = CS && CS.items[el.getAttribute('data-cid')]; if (!it || it.saved) return;
      var id = el.getAttribute('data-id'), t = itemTiles(it).find(function (x) { return x.id === id; });
      if (!t) return; if (t.locked || t.m === 'o') { CS.msg = t.name + ' is on approved OD and stays present.'; renderCombined(); return; }
      it.mine[id] = t.m === 'p' ? 'a' : 'p'; CS.msg = ''; renderCombined();
    }
  };

  TA.repshare = { open: open };
})();
