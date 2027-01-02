/**
 * public/js/core/netStore.js   (window.MusterNet)
 * Offline cache, auto-reconnecting health monitor, attendance outbox, and low-data mode
 * for the student and teacher portals (v3.11 plan 7, hardened auto-reconnect edition).
 *
 * 1. Saved copies. GET answers in KEEP are stored encrypted (AES-GCM 256) in IndexedDB using
 *    a key scoped to this tab's sessionStorage (signing out or closing the tab makes copies
 *    unreadable). Requests send If-None-Match + Cache-Control: max-age=0 with cache:'no-store'
 *    so plaintext authenticated JSON never hits the unencrypted browser disk cache.
 * 2. Auto-reconnect state machine (online | degraded | offline | reconnecting | recovered).
 *    - Never blindly trusts the browser's `online` event; always verifies with HEAD /healthz
 *      (rejecting captive-portal redirects and non-JSON responses).
 *    - Exponential backoff with equal jitter (2s -> 30s), immediate probe on `online`,
 *      tab visibility/focus, or manual Retry.
 *    - On recovery, revalidates all stale copies (max concurrency 2). Identical responses
 *      (304, matching ETag, or normalized JSON ignoring volatile iso/epoch/timestamp/uptime/
 *      requestId) clear the banner silently. Changed data updates IndexedDB and emits
 *      `muster:fresh-data` so active views refresh in-place (with Refresh + Dismiss fallback).
 * 3. Outbox. Teacher attendance saved offline waits in IndexedDB and flushes only while the
 *    same teacher is signed in, gated by connectivity probe + backoff + Retry-After + 401 flag.
 * 4. Low data. Switched on automatically on 2G/Save-Data or sustained slow RTT, or manually.
 *
 * Must load before other scripts, because it wraps window.fetch.
 */
(function () {
  'use strict';
  if (window.MusterNet || !window.fetch) return;

  var realFetch = window.fetch.bind(window);
  var KEEP = [
    /^\/api\/settings\/(public|teacher-portal|student-portal)$/, /^\/api\/auth\/access$/, /^\/api\/year\/current$/,
    /^\/api\/student\/(me|dashboard|timetable|pulse)$/, /^\/api\/trust\/me$/, /^\/api\/inbox\/summary$/,
    /^\/api\/(assignments|classes|subjects|students)$/, /^\/api\/profile\/me$/, /^\/api\/teacher\/me\/roster$/, /^\/api\/sessions\/today$/,
    /^\/api\/timetable\/my-(timetable|schedule)$/, /^\/api\/mxm\/published\/faculty\/(day|week)$/, /^\/api\/board-materials\/slots$/,
    /^\/api\/attendance$/, /^\/api\/attendance\/entitlements$/, /^\/api\/leave\/approved-for-date$/, /^\/api\/attendance-records\/roster\/options$/,
    /^\/api\/events$/, /^\/api\/events\/[^/]+\/checkin\/roster$/
  ];
  var PUBLIC_PATHS = { '/api/settings/public': 1 };

  var MAX_AGE = 14 * 3600 * 1000;            // one college day
  var MAX_COPY = 1500000;                    // characters; larger payloads are not kept
  var MAX_DIFF_LEN = 200000;                 // skip normalized JSON diff above this size
  var ANSWER_WAIT = 6000;                    // fallback wait on normal connections
  var ANSWER_WAIT_LOW = 4000;                // fallback wait on low-data connections
  var BG_WAIT_MS = 25000;                    // upper bound for background completion after fallback
  var REVALIDATE_TIMEOUT_MS = 10000;
  var REVALIDATE_CONCURRENCY = 2;
  var PROBE_TIMEOUT_MS = 5000;
  var PROBE_THROTTLE_MS = 1500;
  var PROBE_BASE_MS = 2000;
  var PROBE_RATIO = 1.6;
  var PROBE_CAP_MS = 30000;
  var PROBE_OFFLINE_FLOOR_MS = 10000;        // gentle retry when browser claims navigator.onLine === false
  var PROBE_HIDDEN_FLOOR_MS = 25000;
  var DEGRADED_CHECK_MS = 8000;
  var RECOVERED_BANNER_MS = 2500;
  var OUTBOX_BASE_MS = 3000;
  var OUTBOX_CAP_MS = 60000;
  var LOW_KEY = 'muster_low_data', KEY_KEY = 'muster_net_key';
  var VOLATILE_KEYS = { iso: 1, epoch: 1, timestamp: 1, uptime: 1, requestId: 1 };

  // ── small helpers ──
  function session(k) { try { return sessionStorage.getItem(k); } catch (_) { return null; } }
  function local(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      localStorage.setItem(k, v);
    } catch (_) { /* storage unavailable */ }
    return null;
  }
  function userId() {
    try {
      var u = JSON.parse(session('eams_user') || 'null');
      return u ? String(u.trackId || u._id || '') : '';
    } catch (_) { return ''; }
  }
  function isTeacherPortal() {
    try {
      var p = (window.location && window.location.pathname) || '';
      if (window.MusterRoute && typeof window.MusterRoute.isTeacherPortal === 'function') {
        return window.MusterRoute.isTeacherPortal(p);
      }
      return /(^|\/)teacher(\.html)?$/i.test(p);
    } catch (_) { return false; }
  }
  function authHeaders(extra) {
    var h = new Headers(extra || {});
    var tok = session('eams_token');
    if (tok && !h.has('Authorization')) h.set('Authorization', 'Bearer ' + tok);
    if (isTeacherPortal() && !h.has('X-Portal')) h.set('X-Portal', 'teacher');
    var devId = local('eams_device_id') || local('eams_device_install_id');
    if (devId && !h.has('X-Device-Id')) h.set('X-Device-Id', devId);
    var fp = (typeof window !== 'undefined' && window.__MUSTER_FP_HASH) || session('eams_fp_cache');
    if (fp && !h.has('X-Device-Fingerprint')) h.set('X-Device-Fingerprint', fp);
    return h;
  }
  function makeAbortError(signal) {
    if (signal && signal.reason) return signal.reason;
    var err = new Error('The operation was aborted.');
    err.name = 'AbortError';
    return err;
  }
  function isAbortErr(err) {
    return Boolean(err && (err.name === 'AbortError' || err.code === 20));
  }
  function isCacheableJson(res, text) {
    if (!text || text.length > MAX_COPY) return false;
    var ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
    if (ct && !/application\/json/i.test(ct)) return false;
    if (text.indexOf('PASSWORD_CHANGE_REQUIRED') !== -1 || text.indexOf('pwChangeToken') !== -1) return false;
    try {
      var parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.error) return false;
    } catch (_) { return false; }
    return true;
  }
  function stripVolatile(val, depth) {
    if (depth > 20 || val === null || typeof val !== 'object') return val;
    if (Array.isArray(val)) {
      var arr = new Array(val.length);
      for (var i = 0; i < val.length; i++) arr[i] = stripVolatile(val[i], depth + 1);
      return arr;
    }
    var out = {};
    var keys = Object.keys(val);
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (!VOLATILE_KEYS[k]) out[k] = stripVolatile(val[k], depth + 1);
    }
    return out;
  }
  function samePayload(oldText, newText) {
    if (oldText === newText) return true;
    if (typeof oldText !== 'string' || typeof newText !== 'string') return false;
    if (oldText.length > MAX_DIFF_LEN || newText.length > MAX_DIFF_LEN) return false;
    try {
      var a = stripVolatile(JSON.parse(oldText), 0);
      var b = stripVolatile(JSON.parse(newText), 0);
      return JSON.stringify(a) === JSON.stringify(b);
    } catch (_) { return false; }
  }
  function emit(name, detail) {
    try { document.dispatchEvent(new CustomEvent(name, { detail: detail || {} })); } catch (_) { /* ignore */ }
  }
  function tell(msg, type) {
    if (typeof window.dbToast === 'function') window.dbToast(msg, type);
  }
  function isBrowserHidden() {
    return typeof document !== 'undefined' && Boolean(document.hidden);
  }
  function isEffectivelyOffline() {
    if (state.offline) return true;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return state.lastProbeOkAt <= state.lastOfflineEventAt;
    }
    return false;
  }

  // ── storage ──
  var dbReady = null;
  function db() {
    return dbReady || (dbReady = new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error('not supported'));
      var r = window.indexedDB.open('muster-net', 1);
      r.onupgradeneeded = function () {
        if (!r.result.objectStoreNames.contains('copies')) r.result.createObjectStore('copies', { keyPath: 'key' });
        if (!r.result.objectStoreNames.contains('outbox')) r.result.createObjectStore('outbox', { keyPath: 'key' });
      };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { dbReady = null; reject(r.error); };
    }));
  }
  function run(store, mode, work) {
    return db().then(function (d) {
      return new Promise(function (resolve, reject) {
        var t = d.transaction(store, mode), q = work(t.objectStore(store));
        t.oncomplete = function () { resolve(q && q.result); };
        t.onerror = t.onabort = function () { reject(t.error); };
      });
    });
  }

  var lock = null;
  /** The key of this tab. Awaits initial store clear before resolving so writes never race. */
  function key() {
    if (lock) return lock;
    if (!window.crypto || !window.crypto.subtle || !window.indexedDB) {
      return Promise.reject(new Error('not supported'));
    }
    var raw = session(KEY_KEY), bytes, cleared = Promise.resolve();
    if (raw) {
      try { bytes = Uint8Array.from(atob(raw), function (c) { return c.charCodeAt(0); }); }
      catch (_) { raw = null; }
    }
    if (!raw) {
      bytes = crypto.getRandomValues(new Uint8Array(32));
      try { sessionStorage.setItem(KEY_KEY, btoa(String.fromCharCode.apply(null, bytes))); } catch (_) { return Promise.reject(new Error('not supported')); }
      cleared = run('copies', 'readwrite', function (s) { return s.clear(); }).catch(function () {});
    }
    lock = cleared.then(function () {
      return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
    });
    lock.catch(function () { lock = null; });
    return lock;
  }
  function putCopy(id, etag, text, contentType) {
    if (!etag || !isCacheableJson({ headers: { get: function () { return contentType || 'application/json'; } } }, text)) {
      return Promise.resolve();
    }
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return key()
      .then(function (k) { return crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, k, new TextEncoder().encode(text)); })
      .then(function (data) { return run('copies', 'readwrite', function (s) { return s.put({ key: id, etag: etag, iv: iv, data: data, at: Date.now() }); }); })
      .catch(function () {});
  }
  function getCopy(id) {
    return run('copies', 'readonly', function (s) { return s.get(id); }).then(function (row) {
      if (!row || Date.now() - row.at > MAX_AGE) return null;
      return key()
        .then(function (k) { return crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv }, k, row.data); })
        .then(function (b) { return { etag: row.etag, at: row.at, text: new TextDecoder().decode(b) }; });
    }).catch(function () { return null; });
  }
  function touchCopy(id) {
    return run('copies', 'readwrite', function (s) {
      var g = s.get(id);
      g.onsuccess = function () { if (g.result) { g.result.at = Date.now(); s.put(g.result); } };
    }).catch(function () {});
  }

  // ── state machine ──
  var inFlight = {};
  var state = {
    conn: 'online',          // 'online' | 'degraded' | 'offline' | 'reconnecting' | 'recovered'
    offline: false,
    wasOffline: false,
    savedAt: 0,
    stale: {},               // reqId -> { at, url, changed }
    slow: [],
    attempt: 0,
    nextProbeAt: 0,
    probeTimer: null,
    countdownTimer: null,
    probeInFlight: null,
    probeCtrl: null,
    lastProbeAt: 0,
    lastProbeOkAt: 0,
    lastOfflineEventAt: 0,
    revalidating: false,
    recoveredUntil: 0,
    recoveredTimer: null,
    outboxBackoff: 0,
    outboxNextAt: 0,
    outboxAuthExpired: false
  };
  var unloading = false;

  function staleKeys() { return Object.keys(state.stale); }
  function hasStale() { return staleKeys().length > 0; }
  function hasChangedStale() {
    var keys = staleKeys();
    for (var i = 0; i < keys.length; i++) {
      if (state.stale[keys[i]] && state.stale[keys[i]].changed) return true;
    }
    return false;
  }
  function syncSavedAt() {
    var min = 0;
    staleKeys().forEach(function (k) {
      var v = state.stale[k] && state.stale[k].at;
      if (v && (!min || v < min)) min = v;
    });
    state.savedAt = min;
  }
  function setStale(reqId, url, at, changed) {
    if (!reqId || !at) return;
    var prev = state.stale[reqId];
    state.stale[reqId] = {
      at: prev ? Math.min(prev.at, at) : at,
      url: url || (prev && prev.url) || '',
      changed: Boolean(changed)
    };
    syncSavedAt();
  }
  function clearStale(reqId) {
    if (!reqId || !state.stale[reqId]) return false;
    delete state.stale[reqId];
    syncSavedAt();
    return true;
  }
  function clearAllStale() {
    if (!hasStale()) return;
    state.stale = {};
    state.savedAt = 0;
  }
  function stopTimers() {
    if (state.probeTimer) { clearTimeout(state.probeTimer); state.probeTimer = null; }
    if (state.countdownTimer) { clearInterval(state.countdownTimer); state.countdownTimer = null; }
    if (state.recoveredTimer) { clearTimeout(state.recoveredTimer); state.recoveredTimer = null; }
    state.nextProbeAt = 0;
  }
  function syncConn() {
    if (state.probeInFlight && (state.offline || hasStale())) {
      state.conn = 'reconnecting';
    } else if (isEffectivelyOffline()) {
      state.conn = 'offline';
    } else if (hasStale()) {
      state.conn = 'degraded';
    } else if (state.recoveredUntil > Date.now()) {
      state.conn = 'recovered';
    } else {
      state.conn = 'online';
    }
  }
  function maybeEnterRecovered() {
    if (!state.wasOffline || isEffectivelyOffline() || hasStale()) return;
    state.wasOffline = false;
    state.recoveredUntil = Date.now() + RECOVERED_BANNER_MS;
    if (state.recoveredTimer) clearTimeout(state.recoveredTimer);
    state.recoveredTimer = setTimeout(function () {
      state.recoveredTimer = null;
      state.recoveredUntil = 0;
      syncConn();
      paint();
    }, RECOVERED_BANNER_MS + 50);
  }
  function computeBackoffMs(attempt, base, cap, floor) {
    var exp = Math.min(cap, base * Math.pow(PROBE_RATIO, Math.max(0, attempt - 1)));
    var jittered = Math.round(exp * (0.75 + Math.random() * 0.5)); // equal +-25% jitter
    var clamped = Math.max(1500, Math.min(cap, jittered));
    return floor ? Math.max(floor, clamped) : clamped;
  }
  function startCountdown() {
    if (state.countdownTimer) { clearInterval(state.countdownTimer); state.countdownTimer = null; }
    if (unloading || isBrowserHidden() || !state.nextProbeAt) return;
    state.countdownTimer = setInterval(function () {
      if (unloading || isBrowserHidden() || !state.nextProbeAt || Date.now() >= state.nextProbeAt) {
        clearInterval(state.countdownTimer);
        state.countdownTimer = null;
        return;
      }
      paint();
    }, 1000);
  }
  function scheduleProbe(customDelayMs) {
    if (unloading) return;
    if (state.probeTimer) { clearTimeout(state.probeTimer); state.probeTimer = null; }
    var off = isEffectivelyOffline();
    if (!off && !hasStale()) {
      if (state.countdownTimer) { clearInterval(state.countdownTimer); state.countdownTimer = null; }
      state.nextProbeAt = 0;
      return;
    }
    var delay;
    if (typeof customDelayMs === 'number') {
      delay = customDelayMs;
    } else if (!off && hasStale()) {
      // Stale copies exist while online: calm revalidation check unless already marked changed
      if (hasChangedStale()) { state.nextProbeAt = 0; return; }
      delay = computeBackoffMs(state.attempt || 1, DEGRADED_CHECK_MS, PROBE_CAP_MS, isBrowserHidden() ? PROBE_HIDDEN_FLOOR_MS : 0);
    } else {
      var navOff = typeof navigator !== 'undefined' && navigator.onLine === false;
      var floor = isBrowserHidden() ? PROBE_HIDDEN_FLOOR_MS : (navOff ? PROBE_OFFLINE_FLOOR_MS : 0);
      delay = computeBackoffMs(state.attempt || 1, PROBE_BASE_MS, PROBE_CAP_MS, floor);
    }
    state.nextProbeAt = Date.now() + delay;
    state.probeTimer = setTimeout(function () {
      state.probeTimer = null;
      state.nextProbeAt = 0;
      if (state.countdownTimer) { clearInterval(state.countdownTimer); state.countdownTimer = null; }
      if (isEffectivelyOffline()) probeNow(true);
      else if (hasStale()) revalidateStale();
    }, delay);
    if (off) startCountdown();
  }

  /** Lightweight 0-byte connectivity probe against /healthz with captive-portal guard. */
  function probeNow(force) {
    if (unloading) return Promise.resolve(false);
    if (state.probeInFlight) return state.probeInFlight;
    if (!force && Date.now() - state.lastProbeAt < PROBE_THROTTLE_MS) {
      return Promise.resolve(!isEffectivelyOffline());
    }
    if (state.probeTimer) { clearTimeout(state.probeTimer); state.probeTimer = null; }
    if (state.countdownTimer) { clearInterval(state.countdownTimer); state.countdownTimer = null; }
    state.nextProbeAt = 0;
    state.lastProbeAt = Date.now();

    var ctrl = new AbortController();
    state.probeCtrl = ctrl;
    var started = Date.now();
    var timedOut = false;
    var timer = setTimeout(function () {
      timedOut = true;
      try { ctrl.abort(); } catch (_) { /* ignore */ }
    }, PROBE_TIMEOUT_MS);

    var p = realFetch('/healthz?_p=' + started, {
      method: 'HEAD',
      cache: 'no-store',
      redirect: 'manual',
      credentials: 'same-origin',
      headers: { 'Cache-Control': 'no-cache' },
      signal: ctrl.signal
    }).then(function (res) {
      clearTimeout(timer);
      if (unloading) return false;
      var ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
      var genuine = res.type !== 'opaqueredirect' && !res.redirected && res.status === 200 && /application\/json/i.test(ct);
      if (!genuine) throw new Error('probe_rejected');
      measured(Date.now() - started);
      state.lastProbeOkAt = Date.now();
      state.probeInFlight = null;
      state.probeCtrl = null;
      onReachable(true);
      return true;
    }).catch(function () {
      clearTimeout(timer);
      state.probeInFlight = null;
      state.probeCtrl = null;
      if (unloading || (ctrl.signal.aborted && !timedOut)) return false;
      state.offline = true;
      state.wasOffline = true;
      state.attempt = state.attempt + 1;
      syncConn();
      paint();
      scheduleProbe();
      return false;
    });

    state.probeInFlight = p;
    syncConn();
    paint();
    return p;
  }

  function onReachable(fromProbe) {
    var prevOffline = state.offline || state.conn === 'offline';
    state.offline = false;
    state.lastProbeOkAt = Date.now();
    state.attempt = 0;
    state.nextProbeAt = 0;
    if (state.probeTimer) { clearTimeout(state.probeTimer); state.probeTimer = null; }
    if (state.countdownTimer) { clearInterval(state.countdownTimer); state.countdownTimer = null; }
    if (prevOffline || fromProbe) {
      if (prevOffline) emit('muster:reconnected', { staleCount: staleKeys().length });
      if (hasStale()) revalidateStale();
      if (waiting.some(function (r) { return !r.error; }) && !state.outboxAuthExpired) sendSoon(300);
    }
    maybeEnterRecovered();
    syncConn();
    paint();
  }

  function markOffline(reqId, url, at) {
    if (unloading) return;
    if (state.recoveredTimer) { clearTimeout(state.recoveredTimer); state.recoveredTimer = null; }
    state.recoveredUntil = 0;
    state.offline = true;
    state.wasOffline = true;
    if (reqId && at) setStale(reqId, url, at, false);
    if (!state.attempt) state.attempt = 1;
    if (!state.probeInFlight && !state.probeTimer) scheduleProbe();
    syncConn();
    paint();
  }

  function markDegraded(reqId, url, at) {
    if (unloading) return;
    if (reqId && at) setStale(reqId, url, at, false);
    syncConn();
    paint();
    if (!state.probeInFlight && !state.probeTimer) scheduleProbe(DEGRADED_CHECK_MS + 2000);
  }

  function handleFreshOrSame(reqId, url, freshOrSame) {
    var changed = false;
    if (freshOrSame) {
      changed = clearStale(reqId);
    } else if (reqId && state.stale[reqId]) {
      state.stale[reqId].changed = true;
      changed = true;
    }
    var prevOffline = state.offline;
    if (prevOffline) {
      onReachable(false);
    } else if (changed) {
      maybeEnterRecovered();
      syncConn();
      paint();
    } else if (!hasStale() && state.wasOffline) {
      maybeEnterRecovered();
      syncConn();
      paint();
    }
    if (!freshOrSame && url) emit('muster:fresh-data', { urls: [url] });
    if (waiting.some(function (r) { return !r.error; }) && !state.outboxAuthExpired) sendSoon(800);
  }

  /** Revalidate every stale entry with bounded concurrency using realFetch (does not reset idle timeout). */
  function revalidateStale() {
    if (unloading || state.revalidating || isEffectivelyOffline()) return Promise.resolve();
    var me = userId();
    var ids = staleKeys().filter(function (id) {
      var info = state.stale[id];
      return info && !info.changed;
    });
    if (!ids.length) {
      maybeEnterRecovered();
      syncConn();
      paint();
      return Promise.resolve();
    }
    state.revalidating = true;
    var freshUrls = [];
    var abortedOffline = false;
    var idx = 0;

    function nextOne() {
      if (abortedOffline || unloading || idx >= ids.length) return Promise.resolve();
      var id = ids[idx++];
      var info = state.stale[id];
      if (!info) return nextOne();
      var sep = id.indexOf('|');
      var owner = sep >= 0 ? id.slice(0, sep) : '';
      if (owner && me && owner !== me) { clearStale(id); return nextOne(); }
      var url = info.url || (sep >= 0 ? id.slice(sep + 1) : '');
      if (!url) { clearStale(id); return nextOne(); }
      var pathOnly = url.split('?')[0];
      if (!PUBLIC_PATHS[pathOnly] && !session('eams_token')) { clearStale(id); return nextOne(); }

      return getCopy(id).then(function (copy) {
        var headers = authHeaders({ 'Cache-Control': 'max-age=0' });
        if (copy && copy.etag) headers.set('If-None-Match', copy.etag);
        var ctrl = new AbortController();
        var timer = setTimeout(function () { try { ctrl.abort(); } catch (_) { /* ignore */ } }, REVALIDATE_TIMEOUT_MS);
        var started = Date.now();
        return realFetch(url, { method: 'GET', headers: headers, cache: 'no-store', credentials: 'same-origin', signal: ctrl.signal })
          .then(function (res) {
            clearTimeout(timer);
            measured(Date.now() - started);
            if (res.status === 304) {
              if (copy) touchCopy(id);
              clearStale(id);
              return;
            }
            if (res.status === 502 || res.status === 504) throw new Error('gateway');
            if (res.status === 401 || res.status === 403 || res.status === 404) {
              clearStale(id);
              return;
            }
            if (res.ok) {
              var etag = res.headers.get('ETag');
              var ct = res.headers.get('content-type') || '';
              return res.text().then(function (text) {
                if (etag) putCopy(id, etag, text, ct);
                if (!copy || (etag && etag === copy.etag) || samePayload(copy.text, text)) {
                  if (copy) touchCopy(id);
                  clearStale(id);
                } else if (state.stale[id]) {
                  state.stale[id].changed = true;
                  freshUrls.push(url);
                }
              });
            }
          })
          .catch(function () {
            clearTimeout(timer);
            abortedOffline = true;
            if (!unloading) markOffline(id, url, info.at);
          });
      }).then(nextOne);
    }

    var workers = [];
    var count = Math.min(REVALIDATE_CONCURRENCY, ids.length);
    for (var w = 0; w < count; w++) workers.push(nextOne());

    return Promise.all(workers).then(function () {
      state.revalidating = false;
      if (abortedOffline) return;
      if (freshUrls.length) emit('muster:fresh-data', { urls: freshUrls });
      if (hasStale() && !hasChangedStale()) {
        state.attempt = state.attempt + 1;
        scheduleProbe();
      } else {
        maybeEnterRecovered();
      }
      syncConn();
      paint();
    });
  }

  // ── requests ──
  function wanted(input, init) {
    if (typeof input !== 'string' || (init && init.method && init.method.toUpperCase() !== 'GET')) return null;
    var u;
    try { u = new URL(input, location.origin); } catch (_) { return null; }
    if (u.origin !== location.origin || !KEEP.some(function (re) { return re.test(u.pathname); })) return null;
    u.searchParams.delete('_t');
    return { url: u.pathname + u.search, id: userId() + '|' + u.pathname + u.search };
  }
  function fromCopy(copy, saved) {
    var h = { 'Content-Type': 'application/json; charset=utf-8' };
    if (saved) h['X-Muster-Saved'] = String(copy.at);
    return new Response(copy.text, { status: 200, headers: h });
  }
  function buildInitWithoutSignal(init, headers, signal) {
    var out = {};
    if (init) {
      var keys = Object.keys(init);
      for (var i = 0; i < keys.length; i++) {
        if (keys[i] !== 'signal') out[keys[i]] = init[keys[i]];
      }
    }
    out.headers = headers;
    out.cache = 'no-store';
    out.signal = signal;
    return out;
  }

  function startShared(req, init) {
    var ctrl = new AbortController();
    var entry = { id: req.id, ctrl: ctrl, waiters: 0, backgrounded: false, settled: false, promise: null };
    inFlight[req.id] = entry;

    var clear = function () {
      entry.settled = true;
      if (inFlight[req.id] === entry) delete inFlight[req.id];
    };

    entry.promise = getCopy(req.id).then(function (copy) {
      var headers = new Headers((init && init.headers) || {});
      if (copy) headers.set('If-None-Match', copy.etag);
      headers.set('Cache-Control', 'max-age=0'); // prevents browser no-cache from defeating Express 304
      var started = Date.now(), fallbackTimer = null, bgTimer = null, gaveUp = false, bgTimedOut = false;

      var net = realFetch(req.url, buildInitWithoutSignal(init, headers, ctrl.signal)).then(function (res) {
        if (bgTimer) { clearTimeout(bgTimer); bgTimer = null; }
        measured(Date.now() - started);
        if (res.status === 304 && copy) {
          handleFreshOrSame(req.id, req.url, true);
          touchCopy(req.id);
          return fromCopy(copy, false);
        }
        if (copy && (res.status === 502 || res.status === 504)) {
          throw new Error('gateway');
        }
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          handleFreshOrSame(req.id, req.url, true);
          return res;
        }
        if (res.ok) {
          var etag = res.headers.get('ETag');
          var ct = res.headers.get('content-type') || '';
          if (!gaveUp) {
            if (etag) {
              res.clone().text().then(function (t) { putCopy(req.id, etag, t, ct); }).catch(function () {});
            }
            handleFreshOrSame(req.id, req.url, true);
          } else {
            // Copy already served to caller on timeout: check whether server data truly changed
            res.clone().text().then(function (t) {
              if (etag) putCopy(req.id, etag, t, ct);
              var same = Boolean(copy && ((etag && etag === copy.etag) || samePayload(copy.text, t)));
              handleFreshOrSame(req.id, req.url, same);
            }).catch(function () {
              handleFreshOrSame(req.id, req.url, Boolean(copy && etag && etag === copy.etag));
            });
          }
          return res;
        }
        // Non-gateway 4xx/500/503 proves the HTTP server is reachable
        if (res.status < 502 && state.offline) onReachable(false);
        return res;
      });

      if (!copy) {
        return net.catch(function (e) {
          var callerOnlyAbort = ctrl.signal.aborted && !gaveUp;
          if (!unloading && !callerOnlyAbort) markOffline(null, req.url, 0);
          throw e;
        });
      }

      return new Promise(function (resolve, reject) {
        fallbackTimer = setTimeout(function () {
          gaveUp = true;
          entry.backgrounded = true;
          markDegraded(req.id, req.url, copy.at);
          bgTimer = setTimeout(function () {
            bgTimer = null;
            bgTimedOut = true;
            try { ctrl.abort(); } catch (_) { /* ignore */ }
          }, BG_WAIT_MS);
          resolve(fromCopy(copy, true));
        }, isLow() ? ANSWER_WAIT_LOW : ANSWER_WAIT);

        net.then(function (r) {
          if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
          if (!gaveUp) resolve(r);
          else clear();
        }, function (e) {
          if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
          if (bgTimer) { clearTimeout(bgTimer); bgTimer = null; }
          var callerOnlyAbort = ctrl.signal.aborted && !gaveUp;
          if (gaveUp) {
            if (!unloading && (bgTimedOut || !(e && isAbortErr(e) && !isEffectivelyOffline()))) {
              markOffline(req.id, req.url, copy.at);
            }
            clear();
            return;
          }
          if (unloading || callerOnlyAbort) return reject(e);
          markOffline(req.id, req.url, copy.at);
          resolve(fromCopy(copy, true));
        });
      });
    });

    entry.promise.then(function () {
      if (!entry.backgrounded) setTimeout(clear, 0);
      else clear();
    }, clear);

    return entry;
  }

  function attachCaller(entry, callerSignal) {
    entry.waiters++;
    return new Promise(function (resolve, reject) {
      var done = false;
      function onAbort() {
        if (done) return;
        done = true;
        entry.waiters--;
        reject(makeAbortError(callerSignal));
        if (entry.waiters <= 0 && !entry.backgrounded && !entry.settled) {
          try { entry.ctrl.abort(); } catch (_) { /* ignore */ }
          if (inFlight[entry.id] === entry) delete inFlight[entry.id];
        }
      }
      if (callerSignal) {
        if (callerSignal.aborted) {
          entry.waiters--;
          return reject(makeAbortError(callerSignal));
        }
        callerSignal.addEventListener('abort', onAbort, { once: true });
      }
      entry.promise.then(function (res) {
        if (callerSignal) callerSignal.removeEventListener('abort', onAbort);
        if (done) return;
        done = true;
        entry.waiters--;
        try { resolve(res.clone()); } catch (_) { resolve(res); }
      }, function (err) {
        if (callerSignal) callerSignal.removeEventListener('abort', onAbort);
        if (done) return;
        done = true;
        entry.waiters--;
        reject(err);
      });
    });
  }

  window.fetch = function (input, init) {
    var req = wanted(input, init);
    if (!req) return realFetch(input, init);
    var callerSignal = init && init.signal;
    if (callerSignal && callerSignal.aborted) {
      return Promise.reject(makeAbortError(callerSignal));
    }
    var entry = inFlight[req.id] || startShared(req, init);
    return attachCaller(entry, callerSignal);
  };

  // ── low data ──
  function measured(ms) {
    if (!Number.isFinite(ms) || ms < 0) return;
    state.slow.push(ms);
    if (state.slow.length > 6) state.slow.shift();
    if (document.documentElement) {
      var was = document.documentElement.classList.contains('low-data');
      if (isLow() !== was) applyLow();
    }
  }
  function choice() { return local(LOW_KEY) || 'auto'; }
  function isLow() {
    var c = choice();
    if (c !== 'auto') return c === 'on';
    var n = typeof navigator !== 'undefined' && navigator.connection;
    if (n && (n.saveData || /2g/.test(n.effectiveType || ''))) return true;
    return state.slow.length >= 3 && state.slow.slice(-3).every(function (ms) { return ms > 2500; });
  }
  function applyLow() {
    var low = isLow();
    window.EAMS_LOW_BANDWIDTH = low;
    if (document.documentElement) document.documentElement.classList.toggle('low-data', low);
    emit('muster:low-data', { low: low });
  }

  // ── outbox ──
  var waiting = [], sending = false, soon = null;
  function readOutbox() {
    return run('outbox', 'readonly', function (s) { return s.getAll(); }).then(function (rows) {
      var me = userId();
      waiting = (rows || []).filter(function (r) { return r.user === me; });
      if (!waiting.length) state.outboxAuthExpired = false;
      paint();
      return waiting;
    }).catch(function () { return waiting; });
  }
  /** Keeps one POST until there is network. The same `key` replaces an older one. */
  function queue(o) {
    var me = userId();
    var row = { key: me + '|' + o.key, user: me, path: o.path, body: o.body, label: o.label, at: Date.now(), error: '' };
    state.outboxBackoff = 0;
    state.outboxNextAt = 0;
    return run('outbox', 'readwrite', function (s) { return s.put(row); })
      .then(readOutbox)
      .then(function () {
        if (!state.probeInFlight && !state.probeTimer) scheduleProbe();
        return row;
      });
  }
  function drop(k) {
    return run('outbox', 'readwrite', function (s) { return s.delete(k); }).then(readOutbox);
  }
  function find(k) {
    var target = userId() + '|' + k;
    return waiting.filter(function (r) { return r.key === target; })[0] || null;
  }
  function sendSoon(delayMs) {
    if (soon) return;
    soon = setTimeout(function () {
      soon = null;
      sendAll();
    }, typeof delayMs === 'number' ? delayMs : 800);
  }
  function bumpOutboxBackoff(retryAfterHeader) {
    var waitMs = 0;
    if (retryAfterHeader) {
      var secs = Number(retryAfterHeader);
      if (Number.isFinite(secs) && secs > 0) waitMs = Math.min(OUTBOX_CAP_MS, secs * 1000);
    }
    state.outboxBackoff = state.outboxBackoff + 1;
    if (!waitMs) waitMs = computeBackoffMs(state.outboxBackoff, OUTBOX_BASE_MS, OUTBOX_CAP_MS, 0);
    state.outboxNextAt = Date.now() + waitMs;
  }
  function sendAll(manual) {
    if (sending) return Promise.resolve();
    if (!session('eams_token')) {
      if (waiting.some(function (r) { return !r.error; })) {
        state.outboxAuthExpired = true;
        paint();
      }
      return Promise.resolve();
    }
    if (!manual && state.outboxNextAt > Date.now()) return Promise.resolve();
    if (!manual && isEffectivelyOffline()) {
      probeNow(false);
      return Promise.resolve();
    }
    sending = true;
    state.outboxAuthExpired = false;
    var work = function () {
      return readOutbox().then(function (rows) {
        return rows.filter(function (r) { return !r.error; }).reduce(function (p, row) {
          return p.then(function (go) { return go === false ? false : sendOne(row); });
        }, Promise.resolve());
      });
    };
    var p = (typeof navigator !== 'undefined' && navigator.locks)
      ? navigator.locks.request('muster-outbox', { ifAvailable: true }, function (l) { return l ? work() : null; })
      : work();
    return Promise.resolve(p).catch(function () {}).then(function () { sending = false; paint(); });
  }
  function sendOne(row) {
    if (row.user !== userId()) return Promise.resolve(false);
    var stop = new AbortController(), timer = setTimeout(function () { try { stop.abort(); } catch (_) { /* ignore */ } }, 30000);
    var headers = authHeaders({ 'Content-Type': 'application/json' });
    var body = JSON.stringify(Object.assign({}, row.body, { queuedMs: Date.now() - row.at }));
    return realFetch(row.path, { method: 'POST', signal: stop.signal, headers: headers, body: body })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          clearTimeout(timer);
          if (r.ok && !d.error) {
            state.outboxBackoff = 0;
            state.outboxNextAt = 0;
            state.outboxAuthExpired = false;
            return drop(row.key).then(function () {
              onReachable(false);
              tell('Sent: ' + row.label, 'success');
              emit('muster:sent', { key: row.key.slice(row.user.length + 1), data: d });
            });
          }
          if (r.status === 401) {
            state.outboxAuthExpired = true;
            onReachable(false);
            return false;
          }
          if (r.status === 429 || r.status >= 500) {
            bumpOutboxBackoff(r.headers && r.headers.get && r.headers.get('Retry-After'));
            if (r.status === 502 || r.status === 504) markOffline(null, row.path, 0);
            return false;
          }
          row.error = d.error || 'The server refused it.';
          return run('outbox', 'readwrite', function (s) { return s.put(row); }).then(readOutbox);
        });
      })
      .catch(function () {
        clearTimeout(timer);
        bumpOutboxBackoff(null);
        if (!unloading) markOffline(null, row.path, 0);
        return false;
      });
  }

  // ── status bar on the page (pure DOM, zero innerHTML) ──
  var bar = null;
  function clock(ms) {
    return new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toUpperCase();
  }
  function button(act, text, opts) {
    var b = document.createElement('button');
    b.type = 'button';
    b.dataset.net = act;
    b.textContent = text;
    if (opts && opts.disabled) b.disabled = true;
    if (opts && opts.key) b.dataset.key = opts.key;
    if (opts && opts.aria) b.setAttribute('aria-label', opts.aria);
    return b;
  }
  function injectStyle() {
    if (document.getElementById('muster-net-style')) return;
    var st = document.createElement('style');
    st.id = 'muster-net-style';
    st.textContent =
      '#muster-net,#muster-net *{box-sizing:border-box}' +
      '#muster-net{position:fixed;left:50%;transform:translateX(-50%);top:8px;z-index:9000;width:min(600px,calc(100vw - 24px));background:#1a2e1a;color:#fff;border-radius:14px;padding:6px 14px;font-size:13px;line-height:1.4;box-shadow:0 6px 20px rgba(0,0,0,.22);border:1px solid rgba(255,255,255,.12)}' +
      '#muster-net[hidden]{display:none}' +
      '#muster-net[data-state="offline"]{background:#2a1919;border-color:rgba(239,68,68,.45)}' +
      '#muster-net[data-state="recovered"]{background:#14532d;border-color:rgba(74,222,128,.45)}' +
      '#muster-net p{display:flex;align-items:center;gap:10px;margin:0;padding:4px 0}' +
      '#muster-net .mn-dot{flex:none;width:8px;height:8px;border-radius:50%;background:#f59e0b}' +
      '#muster-net[data-state="offline"] .mn-dot{background:#ef4444}' +
      '#muster-net[data-state="reconnecting"] .mn-dot{background:#f59e0b;animation:mn-pulse 1.2s ease-in-out infinite}' +
      '#muster-net[data-state="recovered"] .mn-dot{background:#4ade80}' +
      '#muster-net .mn-txt{flex:1;min-width:0}' +
      '#muster-net .mn-acts{display:flex;align-items:center;gap:6px;flex:none}' +
      '#muster-net button{flex:none;border:1px solid rgba(255,255,255,.45);background:none;color:#fff;font:inherit;font-weight:600;border-radius:16px;padding:5px 12px;min-height:32px;cursor:pointer}' +
      '#muster-net button:disabled{opacity:.65;cursor:default}' +
      '#muster-net button:focus-visible{outline:2px solid #fff;outline-offset:2px}' +
      '#muster-net button[data-net="dismiss"]{padding:4px 9px;border-color:rgba(255,255,255,.3)}' +
      '@keyframes mn-pulse{0%,100%{opacity:1}50%{opacity:.35}}' +
      '@media(prefers-reduced-motion:reduce){#muster-net[data-state="reconnecting"] .mn-dot{animation:none}}' +
      '@media(max-width:768px){#muster-net{top:60px;font-size:12.5px;padding:4px 12px}#muster-net button{min-height:36px;padding:6px 12px}}' +
      '.low-data *,.low-data *::before,.low-data *::after{animation:none!important;transition:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important}';
    document.head.appendChild(st);
  }
  function onBarClick(e) {
    var b = e.target.closest('[data-net]');
    if (!b || b.disabled) return;
    var act = b.dataset.net;
    if (act === 'retry') {
      state.attempt = 0;
      probeNow(true);
    } else if (act === 'reload') {
      var changedUrls = staleKeys().filter(function (id) { return state.stale[id] && state.stale[id].changed; }).map(function (id) { return state.stale[id].url; }).filter(Boolean);
      if (changedUrls.length) {
        var claimed = false;
        emit('muster:fresh-data', { urls: changedUrls, manual: true, claim: function () { claimed = true; } });
        if (!claimed) location.reload();
      } else {
        location.reload();
      }
    } else if (act === 'dismiss') {
      clearAllStale();
      syncConn();
      paint();
    } else if (act === 'send') {
      b.disabled = true;
      b.textContent = 'Sending…';
      sendAll(true);
    } else if (act === 'drop') {
      drop(b.dataset.key);
    }
  }
  function paint() {
    if (typeof document === 'undefined' || !document.body) return;
    syncConn();
    var refused = waiting.filter(function (r) { return r.error; });
    var open = waiting.length - refused.length;
    var off = isEffectivelyOffline();
    var checking = Boolean(state.probeInFlight || state.revalidating);
    var changedReady = hasChangedStale();
    var lines = [];

    if (off) {
      var secs = state.nextProbeAt ? Math.max(0, Math.ceil((state.nextProbeAt - Date.now()) / 1000)) : 0;
      var msg = 'No network.';
      if (state.savedAt) msg += ' Showing what was saved at ' + clock(state.savedAt) + '.';
      if (checking) msg += ' Checking connection…';
      else if (secs > 0) msg += ' Reconnecting in ' + secs + 's…';
      lines.push([msg, [button('retry', checking ? 'Checking…' : 'Retry now', { disabled: checking })], true]);
    } else if (state.savedAt) {
      // BUG-064: Do not show a "Back online" banner on a working connection unless a real offline state occurred
      if (changedReady && state.wasOffline) {
        lines.push([
          'Back online. Newer data is ready (shown from ' + clock(state.savedAt) + ').',
          [button('reload', 'Refresh'), button('dismiss', '×', { aria: 'Dismiss network banner' })],
          true
        ]);
      } else if (!changedReady) {
        lines.push([
          'Weak network. Showing what was saved at ' + clock(state.savedAt) + '.' + (checking ? ' Checking for updates…' : ''),
          [button('retry', checking ? 'Checking…' : 'Retry now', { disabled: checking })],
          true
        ]);
      }
    } else if (state.conn === 'recovered') {
      lines.push(['Back online. Up to date.', [], true]);
    }

    if (open) {
      if (state.outboxAuthExpired) {
        lines.push([
          open + ' attendance sheet' + (open === 1 ? ' is' : 's are') + ' waiting on this device. Sign in again to send it.',
          [],
          false
        ]);
      } else {
        lines.push([
          open + ' attendance sheet' + (open === 1 ? ' is' : 's are') + ' kept on this device and will be sent when there is network.',
          [button('send', sending ? 'Sending…' : 'Send now', { disabled: sending || checking })],
          false
        ]);
      }
    }
    refused.forEach(function (r) {
      lines.push([r.label + ' was not accepted: ' + r.error, [button('drop', 'Remove', { key: r.key })], false]);
    });

    if (!lines.length) {
      if (bar) bar.hidden = true;
      return;
    }
    if (!bar) {
      injectStyle();
      bar = document.createElement('div');
      bar.id = 'muster-net';
      bar.setAttribute('role', 'status');
      bar.setAttribute('aria-live', 'polite');
      bar.setAttribute('aria-atomic', 'true');
      document.body.appendChild(bar);
      bar.addEventListener('click', onBarClick);
    }
    bar.dataset.state = state.conn;
    bar.hidden = false;
    bar.textContent = '';
    lines.forEach(function (l) {
      var p = document.createElement('p');
      if (l[2]) {
        var dot = document.createElement('span');
        dot.className = 'mn-dot';
        dot.setAttribute('aria-hidden', 'true');
        p.appendChild(dot);
      }
      var s = document.createElement('span');
      s.className = 'mn-txt';
      s.textContent = l[0];
      p.appendChild(s);
      if (l[1] && l[1].length) {
        var acts = document.createElement('span');
        acts.className = 'mn-acts';
        l[1].forEach(function (btn) { acts.appendChild(btn); });
        p.appendChild(acts);
      }
      bar.appendChild(p);
    });
  }

  // ── browser lifecycle events ──
  window.addEventListener('pagehide', function () {
    unloading = true;
    stopTimers();
    if (state.probeCtrl) { try { state.probeCtrl.abort(); } catch (_) { /* ignore */ } }
  });
  window.addEventListener('beforeunload', function () { unloading = true; });
  window.addEventListener('pageshow', function () {
    unloading = false;
    if (isEffectivelyOffline() || hasStale()) probeNow(false);
  });
  window.addEventListener('online', function () {
    // Never trust `online` blindly (Wi-Fi captive portals / server restarts): verify with /healthz first
    state.attempt = 0;
    probeNow(true);
  });
  window.addEventListener('offline', function () {
    state.lastOfflineEventAt = Date.now();
    markOffline(null, '', 0);
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', function () {
      if (!isBrowserHidden()) {
        if (isEffectivelyOffline() || hasStale()) probeNow(false);
        else if (waiting.some(function (r) { return !r.error; })) sendAll();
      } else if (state.countdownTimer) {
        clearInterval(state.countdownTimer);
        state.countdownTimer = null;
      }
    });
  }
  window.addEventListener('focus', function () {
    if (isEffectivelyOffline() || hasStale()) probeNow(false);
  });
  setInterval(function () {
    if (unloading || isBrowserHidden()) return;
    if (waiting.some(function (r) { return !r.error; }) && !state.outboxAuthExpired) sendAll();
  }, 30000);

  function begin() {
    applyLow();
    readOutbox().then(function () { if (waiting.length) sendAll(); });
    if (typeof navigator !== 'undefined' && navigator.connection && navigator.connection.addEventListener) {
      navigator.connection.addEventListener('change', applyLow);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin);
  else begin();

  if ('serviceWorker' in navigator) window.addEventListener('load', function () {
    navigator.serviceWorker.register('/muster-sw.js', { scope: '/' }).then(function () { return navigator.serviceWorker.ready; }).then(function (reg) {
      // Let the first visit count: the worker was not there yet when these files were loaded
      setTimeout(function () {
        var files = Array.from(document.querySelectorAll('script[src],link[rel=stylesheet][href]'), function (el) { return el.src || el.href; });
        if (reg.active) reg.active.postMessage({ type: 'keep', page: location.pathname, files: files });
      }, 1500);
    }).catch(function () {});
  });

  window.MusterNet = {
    queue: queue,
    find: find,
    drop: function (k) { return drop(userId() + '|' + k); },
    sendAll: function () { return sendAll(true); },
    waiting: function () { return waiting.slice(); },
    isLow: isLow,
    lowChoice: choice,
    setLow: function (v) { local(LOW_KEY, v); applyLow(); },
    /** Time between two questions to the server: three times as long on a poor network. */
    every: function (ms) { return isLow() ? ms * 3 : ms; },
    /** True for an error that means "the server was not reached", not "the server said no". */
    isOffline: function (e) {
      return !e || (!e.status && (navigator.onLine === false || /failed to fetch|networkerror|load failed|network|abort|timed? ?out|too long|connection/i.test(String(e.message || ''))));
    },
    probeNow: function () { return probeNow(true); },
    revalidateStale: revalidateStale,
    reportOffline: function () { markOffline(null, '', 0); },
    reportOnline: function () { if (state.offline) onReachable(false); },
    getState: function () {
      return {
        conn: state.conn,
        offline: isEffectivelyOffline(),
        savedAt: state.savedAt,
        staleCount: staleKeys().length,
        attempt: state.attempt,
        nextProbeAt: state.nextProbeAt
      };
    }
  };
})();
