/**
 * public/js/pages/attendance-live.js
 * The student's marking page, made for a very poor network (v3.11 plan 7): one small page, its own sign-in, one
 * request per mark, and it keeps trying while the code is still valid.
 *   /attendance?sid=..&qid=..   opened by the phone's camera from the classroom QR
 *   /attendance                 Quick Pass code typed by hand
 *   /attendance#r=..            a classmate's signed mark to pass on (after the # so it never reaches a server log)
 * The server decides everything. A mark that arrives after its code ran out goes to /api/late-mark, where it can
 * only ever wait for the teacher's check (services/lateMark.js).
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var KEPT = 'muster_kept_mark', LATE_RULE = 'muster_late_rule';
  var TRY_FOR_MS = 75000;                      // a code is shown for about a minute
  var WAITS = [2000, 4000, 7000, 12000, 20000, 25000];
  var query = new URLSearchParams(location.search);
  var scan = { sid: query.get('sid') || query.get('s') || '', qid: query.get('qid') || query.get('q') || '', t: query.get('t') || '' };
  var carry = (location.hash.match(/^#r=([A-Za-z0-9_.-]+)$/) || [])[1] || '';
  var last = null;                             // the attempt being made: { mode, body, packet, at }
  var place = null;                            // Promise of the phone's position

  // ── small helpers ──
  function store(area, key, value) { try { if (value === undefined) return area.getItem(key); if (value === null) area.removeItem(key); else area.setItem(key, value); } catch (e) {} return null; }
  function session(key, value) { return store(window.sessionStorage, key, value); }
  function local(key, value) { return store(window.localStorage, key, value); }
  function json(text) { try { return JSON.parse(text); } catch (e) { return null; } }
  function me() { return json(session('eams_user')) || null; }
  function myId() { var u = me(); return (u && (u.trackId || u._id)) || ''; }
  function signedIn() { var u = me(); return !!(session('eams_token') && u && (u.role === 'student' || carry)); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function show(view) {
    document.querySelectorAll('main > section').forEach(function (s) { s.hidden = s.id !== 'v-' + view; });
    var h = document.querySelector('#v-' + view + ' [tabindex]'); if (h) h.focus();
    var u = me(), text = u ? 'Signed in as ' + (u.name || u.fullName || u.username || '') : '';
    document.querySelectorAll('[data-who]').forEach(function (p) { p.textContent = text; });
    document.querySelectorAll('a.btn').forEach(function (a) { a.hidden = !u || u.role !== 'student'; });
  }
  function working(title, text, canKeep) { $('work-h').textContent = title; $('work-p').textContent = text || ''; $('work-late').hidden = !canKeep; if ($('v-work').hidden) show('work'); }
  function done(title, text) { local(KEPT, null); if (title) $('done-h').textContent = title; if (text) $('done-p').textContent = text; show('done'); setTimeout(function () { try { window.close(); } catch (e) {} }, 10000); }
  function pending(text) { local(KEPT, null); $('pend-p').textContent = text || 'Your mark is recorded. Your teacher checks it before it counts.'; show('pending'); }
  function failed(text, canKeep) { $('err-p').textContent = text || 'The attendance could not be marked.'; $('err-late').hidden = !canKeep; show('error'); }

  /** One request. Rejects with { offline:true } when the server was not reached. */
  function call(method, path, body, limitMs) {
    var stop = new AbortController(), timer = setTimeout(function () { stop.abort(); }, limitMs || 15000);
    var headers = { 'Content-Type': 'application/json' }, token = session('eams_token');
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body && body.deviceId) headers['x-device-id'] = body.deviceId;
    return fetch(path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, signal: stop.signal, credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { clearTimeout(timer); return { status: r.status, d: d || {} }; }); })
      .catch(function () { clearTimeout(timer); return Promise.reject({ offline: true }); });
  }

  // ── leaving for a page that can do more ──
  function backAddress() { return 'attendance.html' + (scan.sid ? '?sid=' + encodeURIComponent(scan.sid) + '&qid=' + encodeURIComponent(scan.qid) + (scan.t ? '&t=' + encodeURIComponent(scan.t) : '') : ''); }
  function toFullSignIn() { location.href = '/signin?returnUrl=' + encodeURIComponent(backAddress()); }
  /** True when the answer sends the person to another page. */
  function moveOn(a) {
    var d = a.d;
    if (d.maintenance) { session('maint_data', JSON.stringify(d)); location.replace('/maintenance'); return true; }
    if (d.requiresPasswordChange || d.code === 'PASSWORD_CHANGE_REQUIRED' || (a.status === 403 && d.mustChangePassword)) {
      if (d.pwChangeToken) session('eams_pw_change_token', d.pwChangeToken);
      if (d.user) session('eams_pw_change_user', JSON.stringify(d.user));
      session('eams_token', null); session('eams_user', null); session('eams_return_url', backAddress());
      location.replace('/signin?action=change-password'); return true;
    }
    if (d.code === 'SYSTEM_DEVTOOLS_BLOCKED') { location.replace('/signin?lock=devtools'); return true; }
    return false;
  }

  // ── place ──
  function askPlace() {
    if (place) return place;
    place = new Promise(function (resolve) {
      if (!navigator.geolocation) return resolve({ error: 'POSITION_UNAVAILABLE' });
      navigator.geolocation.getCurrentPosition(function (p) { resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() }); },
        function (e) { place = null; resolve({ error: e && e.code === 1 ? 'PERMISSION_DENIED' : 'POSITION_UNAVAILABLE' }); },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
    });
    return place;
  }
  /** For a mark: what is known within a few seconds, so a slow position fix never costs the student the code. */
  function placeSoon() { return Promise.race([askPlace(), wait(4000).then(function () { return {}; })]); }

  // ── sign-in ──
  function openSignIn(text) {
    if (carry) { $('login-h').textContent = 'Sign in to help'; $('login-p').textContent = 'Sign in with your own account to pass on your classmate\'s mark.'; }
    $('login-err').textContent = text || '';
    $('full-signin').href = '/signin?returnUrl=' + encodeURIComponent(backAddress());
    show('login'); askPlace();
  }
  function browserInfo() {
    var ua = navigator.userAgent || '', has = function (re) { return re.test(ua); };
    var os = has(/android/i) ? 'Android' : has(/iphone|ipad|ipod/i) ? 'iOS' : has(/windows/i) ? 'Windows' : has(/mac os/i) ? 'MacOS' : has(/linux/i) ? 'Linux' : 'Other';
    var br = has(/edg/i) ? 'Edge' : has(/opr/i) ? 'Opera' : has(/chrome|crios/i) ? 'Chrome' : has(/firefox|fxios/i) ? 'Firefox' : has(/safari/i) ? 'Safari' : 'Other';
    var type = has(/mobile|android|iphone/i) ? 'Mobile' : 'Desktop', id = window.DeviceKey.getOrCreateInstallId();
    return { installId: id, deviceId: id, deviceName: br + ' on ' + os + ' (' + type + ')', deviceType: type, browser: br, os: os, platform: navigator.platform || 'Unknown', userAgent: ua };
  }
  function signIn(e) {
    e.preventDefault();
    var user = $('user').value.trim(), pass = $('pass').value, btn = $('b-login'), say = function (t) { $('login-err').textContent = t; };
    if (!user || !pass || btn.disabled) return;
    btn.disabled = true; btn.textContent = 'Signing in…'; say('');
    var info = browserInfo();
    Promise.all([askPlace(), window.DeviceKey.createDeviceProof({ username: user.toLowerCase(), installId: info.installId }).catch(function () { return null; })]).then(function (r) {
      var p = r[0], proof = r[1], body = { username: user, password: pass, device: info, location: null, locationError: p.error || null };
      if (!p.error) body.location = { latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy, ageMs: Math.max(0, Date.now() - p.at) };
      if (proof && proof.signature) body.deviceProof = proof;
      return call('POST', '/api/auth/login', body, 30000);
    }).then(function (a) {
      var d = a.d;
      if (moveOn(a)) return;
      if (d.registration) { say('This phone is not registered yet. The full sign-in page opens now to register it.'); return wait(1800).then(toFullSignIn); }
      if (!d.token || !d.user) return say(d.error || 'Sign-in did not work. Check your details and try again.');
      if (d.user.role !== 'student' && !carry) return say('Only students can mark attendance here.');
      var now = String(Date.now());
      session('eams_token', d.token); session('eams_sessionId', d.sessionId || ''); session('eams_session_class', d.sessionClass || 'staff');
      if (d.deviceTrackId) session('eams_device_track_id', d.deviceTrackId);
      session('eams_mustChangePw', d.mustChangePassword ? '1' : '0'); session('eams_login_time', now); session('eams_last_activity', now); local('eams_last_activity', now);
      session('eams_user', JSON.stringify(d.user));
      $('pass').value = '';
      go();
    }).catch(function () { say('No answer from the server. Check your network and press Sign in again.'); })
      .then(function () { btn.disabled = false; btn.textContent = 'Sign in'; });
  }

  // ── marking ──
  /** What the phone signs for a late mark. Must match message() in services/lateMark.js. */
  function lateMessage(p) {
    var t = function (v) { return v === null || v === undefined ? '' : String(v); };
    return JSON.stringify(['muster-late-1', p.mode, p.student, p.code || '', p.sid || '', p.qid || '', t(p.latitude), t(p.longitude), t(p.accuracy)]);
  }
  function rule() { return json(local(LATE_RULE)); }
  function lateAllowed() { var r = rule(); return !!(last && last.packet && (!r || r.on)); }

  /** Signs and sends one mark, and keeps trying while the code can still be valid. */
  function mark(mode, code) {
    working('Marking your attendance…', 'Checking your phone and place.');
    var installId = window.DeviceKey.getOrCreateInstallId(), proof = window.DeviceKey.createDeviceProof;
    placeSoon().then(function (p) {
      var n = function (v) { return typeof v === 'number' && isFinite(v) ? v : null; };
      var signed = mode === 'qp' ? { sessionTrackId: '', code: code } : { sessionTrackId: scan.sid, qrTrackId: scan.qid };
      var packet = { mode: mode, student: myId(), latitude: n(p.latitude), longitude: n(p.longitude), accuracy: n(p.accuracy) };
      if (mode === 'qp') packet.code = code; else { packet.sid = scan.sid; packet.qid = scan.qid; }
      return Promise.all([proof(signed, myId()).catch(function () { return null; }), proof(lateMessage(packet), myId()).catch(function () { return null; })]).then(function (s) {
        if (s[1] && s[1].signature) { packet.signature = s[1].signature; packet.ts = s[1].ts; packet.installId = s[1].installId; packet.fingerprintHash = s[1].fingerprintHash; } else packet = null;
        var body = mode === 'qp' ? { code: code, deviceId: installId } : { sessionTrackId: scan.sid, qrTrackId: scan.qid, deviceId: installId };
        if (mode === 'qr' && scan.t) body.t = scan.t;
        if (typeof p.latitude === 'number') { body.latitude = p.latitude; body.longitude = p.longitude; body[mode === 'qp' ? 'locationAccuracy' : 'accuracy'] = p.accuracy; }
        last = { mode: mode, signed: signed, body: body, packet: packet, at: Date.now(), tries: 0, stopped: false };
        return send(last);
      });
    });
  }
  function send(job) {
    if (job.stopped || job !== last) return;
    var late = Date.now() - job.at > TRY_FOR_MS;
    if (late) return offline();
    working(job.tries ? 'Weak network. Still trying…' : 'Marking your attendance…', job.tries ? 'Keep this page open. Nothing is lost.' : 'Sending it to the server.', job.tries > 1 && lateAllowed());
    // The proof is only fresh for a minute, so each try gets a new one
    return window.DeviceKey.createDeviceProof(job.signed, myId()).catch(function () { return null; }).then(function (proof) {
      if (proof) job.body.deviceProof = proof;
      return call('POST', job.mode === 'qp' ? '/api/quick-pass/mark' : '/api/qr-attendance/submit', job.body, 12000);
    }).then(function (a) {
      if (job.stopped || moveOn(a)) return;
      if (a.status === 401) { session('eams_token', null); return openSignIn('Your sign-in has ended. Please sign in again.'); }
      if (a.status >= 502) return Promise.reject({ offline: true });
      if (a.status === 200 && (a.d.status === 'pending' || a.d.requiresTeacherVerification)) return pending(a.d.message);
      if (a.status === 200 && (a.d.ok || a.d.success)) return done(a.d.alreadyMarked ? 'You are already marked' : 'Attendance marked');
      failed(a.d.error || a.d.message, job.tries > 0 && lateAllowed() && /expired|ended|completed|rotation|No active/i.test(String(a.d.error || '')));
    }).catch(function (e) {
      if (!e || !e.offline) { if (window.console) console.error(e); return failed('Something went wrong on this page. Please try again.', false); }
      job.tries++;
      return wait(WAITS[Math.min(job.tries - 1, WAITS.length - 1)]).then(function () { return send(job); });
    });
  }
  function offline() {
    if (lateAllowed()) return keep();
    failed('There is no network, so your mark did not reach the server. Tell your teacher: they can mark you in the roll call.', false);
  }

  // ── late marks ──
  function kept() {
    var k = json(local(KEPT)), r = rule();
    if (!k || !k.packet || Date.now() - k.packet.ts > ((r && r.minutes) || 15) * 60000) { local(KEPT, null); return null; }
    return k.packet;
  }
  function keep() {
    if (!last || !last.packet) return;
    last.stopped = true;
    local(KEPT, JSON.stringify({ packet: last.packet }));
    show('kept');
  }
  var sending = false;
  function sendKept(quiet) {
    var p = kept();
    if (!p || sending || !signedIn() || p.student !== myId()) return;
    sending = true; if (!quiet) working('Sending your mark…', '');
    call('POST', '/api/late-mark', { packet: p }, 15000).then(function (a) {
      if (moveOn(a)) return;
      if (a.status === 401) { session('eams_token', null); return openSignIn('Please sign in again to send your mark.'); }
      if (a.status === 200 && a.d.alreadyMarked) return done('You are already marked');
      if (a.status === 200) return pending(a.d.message);
      if (a.status === 429 || a.status >= 500) { if (!quiet) show('kept'); return; }
      local(KEPT, null); failed(a.d.error, false);
    }).catch(function () { if (!quiet) { show('kept'); $('kept-h').textContent = 'Still no network'; } }).then(function () { sending = false; });
  }

  // hex <-> base64url, so the QR stays small enough to scan easily
  function pack(hex) { return btoa(hex.match(/../g).map(function (h) { return String.fromCharCode(parseInt(h, 16)); }).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unpack(b) { return Array.from(atob(b.replace(/-/g, '+').replace(/_/g, '/')), function (c) { return ('0' + c.charCodeAt(0).toString(16)).slice(-2); }).join(''); }
  function toLink(p) {
    var list = [p.mode, p.student, p.code || p.sid, p.qid || '', p.latitude, p.longitude, p.accuracy, p.ts, p.installId, p.fingerprintHash ? pack(p.fingerprintHash) : '', pack(p.signature)];
    return location.origin + '/attendance#r=' + btoa(JSON.stringify(list)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromLink(text) {
    try {
      var l = JSON.parse(atob(text.replace(/-/g, '+').replace(/_/g, '/')));
      var p = { mode: l[0], student: l[1], latitude: l[4], longitude: l[5], accuracy: l[6], ts: l[7], installId: l[8], signature: unpack(l[10]) };
      if (l[9]) p.fingerprintHash = unpack(l[9]);
      if (p.mode === 'qp') p.code = l[2]; else { p.sid = l[2]; p.qid = l[3]; }
      return p;
    } catch (e) { return null; }
  }
  function openRelay() {
    var p = kept(); if (!p) return failed('This mark is too old now. Ask your teacher to mark you.', false);
    var draw = function () { $('qr').innerHTML = window.MusterQr.svg(toLink(p), { level: 'L', size: 320 }); show('relay'); };
    if (window.MusterQr) return draw();
    var s = document.createElement('script'); s.src = '/js/shared/qrTiny.shared.js'; s.onload = draw;
    s.onerror = function () { $('kept-h').textContent = 'This needs one visit with network first'; };
    document.head.appendChild(s);
  }
  function sendCarried() {
    var p = fromLink(carry); if (!p) return failed('This code is damaged. Ask your classmate to show it again.', false);
    working('Sending your classmate\'s mark…', '');
    call('POST', '/api/late-mark', { packet: p }, 20000).then(function (a) {
      if (moveOn(a)) return;
      if (a.status === 401) { session('eams_token', null); return openSignIn('Please sign in again to send it.'); }
      if (a.status !== 200) return failed(a.d.error, false);
      if (a.d.alreadyMarked) return done('They are already marked', 'Nothing more to do.');
      done('Sent for ' + (a.d.studentName || 'your classmate'), 'The teacher will check it. Your own attendance is not changed.');
    }).catch(function () { failed('Your phone has no network either. Move closer to a window and try again.', false); });
  }

  // ── start ──
  function go() {
    if (carry) return show('carry');
    // The rule is remembered so the page knows it next time, with no network
    call('GET', '/api/late-mark/policy').then(function (a) { if (a.status === 200 && a.d.data) local(LATE_RULE, JSON.stringify(a.d.data)); }).catch(function () {});
    if (scan.sid && scan.qid) return mark('qr');
    if (kept()) { show('kept'); return sendKept(true); }
    show('code'); $('code').focus(); askPlace();
  }
  function start() {
    if (carry) { try { history.replaceState(null, '', '/attendance'); } catch (e) {} }
    if (signedIn()) return go();
    // A registered phone is signed in again without a password for 15 days
    window.DeviceKey.trySessionRefresh().then(function (r) {
      if (r && moveOn({ status: 403, d: r })) return;
      if (signedIn()) return go();
      if (kept() && !carry) return show('kept');
      openSignIn();
    }).catch(function () { openSignIn(); });
  }

  $('f-login').addEventListener('submit', signIn);
  $('f-code').addEventListener('submit', function (e) {
    e.preventDefault();
    var code = $('code').value.replace(/[^a-z0-9]/gi, '').toUpperCase();
    if (code.length !== 12) { $('code-err').textContent = 'The code has 12 characters. You entered ' + code.length + '.'; return; }
    $('code-err').textContent = ''; $('code').value = ''; mark('qp', code);
  });
  $('code').addEventListener('paste', function (e) { e.preventDefault(); $('code-err').textContent = 'Please type the code from the classroom screen.'; });
  $('code').addEventListener('input', function () { var v = this.value.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 12); this.value = v.replace(/(.{4})(?=.)/g, '$1 '); });
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-do]'); if (!b) return;
    ({ retry: function () { if (scan.sid && scan.qid && !carry && signedIn()) mark('qr'); else if (carry && signedIn()) show('carry'); else start(); },
      late: keep, send: function () { if (signedIn()) sendKept(false); else openSignIn('Sign in to send your mark.'); }, relay: openRelay, kept: function () { show('kept'); }, carry: sendCarried }[b.getAttribute('data-do')])();
  });
  window.addEventListener('online', function () { sendKept(true); });
  setInterval(function () { if (!$('v-kept').hidden || !$('v-relay').hidden) sendKept(true); }, 15000);

  // Next time the page opens even with no network
  if ('serviceWorker' in navigator) window.addEventListener('load', function () { navigator.serviceWorker.register('/muster-sw.js', { scope: '/' }).catch(function () {}); });
  start();
})();
