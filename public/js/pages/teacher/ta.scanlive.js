/**
 * public/js/pages/teacher/ta.scanlive.js
 * Scan Live (rotating QR): live QR with window countdown and recent scans, then Review & finalize.
 * Endpoints: POST /api/live-session/start (qr) | GET /status/:id | POST /end/:id | POST /extra/:id,
 *            GET /api/qr-attendance/qr-data/:id | /participation/:trackId | POST /save-draft/:id | /log-loaded,
 *            POST /api/trust/verify, POST /api/attendance (scanLiveSessionId).
 */
(function () {
  'use strict';
  var TA = window.TeacherTA, L = TA.L, esc = TA.esc;
  var root = null, S = null, poll = null, tick = null;

  function fresh() {
    return { phase: 'pre', starting: false, ending: false, saving: false, extraBusy: false, boardBusy: false, onBoard: false, roomId: '', roomHallNo: '', err: '', msg: '', id: '', trackId: '', qr: null, parts: [], skew: 0, tab: 'live', classTab: 'all', f: 'need',
      big: false, roster: [], byClass: {}, facts: { entitlements: {}, leaves: {} }, loading: true, loadErr: '', saved: false, savedAt: null, savedByClass: {}, queued: false, fin: {}, verifying: {}, qrToken: '', status: null };
  }

  function open() {
    root = TA.root('sl'); TA.delegate(root, handlers);
    S = fresh(); TA.view('sl'); TA.onLeave('sl', stop);
    render();
    Promise.all([TA.combinedRoster(TA.sel), TA.combinedDayFacts(TA.sel)]).then(function (r) {
      S.roster = r[0].all; S.byClass = r[0].byClass; S.facts = r[1]; S.loading = false; render();
    }).catch(function (e) { S.loading = false; S.loadErr = e.message || 'Could not load the class list.'; render(); });
  }
  function stop() { if (poll) clearInterval(poll); if (tick) clearInterval(tick); poll = tick = null; if (document.fullscreenElement) { try { document.exitFullscreen(); } catch (e) {} } }

  // ── derived ──
  function visibleRoster() {
    if (S.classTab === 'all') return S.roster;
    return S.byClass[S.classTab] || S.roster.filter(function (s) { return String(s._classId) === String(S.classTab); });
  }
  function classOfTrack(trackId) {
    var st = S.roster.find(function (s) { return s.trackId === trackId || String(s._id) === String(trackId); });
    return st ? (st._className || '') : '';
  }
  function visibleParts() {
    if (S.classTab === 'all') return S.parts;
    var allow = {}; visibleRoster().forEach(function (s) { allow[s.trackId || String(s._id)] = 1; });
    return S.parts.filter(function (p) { return allow[p.studentTrackId] || String(p.classId || '') === String(S.classTab); });
  }
  function classTabMeta() {
    var meta = {};
    var map = byTrack();
    TA.classesOf(TA.sel).forEach(function (c) {
      var list = S.byClass[c.classId] || [];
      var ok = 0;
      list.forEach(function (s) {
        var id = s.trackId || String(s._id), p = map[id];
        if (p && !(p.status === 'pending' && !tv(p).result) && tv(p).result !== 'absent') ok++;
      });
      meta[c.classId] = {
        count: list.length,
        saved: !!S.savedByClass[c.classId],
        suffix: S.savedByClass[c.classId] ? 'Saved' : (ok + ' verified')
      };
    });
    return meta;
  }
  var byTrack = function () { var m = {}; S.parts.forEach(function (p) { m[p.studentTrackId] = p; }); return m; };
  var tv = function (p) { return p && p.security && p.security.teacherVerification ? p.security.teacherVerification : {}; };
  function kindOf(s) {
    var id = s.trackId || String(s._id), e = S.facts.entitlements[id];
    if (e && e.locked && e.reason === 'od') return 'od';
    var p = byTrack()[id]; if (!p) return 'ns';
    if (p.status === 'pending' && !tv(p).result) return 'pd';
    if (tv(p).result === 'absent') return 'rej';
    return p.qrWindowType === 'grace' ? 'gr' : 'ok';
  }
  function counts(list) {
    var c = { ok: 0, need: 0, ns: 0 };
    (list || visibleRoster()).forEach(function (s) { var k = kindOf(s); if (k === 'ok' || k === 'gr') c.ok++; else if (k === 'pd') c.need++; else if (k === 'ns' || k === 'rej') c.ns++; });
    return c;
  }
  function finalMark(s) {
    var id = s.trackId || String(s._id); if (S.fin[id]) return S.fin[id];
    var k = kindOf(s); return (k === 'ok' || k === 'gr' || k === 'od') ? 'present' : 'absent';
  }
  function rowsForSave(list) {
    var rList = list || S.roster;
    var ex = {}; rList.forEach(function (s) { ex[s.trackId || String(s._id)] = finalMark(s); });
    return L.buildRows(rList, { defaultStatus: 'absent', existing: ex, entitlements: S.facts.entitlements, leaves: S.facts.leaves });
  }

  // ── actions ──
  function start(btn) {
    var s = TA.sel; S.err = '';
    TA.busy(btn, function () {
      S.starting = true; render();
      return TA.post('/api/live-session/start', Object.assign({ classId: s.classId, subjectId: s.subjectId, date: s.date, attendanceMode: 'qr', periodNumber: s.periodNumbers[0], periodNumbers: s.periodNumbers, roomId: s.roomId || undefined, topic: TA.topic || '' }, TA.combinedStartPayload(s))).then(function (d) {
        S.id = String(d._id); S.trackId = d.trackId; S.phase = 'live';
        S.roomId = d.roomId ? String(d.roomId) : (s.roomId || '');
        S.roomHallNo = d.roomHallNo || s.room || '';
        begin();
      });
    }, function (e) { S.err = e.message; }).then(function () { S.starting = false; render(); });
  }
  function begin() {
    stop(); poll = setInterval(refresh, TA.every(3000)); tick = setInterval(function () { if (TA.current === 'sl') paintClock(); }, 1000); refresh();
  }
  function refresh() {
    if (!S.id) return Promise.resolve();
    var calls = [TA.get('/api/qr-attendance/participation/' + encodeURIComponent(S.trackId), { background: true }).catch(function () { return null; })];
    if (S.phase === 'live') calls.push(TA.get('/api/qr-attendance/qr-data/' + encodeURIComponent(S.id), { background: true }).catch(function (e) { return { error: e.message }; }));
    calls.push(TA.get('/api/live-session/status/' + encodeURIComponent(S.id), { background: true }).catch(function () { return null; }));
    return Promise.all(calls).then(function (r) {
      var part = r[0], qr = S.phase === 'live' ? r[1] : null, status = r[r.length - 1];
      if (part) S.parts = part.records || [];
      if (status) S.status = status;
      if (qr) {
        if (qr.serverNow) S.skew = new Date(qr.serverNow).getTime() - Date.now();
        if (qr.active === false) { S.phase = 'ended'; S.tab = 'rev'; S.f = 'need'; stop(); poll = setInterval(refresh, TA.every(5000)); }
        else if (qr.active) { qr._at = Date.now(); S.qr = qr; }
      }
      // After the end only a late mark changes anything; do not paint over the topic box while it is typed in
      var ae = document.activeElement;
      if (S.phase === 'ended' && ae && root && root.contains(ae) && ae.tagName === 'INPUT') return;
      render();
    });
  }
  /** The server sends all coming codes in advance, so the QR keeps turning on time when an answer is late or lost. */
  function turnQr() {
    var q = S.qr; if (S.phase !== 'live' || !q || !q.ahead || !q.ahead.length) return;
    var passed = Date.now() - q._at; if (q.ahead[0].startsInMs > passed) return;
    var next = q.ahead[0], endsIn = q.endsInMs - next.startsInMs;
    S.qr = Object.assign({}, q, { qrTrackId: next.qrTrackId, qrUrl: next.qrUrl, currentRotation: Math.min(q.totalRotations, q.currentRotation + 1), expiresInMs: Math.min(q.intervalSec * 1000, endsIn), endsInMs: endsIn, _at: q._at + next.startsInMs,
      ahead: q.ahead.slice(1).map(function (w) { return Object.assign({}, w, { startsInMs: w.startsInMs - next.startsInMs }); }) });
    render();
  }
  /** Draw the QR once per token (and size). The rendered node is kept and re-attached after each re-render, so polling never re-fetches it. */
  function mountQr(qr) {
    var el = document.getElementById('sl-qr'); if (!el || !qr.qrUrl) return;
    var size = S.big ? 420 : 300;
    if (S.qrNode && S.qrToken === qr.qrTrackId && S.qrSize === size) { if (S.qrNode.parentNode !== el) { el.textContent = ''; el.appendChild(S.qrNode); } return; }
    var first = S.qrToken !== qr.qrTrackId, node = document.createElement('div');
    S.qrNode = node; S.qrToken = qr.qrTrackId; S.qrSize = size;
    el.textContent = ''; el.appendChild(node);
    var link = (window.location.origin || '') + qr.qrUrl;
    drawQr(node, link, size, function (info) {
      if (!first) return;
      TA.post('/api/qr-attendance/log-loaded', { sessionTrackId: qr.sessionTrackId || S.trackId, qrTrackId: qr.qrTrackId, loadedAt: ((info && info.loadedAt) || new Date()).toISOString(), intervalSec: qr.intervalSec }, { background: true }).catch(function () {});
    });
  }
  /** Drawn on this device, so it costs no request. The server's picture stays as the fallback. */
  function drawQr(node, link, size, done) {
    try { node.innerHTML = window.MusterQr.svg(link, { level: 'M', size: size }); done({ loadedAt: new Date() }); }
    catch (e) { if (window.renderQrToCanvas) window.renderQrToCanvas(node, link, size, done); }
  }
  function endNow(btn) {
    TA.busy(btn, function () {
      S.ending = true; render();
      return TA.post('/api/live-session/end/' + encodeURIComponent(S.id)).then(function () { S.phase = 'ended'; S.tab = 'rev'; S.f = 'need'; S.msg = 'Scanning closed. Check the flagged scans, then save.'; stop(); poll = setInterval(refresh, TA.every(8000)); return refresh(); });
    }, function (e) { S.err = e.message; }).then(function () { S.ending = false; render(); });
  }
  function saveDraft(btn) {
    TA.busy(btn, function () { return TA.post('/api/qr-attendance/save-draft/' + encodeURIComponent(S.trackId)).then(function () { S.msg = 'Draft saved at ' + TA.fmtTime(new Date()) + '. Scanning continues.'; render(); }); }, function (e) { S.err = e.message; render(); });
  }
  function extra(btn, secs) {
    S.err = ''; S.extraBusy = true;
    TA.busy(btn, function () {
      return TA.post('/api/live-session/extra/' + encodeURIComponent(S.id), { seconds: secs }).then(function () {
        S.msg = 'Extra pass open for ' + secs + ' seconds with a new QR. This was your one extra pass.'; S.phase = 'live'; S.tab = 'live'; S.qrToken = ''; S.qrNode = null; S.saved = false; begin();
      });
    }, function (e) { S.err = e.message; }).then(function () { S.extraBusy = false; render(); });
  }
  function decide(el, result) {
    var sid = el.getAttribute('data-sid'), id = el.getAttribute('data-id'); S.verifying[id] = true; render();
    TA.post('/api/trust/verify', { sessionTrackId: S.trackId, studentId: sid, result: result }).then(function (d) {
      S.fin[id] = result; S.msg = (d && d.message) || (result === 'present' ? 'Confirmed in class.' : 'Marked not in class. Their scan is rejected.'); return refresh();
    }).catch(function (e) { S.err = e.message; }).then(function () { delete S.verifying[id]; render(); });
  }
  function saveNow(btn) {
    var isComb = TA.isCombined(TA.sel), onlyClassId = (isComb && S.classTab !== 'all') ? S.classTab : null;
    var targetList = onlyClassId ? visibleRoster() : S.roster;
    var c = counts(targetList); if (c.need > 0) { S.err = c.need + ' scan' + (c.need === 1 ? ' needs' : 's need') + ' your check before saving.'; render(); return; }
    var rows = rowsForSave(targetList), st = L.saveState(rows, TA.topic, { topicRequired: !!(TA.policy && TA.policy.remarkRequired) });
    if (!st.canSave) { S.err = st.reason; render(); return; }
    TA.busy(btn, function () {
      S.saving = true; render();
      var saveP = isComb
        ? TA.saveAttendanceCombined(rowsForSave(S.roster), { scanLiveSessionId: S.trackId }, onlyClassId, onlyClassId ? null : S.savedByClass)
        : TA.saveAttendance(rows, { scanLiveSessionId: S.trackId }).then(function (d) {
            var c0 = TA.classesOf(TA.sel)[0];
            return { saved: [{ classId: c0.classId, className: c0.className, queued: !!(d && d.queued) }], queued: d && d.queued ? [c0.classId] : [], failed: [] };
          });
      return saveP.then(function (res) {
        (res.saved || []).forEach(function (item) { S.savedByClass[item.classId] = true; });
        var allDone = TA.classesOf(TA.sel).every(function (cls) { return !!S.savedByClass[cls.classId]; });
        if (res.failed && res.failed.length) {
          S.err = res.failed.map(function (f) { return f.className + ': ' + f.error; }).join(' | ');
          return;
        }
        if (allDone) { S.saved = true; S.queued = (res.queued || []).length === TA.classesOf(TA.sel).length; }
        S.savedAt = new Date().toISOString(); S.err = '';
        var cc = L.counts(rows);
        S.msg = onlyClassId
          ? 'Saved ' + (res.saved[0] ? res.saved[0].className : 'class') + ': ' + cc.present + ' present, ' + cc.a + ' absent.'
          : (S.queued ? 'No network. The sheet is kept on this device and is sent by itself.' : 'Attendance saved: ' + cc.present + ' present, ' + cc.a + ' absent.');
      });
    }, function (e) { S.err = e.message; }).then(function () { S.saving = false; render(); });
  }

  // ── rendering ──
  function windowSecs() { return S.qr ? Math.max(0, Math.round((S.qr.expiresInMs - (Date.now() - (S.qr._at || Date.now()))) / 1000)) : 0; }
  function paintClock() {
    turnQr();
    var el = document.getElementById('sl-wsecs'), bar = document.getElementById('sl-wbar'); if (!S.qr || !el) return;
    var left = Math.max(0, Math.round((S.qr.expiresInMs - (Date.now() - S.qr._at)) / 1000)); el.textContent = left + 's';
    if (bar) bar.style.width = L.ringPct(left, S.qr.intervalSec) + '%';
  }
  function render() {
    if (!root || TA.current !== 'sl') return;
    if (S.qr && !S.qr._at) S.qr._at = Date.now();
    var vRoster = visibleRoster();
    var c = counts(vRoster), total = vRoster.length, od = vRoster.filter(function (s) { return kindOf(s) === 'od'; }).length;
    var rot = S.qr ? S.qr.currentRotation : 1, rots = S.qr ? S.qr.totalRotations : TA.policy.rotationCount;
    var chip = S.queued ? TA.chip('a', 'Waiting for network', 'clock') : S.saved ? TA.chip('g', 'Saved ' + TA.fmtTime(S.savedAt), 'check') : S.phase === 'ended' ? TA.chip('n', 'Scanning closed', 'check') : S.phase === 'live' ? '<span class="chip i"><i style="width:8px;height:8px;border-radius:50%;background:#4f46e5;animation:ta-blink 1.4s infinite" aria-hidden="true"></i><span class="mt">Live · rotation ' + rot + ' of ' + rots + '</span></span>' : TA.chip('n', 'Not started');
    var html = TA.sessionHeader({ tag: 'sl', tagIcon: 'camera', tagText: 'Scan Live', students: S.roster.length || null, chips: chip }) + TA.classTabsHtml(TA.sel, S.classTab, classTabMeta(), Boolean(S.saving)) + TA.errBox(S.err || S.loadErr) + TA.toastBar(S.msg) +
      '<div class="cnts" aria-live="polite"><div class="cn g"><b>' + c.ok + '</b><span>Verified</span></div><div class="cn" style="border-color:#fcd38d"><b style="color:#92400e">' + c.need + '</b><span>Need your check</span></div><div class="cn r"><b>' + c.ns + '</b><span>Not scanned</span></div>' +
      '<div class="cn"><b>' + total + '</b><span>' + (S.classTab === 'all' ? 'Students' : 'In this class') + ' · ' + od + ' on OD</span><div class="pbar" aria-hidden="true"><i class="g" style="width:' + (total ? Math.round(c.ok / total * 1000) / 10 : 0) + '%"></i><i class="o" style="width:' + (total ? Math.round(od / total * 1000) / 10 : 0) + '%"></i></div></div></div>';
    if (S.phase !== 'pre') html += '<div class="tabs" role="tablist"><button type="button" role="tab" aria-selected="' + (S.tab === 'live') + '" data-ta="tab" data-t="live">' + TA.icon('camera', 16) + ' Live QR</button><button type="button" role="tab" aria-selected="' + (S.tab === 'rev') + '" data-ta="tab" data-t="rev">' + TA.icon('clipboard-list', 16) + ' Review &amp; finalize ' + (c.need ? '<em>' + c.need + '</em>' : '') + '</button></div>';
    html += (S.phase === 'pre' || S.tab === 'live') ? live(c) : review(c);
    html += bar(c);
    root.innerHTML = html;
    if (S.phase === 'live' && S.tab === 'live' && S.qr) mountQr(S.qr);
  }

  function live(c) {
    var q = S.qr, st = S.status;
    var qrBlock;
    if (S.phase === 'pre') qrBlock = '<div style="padding:30px 0"><h3 class="rdy" style="margin:0 0 8px">Ready when you are</h3><p>Starting shows a rotating QR for <b>' + TA.policy.rotationCount + ' rotation' + (TA.policy.rotationCount === 1 ? '' : 's') + ' of ' + TA.policy.qrIntervalSec + ' seconds</b>. Students scan it in the Muster app and their device trust is checked. One extra pass of 20, 30 or 45 s is available after the last rotation.</p><button class="bt pri" type="button" data-ta="start"' + (S.starting || S.loading ? ' disabled' : '') + '>' + (S.starting ? '<span class="ta-spin" aria-hidden="true"></span> Starting…' : TA.icon('play', 16) + ' Start Scan Live') + '</button></div>';
    else if (S.phase === 'live') {
      var left = q ? Math.max(0, Math.round((q.expiresInMs - (Date.now() - (q._at || Date.now()))) / 1000)) : 0;
      var extraRun = q && q.extraPass && q.extraPass.used;
      qrBlock = '<div class="qr real" id="sl-qr" role="img" aria-label="QR code for window ' + esc(q ? q.qrTrackId : '') + '">' + (q ? '' : '<div class="ui-skeleton" style="width:220px;height:220px;border-radius:16px;" aria-hidden="true"></div>') + '</div>' +
        '<div class="win"><div class="row"><span>QR window <b>' + esc(q ? q.qrTrackId : '') + '</b></span><span><span id="sl-wsecs">' + left + 's</span>' + (extraRun ? ' · extra pass ' + esc(q.extraPass.remainingSec) + 's left' : '') + '</span></div><div class="bar"><i id="sl-wbar" style="width:' + (q ? L.ringPct(left, q.intervalSec) : 0) + '%"></i></div></div>' +
        (extraRun ? '<div class="xp3"><span class="xdone">' + TA.icon('check', 14) + ' Extra pass · ' + esc(q.extraPass.seconds) + ' s · this is the only one</span></div>' : '') +
        '<p>A new QR appears every ' + esc(q ? q.intervalSec : TA.policy.qrIntervalSec) + ' seconds, so photos of the code stop working. Students scan it in the Muster app, and their device trust is checked.</p>';
    } else {
      var can = st && st.canOfferExtra && !S.saved;
      qrBlock = '<p style="padding:40px 0 10px"><b>Scanning is closed.</b><br>Review flagged scans and save.</p>' +
        (can ? '<div class="xp3"><div><b>Rotation ' + esc(st.rotationCount) + ' is complete. Need more time?</b><br>Add one extra pass for latecomers. It opens a new QR once, then closes for good.</div><span class="xps" style="margin-left:auto">' + [20, 30, 45].map(function (s) { return '<button class="bt sm" type="button" data-ta="extra" data-s="' + s + '"' + (S.extraBusy ? ' disabled' : '') + '>+ ' + s + ' s</button>'; }).join('') + '</span></div>' : '') +
        (st && st.extraPass && st.extraPass.used ? '<span class="chip n">' + TA.icon('check', 14) + '<span class="mt">Extra pass of ' + esc(st.extraPass.seconds) + ' s used</span></span>' : '');
    }
    var showCls = TA.isCombined(TA.sel) && S.classTab === 'all';
    var recent = visibleParts().slice().sort(function (a, b) { return new Date(b.markedAt) - new Date(a.markedAt); }).slice(0, 9);
    return '<div class="sl' + (S.big ? ' big' : '') + '" id="sl-main"><section class="qrc" aria-label="Rotating QR code"><div class="hd2"><span class="mtag sl">' + TA.icon('camera', 14) + '<span class="mt">' + (S.phase === 'live' ? 'Rotation ' + (q ? q.currentRotation : 1) + ' of ' + (q ? q.totalRotations : TA.policy.rotationCount) + (q && q.extraPass && q.extraPass.used ? ' · extra' : '') + (S.roomHallNo ? ' · Room ' + esc(S.roomHallNo) : '') : S.phase === 'pre' ? 'Not started' : 'Scanning closed') + '</span></span>' +
      (S.phase === 'live' ? '<span class="sp"><button class="bt sm" type="button" data-ta="showboard"' + (S.boardBusy ? ' disabled' : '') + '>' + TA.icon('monitor', 14) + ' ' + (S.boardBusy ? 'Sending…' : S.onBoard ? 'Shown on board' : 'Show on board') + '</button><button class="bt sm" type="button" aria-pressed="' + S.big + '" data-ta="big">' + TA.icon('maximize', 14) + ' ' + (S.big ? 'Exit projector' : 'Projector view') + '</button></span>' : '') + '</div>' + qrBlock + '</section>' +
      '<section class="card" aria-labelledby="rs-h"><div class="ch"><span class="ti2" style="background:#e0e7ff;color:#3730a3">' + TA.icon('camera', 20) + '</span><div><h3 id="rs-h">Recent scans</h3><p>Newest first · updates by itself</p></div></div>' +
      (!recent.length ? '<p class="emp2">No scans yet.</p>' : '<div class="fh" aria-hidden="true"><span>No.</span><span>Student</span><span>Trust</span><span style="text-align:right">Time</span></div><ul class="recent">' + recent.map(function (p) {
        var sc = L.trustOf(p), low = L.isLowTrust(sc), lt = p.status === 'pending' && !tv(p).result ? 'Needs your check' : p.qrWindowType === 'grace' ? 'Verified · grace' : 'Verified', lc = p.status === 'pending' && !tv(p).result ? 'pd' : p.qrWindowType === 'grace' ? 'gr' : 'ok';
        var cLabel = showCls ? (p.className || classOfTrack(p.studentTrackId)) : '';
        return '<li class="' + (low ? 'low' : '') + '" aria-label="' + esc(p.studentName + (cLabel ? ', ' + cLabel : '') + ', ' + lt + ', trust ' + (sc == null ? 'unknown' : sc + ' out of 100') + ', scanned ' + TA.fmtTime(p.markedAt)) + '"><span class="no">' + esc(String(p.regNo || '').slice(-3)) + '</span><span><b>' + esc(p.studentName) + (cLabel ? TA.classTag(cLabel) : '') + '</b><span class="stx ' + lc + '">' + esc(lt) + '</span></span><span class="trs">' + (sc == null ? '–' : sc + '<span>/100</span>') + '</span><span class="ft">' + esc(TA.fmtTime(p.markedAt)) + '</span></li>'; }).join('') + '</ul>') +
      '<p style="margin:10px 0 0;font-size:11.5px;color:var(--tmu)">Rows in red have a trust score below 50. They wait for your check in Review &amp; finalize.</p></section></div>';
  }

  function review(c) {
    var map = byTrack(), vRoster = visibleRoster(), total = vRoster.length, showCls = TA.isCombined(TA.sel) && S.classTab === 'all';
    var breakdown = '';
    if (TA.isCombined(TA.sel)) {
      breakdown = '<div class="comb-breakdown" style="margin-bottom:12px">' + TA.classesOf(TA.sel).map(function (cls) {
        var list = S.byClass[cls.classId] || [], clsC = counts(list);
        return '<span class="cb-item' + (S.savedByClass[cls.classId] ? ' saved' : '') + '">' + esc(cls.className) + ': ' + clsC.ok + '/' + list.length + ' verified' + (clsC.need ? ' · ' + clsC.need + ' pending' : '') + (S.savedByClass[cls.classId] ? ' · Saved' : '') + '</span>';
      }).join('') + '</div>';
    }
    var rows = vRoster.map(function (s) {
      var id = s.trackId || String(s._id), p = map[id], k = kindOf(s), sec = (p && p.security) || {}, v = tv(p), reg = String(s.registerNo || s.regNo || '');
      var lt = { ok: 'Verified', gr: 'Verified · grace', pd: 'Pending', ns: 'Not scanned', od: 'On-duty', rej: 'Rejected' }[k];
      var why = k === 'pd' ? (Array.isArray(sec.riskReasons) && sec.riskReasons.length ? sec.riskReasons[0] : 'Flagged for a trust check') : k === 'gr' ? 'Scanned within the grace period after the QR changed' : k === 'od' ? 'Approved on-duty' : '';
      return { id: id, sid: String(s._id), classId: String(s._classId || ''), className: s._className || '', name: s.fullName || s.name || '', no: reg.slice(-3), k: k, lt: lt, why: why, p: p, sec: sec, v: v, mark: finalMark(s) };
    }).filter(function (r) { var f = S.f; return f === 'all' || (f === 'need' && r.k === 'pd') || (f === 'ns' && (r.k === 'ns' || r.k === 'rej')) || (f === 'ok' && (r.k === 'ok' || r.k === 'gr' || r.k === 'od')); });
    var FL = [['need', 'Need your check ' + c.need], ['ns', 'Not scanned ' + c.ns], ['ok', 'Verified ' + c.ok], ['all', 'All ' + total]];
    return '<section aria-label="Review scans">' + breakdown + '<div class="tb"><div class="seg" role="group" aria-label="Show">' + FL.map(function (f) { return '<button type="button" aria-pressed="' + (S.f === f[0]) + '" data-ta="filter" data-f="' + f[0] + '">' + esc(f[1]) + '</button>'; }).join('') + '</div>' +
      '<span style="margin-left:auto;font-size:12px;color:var(--tmu)">Pending scans count as absent until you confirm the student is in class.</span></div>' +
      '<div class="rv"><div class="rh" aria-hidden="true"><span>Student</span><span>Scan</span><span>Device trust</span><span>Scanned</span><span>Your check</span><span>Final</span></div>' +
      (rows.length ? rows.map(function (r) {
        var sc = L.trustOf(r.p), ask = r.k === 'pd', locked = r.k === 'od' || S.saved || !!S.savedByClass[r.classId], busy = !!S.verifying[r.id];
        return '<div class="rr ' + (ask ? 'need' : '') + '"><div><span class="no">' + esc(r.no) + '</span><b>' + esc(r.name) + '</b>' + (showCls ? TA.classTag(r.className) : '') + '</div>' +
          '<div><span class="lv ' + r.k + '">' + esc(r.lt) + '</span>' + (r.why ? '<small style="margin-top:4px">' + esc(r.why) + '</small>' : '') + '</div>' +
          '<div>' + (r.p ? '<div class="sc"><b>' + (sc == null ? '–' : sc) + '</b><span style="font-size:11.5px;color:var(--tmu)">/100</span>' + (r.sec.riskLevelAtMark ? '<span class="risk ' + esc(r.sec.riskLevelAtMark) + '">' + esc(r.sec.riskLevelAtMark) + '</span>' : '') + '</div>' +
            (r.sec.trustScoreAtMark != null ? '<small>Trust ' + esc(Math.round(r.sec.trustScoreAtMark / 2)) + '/50 · Device ' + esc(r.sec.deviceScoreAtMark != null ? Math.round(r.sec.deviceScoreAtMark / 2) : '–') + '/50</small>' : '') : '<small>—</small>') + '</div>' +
          '<div>' + (r.p ? '<small style="color:var(--td);font-weight:600">' + esc(TA.fmtTime(r.p.markedAt)) + '</small><small>' + esc(r.p.qrTrackId || '') + '</small>' : '<small>—</small>') + '</div>' +
          '<div>' + (ask ? '<div class="vb"><button class="bt sm" type="button" data-ta="in" data-sid="' + esc(r.sid) + '" data-id="' + esc(r.id) + '"' + (busy ? ' disabled' : '') + '>' + TA.icon('check', 14) + ' In class</button><button class="bt sm" type="button" style="color:#b42318;border-color:#f1c0c0" data-ta="out" data-sid="' + esc(r.sid) + '" data-id="' + esc(r.id) + '"' + (busy ? ' disabled' : '') + '>' + TA.icon('x', 14) + ' Not in class</button></div>' :
            (r.v.result ? '<span class="res ' + (r.v.result === 'present' ? 'in' : 'out') + '">' + (r.v.result === 'present' ? 'Confirmed in class' : 'Not in class') + '</span>' : '<small>—</small>')) + '</div>' +
          '<div><div class="pa" role="group" aria-label="Final mark for ' + esc(r.name) + '"><button class="p" type="button" aria-pressed="' + (r.mark === 'present') + '"' + (locked || ask ? ' disabled' : '') + ' data-ta="setp" data-id="' + esc(r.id) + '">P</button><button class="a" type="button" aria-pressed="' + (r.mark === 'absent') + '"' + (locked || ask ? ' disabled' : '') + ' data-ta="seta" data-id="' + esc(r.id) + '">A</button></div></div></div>';
      }).join('') : TA.empty('Nothing here', 'No students in this filter.')) + '</div></section>';
  }

  function bar(c) {
    var isComb = TA.isCombined(TA.sel);
    var activeCls = (isComb && S.classTab !== 'all') ? TA.classesOf(TA.sel).find(function (x) { return x.classId === S.classTab; }) : null;
    var activeSaved = activeCls ? !!S.savedByClass[activeCls.classId] : S.saved;
    var rows = S.phase === 'ended' ? rowsForSave(activeCls ? visibleRoster() : S.roster) : null, cc = rows ? L.counts(rows) : null;
    var title, sub, dot = '';
    if (S.queued) { title = 'Kept on this device · ' + cc.present + ' present, ' + cc.a + ' absent'; sub = 'No network. It is sent by itself when the network is back.'; }
    else if (activeSaved) { dot = 'ok'; title = (activeCls ? activeCls.className + ' saved · ' : 'Saved · ') + cc.present + ' present, ' + cc.a + ' absent'; sub = 'You can edit it in roll call until the edit window closes.'; }
    else if (S.phase === 'ended') { dot = c.need ? '' : 'ok'; title = c.need ? c.need + ' scan' + (c.need === 1 ? '' : 's') + ' need your check before saving' : 'Ready to save · ' + cc.present + ' present, ' + cc.a + ' absent'; sub = 'Confirm each flagged student is in the room, or mark them not in class.' + (TA.topic ? '' : ' Add the topic covered on the start screen to save.'); }
    else { title = 'Scanning · ' + counts(S.roster).ok + ' verified so far'; sub = 'Ending scanning marks everyone who hasn’t scanned as absent. You review before saving.'; }
    var topicBox = S.phase === 'ended' && !activeSaved && !TA.topic ? '<label class="ta-sr" for="sl-topic">Topic covered</label><input id="sl-topic" class="fi" style="max-width:260px" placeholder="Topic covered (required)" data-ta-input="topic" autocomplete="off">' : '';
    var saveLbl = activeCls ? ('Save ' + activeCls.className) : (isComb ? 'Apply & save all classes' : 'Apply & save attendance');
    return '<div class="sbar"><span class="dot ' + dot + '" aria-hidden="true"></span><div><b>' + esc(title) + '</b><small>' + esc(sub) + '</small></div><span class="sp">' + topicBox +
      (S.phase === 'live' ? '<button class="bt" type="button" data-ta="draft">' + TA.icon('save', 15) + ' Save draft</button><button class="bt dg" type="button" data-ta="end"' + (S.ending ? ' disabled' : '') + '>' + TA.icon('square', 15) + ' End scanning</button>' : '') +
      (S.phase === 'ended' && !activeSaved ? '<button class="bt pri" type="button" data-ta="save"' + (c.need > 0 || S.saving ? ' disabled' : '') + '>' + (S.saving ? '<span class="ta-spin" aria-hidden="true"></span> Saving…' : TA.icon('save', 16) + ' ' + esc(saveLbl)) + '</button>' : '') +
      (activeSaved && S.saved ? '<button class="bt" type="button" data-ta="back">Done</button>' : '') + '</span></div>';
  }

  var handlers = {
    back: function () { TA.back(); },
    start: function (el) { start(el); },
    end: function (el) { endNow(el); },
    draft: function (el) { saveDraft(el); },
    extra: function (el) { extra(el, +el.getAttribute('data-s')); },
    tab: function (el) { S.tab = el.getAttribute('data-t'); render(); },
    clstab: function (el) { S.classTab = el.getAttribute('data-cid') || 'all'; render(); },
    filter: function (el) { S.f = el.getAttribute('data-f'); render(); },
    topic: function (el) { TA.topic = el.value; },
    in: function (el) { decide(el, 'present'); },
    out: function (el) { decide(el, 'absent'); },
    setp: function (el) { if (S.saved) return; S.fin[el.getAttribute('data-id')] = 'present'; render(); },
    seta: function (el) { if (S.saved) return; S.fin[el.getAttribute('data-id')] = 'absent'; render(); },
    showboard: function (el) {
      if (!S.id || S.phase !== 'live') return;
      S.err = ''; S.boardBusy = true; render();
      TA.busy(el, function () {
        return TA.post('/api/timetable/boards/show-session', { sessionType: 'scanlive', sessionId: S.id, roomId: S.roomId || undefined }).then(function (d) {
          S.onBoard = true;
          if (d.roomId) S.roomId = String(d.roomId);
          if (d.roomHallNo) S.roomHallNo = d.roomHallNo;
          S.msg = d.message || 'Scan Live shown on the room Smart Board.';
        });
      }, function (e) { S.err = e.message || 'Could not display Scan Live on Smart Board.'; }).then(function () { S.boardBusy = false; render(); });
    },
    big: function () { S.big = !S.big; render(); var el = document.getElementById('sl-main'); if (S.big && el && el.requestFullscreen) { el.requestFullscreen().catch(function () {}); } else if (!S.big && document.fullscreenElement) { try { document.exitFullscreen(); } catch (e) {} } },
    save: function (el) { saveNow(el); }
  };

  TA.scanlive = { open: open };
})();
