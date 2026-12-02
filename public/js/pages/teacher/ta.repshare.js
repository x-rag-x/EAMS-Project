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

  function open() {
    root = TA.root('rs'); TA.delegate(root, handlers);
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
  function begin() { stop(); poll = setInterval(refresh, 3000); refresh(); }
  function refresh() {
    if (!S.id || S.step !== 2) return;
    TA.get('/api/rep-share/session/' + encodeURIComponent(S.id), { background: true }).then(function (d) {
      S.session = d.session; S.progress = d.progress;
      if (d.session.status === 'rejected') { stop(); S.step = 1; S.id = ''; S.msg = 'Request closed.'; }
      render();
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
    var st = L.saveState(rows, TA.topic, { topicRequired: true }); if (!st.canSave) { S.err = st.reason + ' Add the topic on the start screen.'; render(); return; }
    TA.busy(btn, function () { S.saving = true; render(); return TA.saveAttendance(rows, { repShareSessionId: S.id }).then(function () { S.step = 4; S.saved = true; S.savedAt = new Date().toISOString(); S.err = ''; }); },
      function (e) { S.err = e.message; }).then(function () { S.saving = false; render(); });
  }

  // ── rendering ──
  function render() {
    if (!root || TA.current !== 'rs') return;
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

  function step3() {
    var c = counts(), fl = flags(), openN = openFlags(), changed = tiles().filter(function (t) { return t.ch; }).length, pr = S.draft.progress || { perRep: [] };
    var by = (S.session && S.session.reps || []).map(function (r) { return firstName(r.name); }).join(' and ');
    return '<section aria-labelledby="s3-h"><div class="dsum"><div class="cn g"><b>' + c.p + '</b><span>Present</span></div><div class="cn r"><b>' + c.a + '</b><span>Absent</span></div><div class="cn" style="border-color:#fcd38d"><b style="color:#92400e">' + openN + '</b><span>Flags to resolve</span></div><div class="cn"><b>' + changed + '</b><span>Changed by you</span></div></div>' +
      (fl.length ? '<h3 id="s3-h" class="lb2">Check these before approving</h3><div class="flags">' + fl.map(function (f) {
        return '<div class="flg ' + (f.type === 'od' ? 'info' : f.done ? 'ok' : '') + '"><span class="no">' + esc(String(f.regNo || '').slice(-3)) + '</span><b>' + esc(f.name) + '</b><p>' + esc(f.detail) + '</p>' +
          (!f.done ? '<span class="sp"><button class="bt sm" type="button" data-ta="keep" data-id="' + esc(f.studentTrackId) + '">Keep present</button><button class="bt sm" type="button" style="color:#b42318;border-color:#f1c0c0" data-ta="mkabs" data-id="' + esc(f.studentTrackId) + '">Mark absent</button></span>' :
            '<span class="chip ' + (f.type === 'od' ? 'v' : f.choice === 'a' ? 'r' : 'g') + '"><span class="mt">' + (f.type === 'od' ? 'Auto present' : f.choice === 'a' ? 'Marked absent' : 'Kept present') + '</span></span>') + '</div>'; }).join('') + '</div>' : '') +
      '<h3 class="lb2">Draft by ' + esc(by) + ' · tap to change</h3><div class="grid" role="list">' + tiles().map(function (t) {
        return '<button class="st ' + t.m + (t.ch ? ' ch' : '') + '" type="button" role="listitem" aria-label="' + esc(t.name + ', ' + (t.m === 'p' ? 'present' : t.m === 'a' ? 'absent' : 'on-duty, locked') + (t.tag ? ', ' + t.tag : '')) + '" data-ta="tile" data-id="' + esc(t.id) + '"><span class="no">' + esc(t.no) + '</span><span class="nm">' + esc(t.name) + '</span>' + (t.tag ? '<span class="tg ' + t.tagCls + '">' + esc(t.tag) + '</span>' : '') + '<span class="mk">' + (t.m === 'p' || t.m === 'o' ? TA.icon('check', 14) : '') + '</span></button>'; }).join('') + '</div></section>' +
      '<div class="sbar"><span class="dot ' + (openN ? '' : 'ok') + '" aria-hidden="true"></span><div><b>' + (openN ? openN + ' flag' + (openN === 1 ? '' : 's') + ' to resolve' : 'Ready to approve · ' + c.p + ' present, ' + c.a + ' absent') + '</b><small>' + (openN ? 'Decide on each flagged student first.' : 'Approving saves it as your attendance for this period.') + '</small></div><span class="sp">' +
      '<button class="bt" type="button" data-ta="sendback">' + TA.icon('rotate-ccw', 15) + ' Send back to reps</button><button class="bt pri" type="button" data-ta="approve"' + (openN || S.saving ? ' disabled' : '') + '>' + (S.saving ? '<span class="ta-spin" aria-hidden="true"></span> Saving…' : TA.icon('check', 15) + ' Approve &amp; save') + '</button></span></div>';
  }

  function step4() {
    var c = counts(), by = (S.session && S.session.reps || []).map(function (r) { return r.isSubstitute ? firstName(r.name) + ' (substitute for ' + firstName(r.substituteForName) + ')' : firstName(r.name); }).join(' and ');
    return '<section class="card" aria-label="Saved"><div class="ch"><span class="ti2">' + TA.icon('check-circle', 20) + '</span><div><h3>Attendance saved · ' + c.p + ' present, ' + c.a + ' absent</h3><p>Marked by ' + esc(by) + ', approved by you at ' + esc(TA.fmtTime(S.savedAt)) + '. You can still edit it in roll call until the edit window closes.</p></div></div>' +
      '<div class="ta-rw"><button class="bt" type="button" data-ta="back">Edit in roll call</button><button class="bt pri" type="button" data-ta="back">Done</button></div></section>';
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
    keep: function (el) { var id = el.getAttribute('data-id'); S.res[id] = 'p'; S.mine[id] = 'p'; render(); },
    mkabs: function (el) { var id = el.getAttribute('data-id'); S.res[id] = 'a'; S.mine[id] = 'a'; render(); },
    tile: function (el) {
      var id = el.getAttribute('data-id'), t = tiles().find(function (x) { return x.id === id; });
      if (!t) return; if (t.locked || t.m === 'o') { S.msg = t.name + ' is on approved OD and stays present.'; render(); return; }
      S.mine[id] = t.m === 'p' ? 'a' : 'p'; S.msg = ''; render();
    }
  };

  TA.repshare = { open: open };
})();
