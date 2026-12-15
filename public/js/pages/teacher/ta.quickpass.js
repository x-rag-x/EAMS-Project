/**
 * public/js/pages/teacher/ta.quickpass.js
 * Quick Pass session: the code is requested only when the teacher presses Start Pass; live check-ins poll every 3 s;
 * trust below 50 shows as a red row; one extra pass (20/30/45 s) after the last rotation; then review and save.
 * Endpoints: POST /api/quick-pass/start | GET /status/:id | POST /end/:id | /save-draft/:id | /extra/:id, POST /api/attendance.
 */
(function () {
  'use strict';
  var TA = window.TeacherTA, L = TA.L, esc = TA.esc;
  var root = null, S = null, poll = null, tick = null;

  function fresh() {
    return { phase: 'pre', starting: false, ending: false, saving: false, extraBusy: false, boardBusy: false, onBoard: false, roomId: '', roomHallNo: '', err: '', msg: '', id: '', st: null, skew: 0, tab: 'in', big: false,
      roster: [], facts: { entitlements: {}, leaves: {} }, loading: true, loadErr: '', saved: false, savedAt: null, rotLen: 60 };
  }

  function open() {
    root = TA.root('qp'); TA.delegate(root, handlers);
    S = fresh(); TA.view('qp'); TA.onLeave('qp', stop);
    render();
    Promise.all([TA.roster(TA.sel.classId), TA.dayFacts(TA.sel)]).then(function (r) {
      S.roster = r[0]; S.facts = r[1]; S.loading = false; render();
    }).catch(function (e) { S.loading = false; S.loadErr = e.message || 'Could not load the class list.'; render(); });
  }
  function stop() { if (poll) clearInterval(poll); if (tick) clearInterval(tick); poll = tick = null; if (document.fullscreenElement) { try { document.exitFullscreen(); } catch (e) {} } }

  // ── derived ──
  function onDuty() { return S.roster.filter(function (s) { var e = S.facts.entitlements[s.trackId || String(s._id)]; return e && e.locked && e.reason === 'od'; }); }
  function records() { return (S.st && S.st.records) || []; }
  function checkedIn() { return records().filter(function (r) { return r.status !== 'rejected'; }); }
  function notYet() {
    var seen = {}; records().forEach(function (r) { seen[r.studentTrackId] = 1; });
    var od = {}; onDuty().forEach(function (s) { od[s.trackId] = 1; });
    return S.roster.filter(function (s) { return !seen[s.trackId] && !od[s.trackId]; });
  }
  function remaining() {
    if (!S.st || !S.st.expiresAt || !S.st.active) return 0;
    return Math.max(0, Math.round((new Date(S.st.expiresAt).getTime() - (Date.now() + S.skew)) / 1000));
  }
  function rotLabel() {
    var st = S.st; if (!st) return { rot: 1, rots: TA.policy.rotationCount, extra: false };
    var extra = st.currentRotation > st.rotationCount;
    return { rot: st.currentRotation, rots: st.extraPass && st.extraPass.used ? st.rotationCount + 1 : st.rotationCount, extra: extra };
  }

  // ── actions ──
  function start(btn) {
    var s = TA.sel; S.err = '';
    TA.busy(btn, function () {
      S.starting = true; render();
      return TA.post('/api/quick-pass/start', { classId: s.classId, subjectId: s.subjectId, date: s.date, periodNumber: s.periodNumbers[0], periodNumbers: s.periodNumbers, roomId: s.roomId || undefined, topic: TA.topic || '' }).then(function (d) {
        S.id = String(d.sessionId); S.rotLen = d.rotationTimeSec || 60; S.phase = 'live';
        S.roomId = d.roomId ? String(d.roomId) : (s.roomId || '');
        S.roomHallNo = d.roomHallNo || s.room || '';
        S.st = { active: true, currentCode: d.currentCode, currentRotation: d.currentRotation, rotationCount: d.rotationCount, rotationTimeSec: d.rotationTimeSec, expiresAt: d.expiresAt, records: [], extraPass: { used: false }, canOfferExtra: false };
        S.skew = 0; begin();
      });
    }, function (e) { S.err = e.message; }).then(function () { S.starting = false; render(); });
  }
  function begin() {
    stop();
    poll = setInterval(refresh, 3000);
    tick = setInterval(function () { if (TA.current === 'qp') paintLive(); }, 1000);
    refresh();
  }
  function refresh() {
    if (!S.id) return;
    TA.get('/api/quick-pass/status/' + encodeURIComponent(S.id), { background: true }).then(function (d) {
      S.skew = d.serverNow ? new Date(d.serverNow).getTime() - Date.now() : S.skew;
      S.st = d; S.rotLen = d.currentRotation > d.rotationCount && d.extraPass ? d.extraPass.seconds : d.rotationTimeSec;
      if (!d.active && S.phase === 'live') { S.phase = 'ended'; if (poll) { clearInterval(poll); poll = null; } }
      if (d.active && S.phase === 'ended') S.phase = 'live';
      render();
    }).catch(function (e) { if (e.status === 401 || e.status === 403) { S.err = e.message; stop(); render(); } });
  }
  function endNow(btn) {
    TA.busy(btn, function () { S.ending = true; return TA.post('/api/quick-pass/end/' + encodeURIComponent(S.id)).then(function () { S.phase = 'ended'; stop(); return TA.get('/api/quick-pass/status/' + encodeURIComponent(S.id)).then(function (d) { S.st = d; }); }); },
      function (e) { S.err = e.message; }).then(function () { S.ending = false; render(); });
  }
  function saveDraft(btn) {
    TA.busy(btn, function () { return TA.post('/api/quick-pass/save-draft/' + encodeURIComponent(S.id)).then(function () { S.msg = 'Draft saved at ' + TA.fmtTime(new Date()) + ' with ' + checkedIn().length + ' check-ins. The session keeps running.'; render(); }); }, function (e) { S.err = e.message; render(); });
  }
  function extra(btn, secs) {
    S.extraBusy = true; S.err = '';
    TA.busy(btn, function () { return TA.post('/api/quick-pass/extra/' + encodeURIComponent(S.id), { seconds: secs }).then(function (d) { S.msg = 'Extra pass open for ' + secs + ' seconds with a new code. This was your one extra pass.'; S.phase = 'live'; S.saved = false; begin(); }); },
      function (e) { S.err = e.message; }).then(function () { S.extraBusy = false; render(); });
  }

  /** Marks the review/save step uses: checked in (completed) = present; pending trust checks and the rest = absent until the teacher decides. */
  function preset() {
    var p = {}; records().forEach(function (r) { p[r.studentTrackId] = r.status === 'completed' ? 'present' : 'absent'; });
    S.roster.forEach(function (s) { if (!p[s.trackId]) p[s.trackId] = 'absent'; });
    return p;
  }
  function buildRows() { return L.buildRows(S.roster, { defaultStatus: 'absent', existing: preset(), entitlements: S.facts.entitlements, leaves: S.facts.leaves }); }
  function saveNow(btn) {
    var rows = buildRows(), st = L.saveState(rows, TA.topic, { topicRequired: true });
    if (!st.canSave) { S.err = st.reason; render(); return; }
    TA.busy(btn, function () { S.saving = true; render(); return TA.saveAttendance(rows, { quickPassSessionId: S.id }).then(function () { S.saved = true; S.savedAt = new Date().toISOString(); S.err = ''; S.msg = 'Attendance saved: ' + L.counts(rows).present + ' present, ' + L.counts(rows).a + ' absent.'; }); },
      function (e) { S.err = e.message; }).then(function () { S.saving = false; render(); });
  }

  // ── rendering ──
  function render() {
    if (!root || TA.current !== 'qp') return;
    var st = S.st, n = checkedIn().length, left = notYet().length, od = onDuty().length, total = S.roster.length;
    var chip = S.phase === 'pre' ? TA.chip('n', 'Not started') : S.phase === 'live' ? '<span class="chip a"><i style="width:8px;height:8px;border-radius:50%;background:#f59e0b;animation:ta-blink 1.4s infinite" aria-hidden="true"></i><span class="mt">Live · rotation ' + rotLabel().rot + ' of ' + rotLabel().rots + '</span></span>' : TA.chip('n', 'Session ended', 'check');
    var pw = total ? Math.round(n / total * 1000) / 10 : 0, ow = total ? Math.round(od / total * 1000) / 10 : 0;
    var html = TA.sessionHeader({ tag: 'qp', tagIcon: 'hashtag', tagText: 'Quick Pass', students: total || null, chips: chip }) + TA.errBox(S.err || S.loadErr) + TA.toastBar(S.msg) +
      '<div class="cnts" aria-live="polite"><div class="cn g"><b>' + n + '</b><span>Checked in</span></div><div class="cn"><b>' + left + '</b><span>Not yet</span></div><div class="cn"><b>' + od + '</b><span>On-duty · auto present</span></div>' +
      '<div class="cn"><b>' + total + '</b><span>Students</span><div class="pbar" aria-hidden="true"><i class="g" style="width:' + pw + '%"></i><i class="o" style="width:' + ow + '%"></i></div></div></div>' +
      '<div class="qp' + (S.big ? ' big' : '') + '" id="qp-main">' + main() + feed(n, left) + '</div>' +
      (S.phase === 'live' ? '<div class="sbar"><span class="dot" aria-hidden="true"></span><div><b>Session running · ' + n + ' of ' + total + ' checked in</b><small>Ending it marks everyone who hasn’t checked in as absent. You still review and save.</small></div><span class="sp">' +
        '<button class="bt" type="button" data-ta="draft">' + TA.icon('save', 15) + ' Save draft</button><button class="bt dg" type="button" data-ta="end"' + (S.ending ? ' disabled' : '') + '>' + TA.icon('square', 15) + ' End session &amp; apply</button></span></div>' : '');
    root.innerHTML = html;
  }
  /** Re-paint just the ticking parts so the timer never steals focus or flickers. */
  function paintLive() {
    var ring = document.getElementById('qp-ring'); if (!ring) return;
    var r = remaining(); ring.style.setProperty('--p', L.ringPct(r, S.rotLen)); var sp = ring.querySelector('span'); if (sp) sp.textContent = r;
  }

  function main() {
    if (S.phase === 'pre') {
      return '<section class="code" aria-label="Start Quick Pass"><div class="row"><small>Quick Pass</small></div><h3 class="rdy">Ready when you are</h3>' +
        '<p>Starting shows a 12-character code for <b>' + TA.policy.rotationCount + ' rotation' + (TA.policy.rotationCount === 1 ? '' : 's') + ' of ' + TA.policy.rotationTimeSec + ' seconds</b>. Students who enter it in time are marked present. The code stays hidden until you start.</p>' +
        '<div class="row"><span class="kc">' + TA.policy.rotationCount + ' rotations · ' + TA.policy.rotationTimeSec + ' s each</span><span class="kc">One extra pass after the last rotation · 20, 30 or 45 s</span></div>' +
        '<button class="bt start" type="button" data-ta="start"' + (S.starting || S.loading ? ' disabled' : '') + '>' + (S.starting ? '<span class="ta-spin" aria-hidden="true"></span> Starting…' : TA.icon('play', 16) + ' Start Pass') + '</button></section>';
    }
    var st = S.st || {}, rl = rotLabel();
    if (S.phase === 'live') {
      var g = L.group4(st.currentCode), r = remaining(), dots = '';
      for (var k = 1; k <= rl.rots; k++) dots += '<i class="' + (k < rl.rot ? 'dn' : k === rl.rot ? 'on' : '') + (k > st.rotationCount ? ' x' : '') + '"></i>';
      return '<section class="code" aria-label="Quick Pass code"><div class="row"><small>Quick Pass code' + (S.roomHallNo ? ' · Room ' + esc(S.roomHallNo) : '') + '</small><span class="sp"><button class="bt sm" type="button" data-ta="showboard"' + (S.boardBusy ? ' disabled' : '') + '>' + TA.icon('monitor', 14) + ' ' + (S.boardBusy ? 'Sending…' : S.onBoard ? 'Shown on board' : 'Show on board') + '</button>' +
        '<button class="bt sm" type="button" data-ta="copy">' + TA.icon('copy', 14) + ' Copy</button>' +
        '<button class="bt sm" type="button" aria-pressed="' + S.big + '" data-ta="big">' + TA.icon('maximize', 14) + ' ' + (S.big ? 'Exit projector' : 'Projector view') + '</button></span></div>' +
        '<div class="val" aria-live="polite">' + g.map(function (v) { return '<span>' + esc(v) + '</span>'; }).join('') + '</div>' +
        '<div class="row"><div class="ring" id="qp-ring" style="--p:' + L.ringPct(r, S.rotLen) + '"><span>' + r + '</span><small>sec</small></div><div><p><b>Rotation ' + rl.rot + ' of ' + rl.rots + (rl.extra ? ' · extra pass' : '') + '.</b> The code changes when the timer runs out, so a code shared outside the room stops working.</p><div class="dots" style="margin-top:10px" aria-hidden="true">' + dots + '</div></div></div>' +
        (rl.extra ? '<div class="xp"><span class="xdone">' + TA.icon('check', 14) + ' Extra pass · ' + esc(st.extraPass.seconds) + ' s · this is the only one</span></div>' : '') +
        '<p>Students enter this code in the <b>Muster</b> app. Spaces don’t matter.</p></section>';
    }
    // ended
    var n = checkedIn().length, rows = buildRows(), c = L.counts(rows), pend = records().filter(function (r) { return r.status === 'pending'; }).length;
    var canExtra = !!st.canOfferExtra && !S.saved;
    var topicBox = TA.topic ? '' : '<div style="margin:12px 0"><label class="lb2" for="qp-topic">Topic covered <span style="margin-left:6px;padding:1px 8px;border-radius:99px;background:#fdecec;color:#b42318;font-size:10px">Required to save</span></label><input id="qp-topic" class="fi" placeholder="e.g. Normalization, 1NF to BCNF" data-ta-input="topic" autocomplete="off"></div>';
    return '<section class="endc" aria-label="Session summary"><span class="mtag qp">' + TA.icon('hashtag', 14) + '<span class="mt">Session ended</span></span><h3>' + n + ' checked in · ' + notYet().length + ' didn’t</h3>' +
      '<p>Students who didn’t enter the code are marked absent. Check them in roll call before you save, in case anyone had phone trouble.' + (pend ? ' ' + pend + ' check-in' + (pend === 1 ? ' is' : 's are') + ' waiting for your trust check and count as absent until you confirm them in roll call.' : '') + '</p>' +
      '<div class="nums"><div><b style="color:#1b5e20">' + c.present + '</b><span>Present (incl. ' + onDuty().length + ' on OD)</span></div><div><b style="color:#b42318">' + c.a + '</b><span>Absent</span></div></div>' +
      (canExtra ? '<div class="xp2"><div><b>Rotation ' + st.rotationCount + ' is complete. Need more time?</b>Add one extra pass for latecomers. It opens a new code once, then closes for good.</div><span class="xps">' + [20, 30, 45].map(function (s) { return '<button class="bt sm" type="button" data-ta="extra" data-s="' + s + '"' + (S.extraBusy ? ' disabled' : '') + '>+ ' + s + ' s</button>'; }).join('') + '</span></div>' : '') +
      (st.extraPass && st.extraPass.used ? '<span class="chip n">' + TA.icon('check', 14) + '<span class="mt">Extra pass of ' + esc(st.extraPass.seconds) + ' s used</span></span>' : '') + topicBox +
      '<div class="ta-rw" style="margin-top:10px"><button class="bt" type="button" data-ta="review">' + TA.icon('list', 15) + ' Review in roll call</button>' +
      '<button class="bt pri" type="button" data-ta="save"' + (S.saved || S.saving ? ' disabled' : '') + '>' + (S.saving ? '<span class="ta-spin" aria-hidden="true"></span> Saving…' : TA.icon('save', 15) + ' ' + (S.saved ? 'Saved ' + esc(TA.fmtTime(S.savedAt)) : 'Save attendance')) + '</button>' + (S.saved ? '<button class="bt" type="button" data-ta="back">Done</button>' : '') + '</div></section>';
  }

  function feed(n, left) {
    var inList = records().slice().sort(function (a, b) { return new Date(b.markedAt) - new Date(a.markedAt); }).slice(0, 14);
    var body;
    if (S.tab === 'in') {
      body = !inList.length ? '<p class="emp2">No check-ins yet. ' + (S.phase === 'pre' ? 'Start the pass to show the code.' : 'Waiting for students to enter the code.') + '</p>' :
        '<div class="fh" aria-hidden="true"><span>No.</span><span>Student</span><span>Trust</span><span style="text-align:right">Time</span></div><ul class="feed">' + inList.map(function (r) {
          var sc = L.trustOf(r), low = L.isLowTrust(sc), t = TA.fmtTime(r.markedAt);
          return '<li class="' + (low ? 'low' : '') + '" aria-label="' + esc(r.studentName + ', trust ' + (sc == null ? 'unknown' : sc + ' out of 100') + (low ? ', low' : '') + ', checked in at ' + t) + '"><span class="no">' + esc(String(r.regNo || '').slice(-3)) + '</span><span><b>' + esc(r.studentName) + '</b><small>' + esc(r.regNo) + (r.status === 'pending' ? ' · needs your check' : '') + '</small></span><span class="trs">' + (sc == null ? '–' : sc + '<span>/100</span>') + '</span><span class="ft">' + esc(t) + '</span></li>'; }).join('') +
        '</ul><p style="margin:10px 0 0;font-size:11.5px;color:var(--tmu)">Rows in red have a trust score below 50. Check that the student is really in the room.</p>';
    } else {
      body = !left ? '<p class="emp2">Everyone is accounted for.</p>' : '<div class="nlist">' + notYet().map(function (s) { var rg = String(s.registerNo || ''); return '<span><b>' + esc(rg.slice(-3)) + '</b>' + esc(s.fullName || s.name) + '</span>'; }).join('') + '</div>';
    }
    return '<section class="card" aria-labelledby="feed-h"><div class="ch"><span class="ti2">' + TA.icon('users', 20) + '</span><div><h3 id="feed-h">Live check-ins</h3><p>Updates every 3 seconds</p></div></div>' +
      '<div class="seg" role="group" aria-label="Show" style="margin-bottom:12px"><button type="button" aria-pressed="' + (S.tab === 'in') + '" data-ta="tab" data-t="in">Checked in ' + n + '</button><button type="button" aria-pressed="' + (S.tab === 'not') + '" data-ta="tab" data-t="not">Not yet ' + left + '</button></div>' + body + '</section>';
  }

  var handlers = {
    back: function () { TA.back(); },
    start: function (el) { start(el); },
    end: function (el) { endNow(el); },
    draft: function (el) { saveDraft(el); },
    extra: function (el) { extra(el, +el.getAttribute('data-s')); },
    tab: function (el) { S.tab = el.getAttribute('data-t'); render(); },
    topic: function (el) { TA.topic = el.value; },
    copy: function () { var code = (S.st && S.st.currentCode) || ''; (navigator.clipboard ? navigator.clipboard.writeText(code) : Promise.reject()).then(function () { S.msg = 'Code ' + code + ' copied.'; render(); }).catch(function () { S.msg = 'Could not copy. Select the code and copy it.'; render(); }); },
    showboard: function (el) {
      if (!S.id || S.phase !== 'live') return;
      S.err = ''; S.boardBusy = true; render();
      TA.busy(el, function () {
        return TA.post('/api/timetable/boards/show-session', { sessionType: 'quickpass', sessionId: S.id, roomId: S.roomId || undefined }).then(function (d) {
          S.onBoard = true;
          if (d.roomId) S.roomId = String(d.roomId);
          if (d.roomHallNo) S.roomHallNo = d.roomHallNo;
          S.msg = d.message || 'Quick Pass shown on the room Smart Board.';
        });
      }, function (e) { S.err = e.message || 'Could not display Quick Pass on Smart Board.'; }).then(function () { S.boardBusy = false; render(); });
    },
    big: function () { S.big = !S.big; render(); var el = document.getElementById('qp-main'); if (S.big && el && el.requestFullscreen) { el.requestFullscreen().catch(function () {}); } else if (!S.big && document.fullscreenElement) { try { document.exitFullscreen(); } catch (e) {} } },
    review: function () { TA.rollcall.open({ preset: preset(), extra: { quickPassSessionId: S.id }, method: 'Quick Pass' }); },
    save: function (el) { saveNow(el); }
  };

  TA.quickpass = { open: open };
})();
