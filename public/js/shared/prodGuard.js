/**
 * public/js/shared/prodGuard.js
 * Production-only browser hardening:
 *  1. Disables browser right-click menu and DevTools keyboard shortcuts (F12, Ctrl+Shift+I/J/C/K, Ctrl+U, Cmd+Opt+I/J/C/K/U).
 *  2. Detects when DevTools is opened, triggers a 2-hour server-side API block for the system,
 *     clears client session state, and redirects to /index.html showing the DevToolsBlocked screen.
 *  3. Detects active third-party browser extensions modifying/injecting into the page,
 *     restricts the page UI/API calls, and displays a popup asking the user to disable extensions and refresh.
 *
 * Strictly inactive unless <meta name="muster-env" content="production"> is present.
 */
(function (window, document) {
  'use strict';

  var envMeta = document.querySelector('meta[name="muster-env"]');
  if (!envMeta || envMeta.getAttribute('content') !== 'production') {
    return;
  }

  var LOCK_DURATION_MS = 2 * 60 * 60 * 1000;
  var LS_LOCK_KEY = 'muster_devtools_lock_until';
  var SS_FP_KEY = 'eams_fp_cache';
  var EXT_OVERLAY_ID = 'muster-ext-restrict-overlay';

  var lockTriggered = false;
  var extensionRestricted = false;
  var extensionReported = false;
  var countdownTimer = null;

  function getDeviceId() {
    try {
      var id = localStorage.getItem('eams_device_id') || localStorage.getItem('eams_device_install_id');
      if (!id) {
        id = (window.crypto && window.crypto.randomUUID)
          ? window.crypto.randomUUID()
          : ('dev_' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36));
        localStorage.setItem('eams_device_id', id);
        localStorage.setItem('eams_device_install_id', id);
      }
      return id;
    } catch (_) {
      return '';
    }
  }

  function computeFallbackFpHex(str) {
    if (window.crypto && window.crypto.subtle && typeof TextEncoder !== 'undefined') {
      return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)).then(function (buf) {
        return Array.from(new Uint8Array(buf)).map(function (b) {
          return b.toString(16).padStart(2, '0');
        }).join('');
      });
    }
    return Promise.resolve('');
  }

  function resolveFingerprintHash() {
    try {
      if (window.__MUSTER_FP_HASH) return Promise.resolve(window.__MUSTER_FP_HASH);
      var cached = sessionStorage.getItem(SS_FP_KEY);
      if (cached) {
        window.__MUSTER_FP_HASH = cached;
        return Promise.resolve(cached);
      }
      if (window.DeviceKey && typeof window.DeviceKey.getFingerprintHash === 'function') {
        return window.DeviceKey.getFingerprintHash().then(function (h) {
          if (h) {
            window.__MUSTER_FP_HASH = h;
            try { sessionStorage.setItem(SS_FP_KEY, h); } catch (_) {}
          }
          return h || '';
        }).catch(function () { return ''; });
      }
      var raw = [
        navigator.platform || '',
        window.screen ? (screen.width + 'x' + screen.height + 'x' + screen.colorDepth) : '',
        (window.Intl && Intl.DateTimeFormat) ? Intl.DateTimeFormat().resolvedOptions().timeZone : '',
        navigator.language || '',
        navigator.hardwareConcurrency || 1
      ].join('|');
      return computeFallbackFpHex(raw).then(function (h) {
        if (h) {
          window.__MUSTER_FP_HASH = h;
          try { sessionStorage.setItem(SS_FP_KEY, h); } catch (_) {}
        }
        return h || '';
      }).catch(function () { return ''; });
    } catch (_) {
      return Promise.resolve('');
    }
  }

  function isOnIndexPage() {
    var p = (window.location.pathname || '/').toLowerCase();
    return p === '/' || p === '/index.html';
  }

  function getServerMetaBlockUntil() {
    var m = document.querySelector('meta[name="muster-sys-block"]');
    if (!m) return 0;
    var n = Number(m.getAttribute('content'));
    return Number.isFinite(n) ? n : 0;
  }

  function getLocalLockUntil() {
    var metaUntil = getServerMetaBlockUntil();
    var lsUntil = 0;
    try {
      lsUntil = Number(localStorage.getItem(LS_LOCK_KEY) || 0);
      if (!Number.isFinite(lsUntil)) lsUntil = 0;
    } catch (_) {}
    return Math.max(metaUntil, lsUntil);
  }

  function setLocalLockUntil(untilMs) {
    try {
      localStorage.setItem(LS_LOCK_KEY, String(untilMs));
    } catch (_) {}
  }

  function clearLocalLock() {
    try {
      localStorage.removeItem(LS_LOCK_KEY);
    } catch (_) {}
  }

  function formatCountdown(totalSec) {
    var s = Math.max(0, Math.floor(totalSec));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
  }

  function clearClientSession() {
    try {
      sessionStorage.removeItem('eams_token');
      sessionStorage.removeItem('eams_user');
      sessionStorage.removeItem('eams_access');
      sessionStorage.removeItem('eams_mustChangePw');
      sessionStorage.removeItem('eams_pw_change_token');
      sessionStorage.removeItem('eams_pw_change_user');
    } catch (_) {}
  }

  function showIndexBlockedScreen(untilMs) {
    if (!isOnIndexPage()) return;
    window.__MUSTER_DEVTOOLS_LOCKED = true;

    function applyScreen() {
      var screenEl = document.getElementById('dt-blocked-screen');
      if (!screenEl) return;

      if (document.body) {
        document.body.classList.add('muster-dt-locked');
      }
      var mainLp = document.querySelector('main.lp');
      if (mainLp) {
        mainLp.setAttribute('aria-hidden', 'true');
        mainLp.inert = true;
      }
      var bootWiz = document.getElementById('m-bootstrap-wizard');
      if (bootWiz) {
        bootWiz.style.display = 'none';
        bootWiz.inert = true;
      }

      screenEl.hidden = false;
      screenEl.classList.add('open');

      var refreshBtn = document.getElementById('dt-refresh-btn');
      if (refreshBtn && !refreshBtn.dataset.boundProdGuard) {
        refreshBtn.dataset.boundProdGuard = '1';
        refreshBtn.addEventListener('click', function () {
          window.location.reload();
        });
      }

      var countdownBox = document.getElementById('dt-lock-countdown');
      var timerEl = document.getElementById('dt-lock-timer');
      if (countdownBox && timerEl && untilMs && untilMs > Date.now()) {
        countdownBox.hidden = false;
        var updateTick = function () {
          var remSec = Math.ceil((untilMs - Date.now()) / 1000);
          if (remSec <= 0) {
            if (countdownTimer) clearInterval(countdownTimer);
            timerEl.textContent = '00:00:00';
            verifyServerBlockStatus();
            return;
          }
          timerEl.textContent = formatCountdown(remSec);
        };
        if (countdownTimer) clearInterval(countdownTimer);
        updateTick();
        countdownTimer = setInterval(updateTick, 1000);
      }
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', applyScreen, { once: true });
    } else {
      applyScreen();
    }
  }

  function triggerDevtoolsLock(signal) {
    if (lockTriggered) return;
    lockTriggered = true;
    window.__MUSTER_DEVTOOLS_LOCKED = true;

    var untilMs = Date.now() + LOCK_DURATION_MS;
    setLocalLockUntil(untilMs);

    var tok = '';
    try { tok = sessionStorage.getItem('eams_token') || ''; } catch (_) {}
    clearClientSession();

    var devId = getDeviceId();
    resolveFingerprintHash().then(function (fp) {
      var headers = { 'Content-Type': 'application/json' };
      if (devId) headers['X-Device-Id'] = devId;
      if (fp) headers['X-Device-Fingerprint'] = fp;
      if (tok) headers['Authorization'] = 'Bearer ' + tok;

      var payload = JSON.stringify({
        deviceId: devId,
        fingerprintHash: fp,
        pagePath: String(window.location.pathname || '/').slice(0, 200),
        signal: String(signal || 'devtools_open').slice(0, 120),
      });

      var postPromise;
      try {
        postPromise = fetch('/api/security/devtools-detected', {
          method: 'POST',
          headers: headers,
          body: payload,
          keepalive: true,
          credentials: 'same-origin',
        }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      } catch (_) {
        postPromise = Promise.resolve(null);
      }

      var waitLimit = new Promise(function (resolve) { setTimeout(resolve, 350); });
      Promise.race([postPromise, waitLimit]).then(function (resData) {
        if (resData && resData.blockedUntil) {
          var serverUntil = Date.parse(resData.blockedUntil);
          if (Number.isFinite(serverUntil) && serverUntil > untilMs) {
            untilMs = serverUntil;
            setLocalLockUntil(untilMs);
          }
        }
        if (isOnIndexPage()) {
          showIndexBlockedScreen(untilMs);
        } else {
          window.location.replace('/index.html?lock=devtools');
        }
      });
    });
  }

  function verifyServerBlockStatus() {
    var devId = getDeviceId();
    return resolveFingerprintHash().then(function (fp) {
      var headers = {};
      if (devId) headers['X-Device-Id'] = devId;
      if (fp) headers['X-Device-Fingerprint'] = fp;
      return fetch('/api/security/block-status?_t=' + Date.now(), {
        method: 'GET',
        headers: headers,
        cache: 'no-store',
        credentials: 'same-origin',
      })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (!data) return null;
          if (data.blocked) {
            var untilMs = data.blockedUntil ? Date.parse(data.blockedUntil) : (Date.now() + (Number(data.remainingSeconds || 7200) * 1000));
            setLocalLockUntil(untilMs);
            clearClientSession();
            if (isOnIndexPage()) {
              showIndexBlockedScreen(untilMs);
            } else {
              window.location.replace('/index.html?lock=devtools');
            }
          } else {
            var localUntil = getLocalLockUntil();
            if (localUntil && localUntil <= Date.now()) {
              clearLocalLock();
            }
            if (isOnIndexPage() && window.__MUSTER_DEVTOOLS_LOCKED && !lockTriggered && !getServerMetaBlockUntil() && localUntil <= Date.now()) {
              window.location.replace('/index.html');
            }
          }
          return data;
        })
        .catch(function () { return null; });
    });
  }

  // ── 1. Strict Right-Click & DevTools Shortcut Blocking ─────────────────
  window.addEventListener('contextmenu', function (e) {
    e.preventDefault();
  }, { capture: true });

  window.addEventListener('keydown', function (e) {
    var key = String(e.key || '').toUpperCase();
    var code = String(e.code || '').toUpperCase();
    var isF12 = key === 'F12' || code === 'F12' || e.keyCode === 123;
    var isCtrlShiftDev = (e.ctrlKey || e.metaKey) && e.shiftKey && (key === 'I' || key === 'J' || key === 'C' || key === 'K' || key === 'M');
    var isMacOptDev = e.metaKey && e.altKey && (key === 'I' || key === 'J' || key === 'C' || key === 'K' || key === 'U');
    var isViewSource = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && key === 'U';

    if (isF12 || isCtrlShiftDev || isMacOptDev || isViewSource) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      return false;
    }
  }, { capture: true });

  // ── 2. Multi-Signal DevTools Open Detection ────────────────────────────
  function probeDebuggerPause() {
    if (document.hidden) return false;
    var t0 = performance.now();
    // eslint-disable-next-line no-debugger
    debugger;
    var dt1 = performance.now() - t0;
    if (dt1 <= 85) return false;
    var t1 = performance.now();
    // eslint-disable-next-line no-debugger
    debugger;
    var dt2 = performance.now() - t1;
    return dt2 > 45;
  }

  function probeConsoleInspection() {
    if (document.hidden) return false;
    var inspected = false;
    try {
      var probe = new Error(' ');
      Object.defineProperty(probe, 'stack', {
        configurable: true,
        get: function () {
          inspected = true;
          return '';
        },
      });
      if (typeof console !== 'undefined' && typeof console.debug === 'function') {
        console.debug(probe);
      }
    } catch (_) {}
    return inspected;
  }

  function checkViewportDelta() {
    if (document.hidden) return false;
    if (window.outerWidth === 0 || window.innerWidth === 0) return false;
    var dw = window.outerWidth - window.innerWidth;
    var dh = window.outerHeight - window.innerHeight;
    return dw > 210 || dh > 210;
  }

  var consecutiveConsoleHits = 0;
  function runDevToolsCheck() {
    if (lockTriggered || document.hidden) return;
    if (checkViewportDelta()) {
      if (probeDebuggerPause() || probeConsoleInspection()) {
        triggerDevtoolsLock('viewport+probe');
        return;
      }
    }
    if (probeConsoleInspection()) {
      consecutiveConsoleHits++;
      if (consecutiveConsoleHits >= 2 || probeDebuggerPause()) {
        triggerDevtoolsLock('console_probe');
        return;
      }
    } else {
      consecutiveConsoleHits = 0;
    }
    if (probeDebuggerPause()) {
      triggerDevtoolsLock('debugger_pause');
    }
  }

  // ── 3. Third-Party Extension Detection & High Restriction ──────────────
  var ALLOWED_SCRIPT_HOSTS = [
    window.location.origin,
    'https://cdnjs.cloudflare.com/ajax/libs/xlsx/',
    'https://unpkg.com/qrcode-generator@1.4.4/',
    'https://unpkg.com/leaflet@1.9.4/',
  ];
  var ALLOWED_STYLE_HOSTS = [
    window.location.origin,
    'https://fonts.googleapis.com',
    'https://unpkg.com/leaflet@1.9.4/',
  ];
  var ALLOWED_CUSTOM_TAGS = { 'RE-ICON': true };
  var ALLOWED_SHADOW_IDS = {
    'muster-ext-restrict-overlay': true,
    'dt-blocked-screen': true,
  };
  var EXT_URI_RE = /(?:chrome|moz|safari|safari-web|edge)-extension:\/\//i;
  var EXT_TAG_RE = /^(?:GRAMMARLY-|PLASMO-|LASTPASS-|BITWARDEN-|DASHLANE-|DARKREADER|WAPPALYZER|HONEY-)/i;
  var EXT_ATTRS = [
    'data-new-gr-c-s-check-loaded',
    'data-gr-ext-installed',
    'data-grammarly-shadow-root',
    'data-lt-installed',
    'data-lastpass-icon-added',
    'data-bitwarden-watching',
    'data-darkreader-mode',
    'data-darkreader-scheme',
    'data-dashlane-rid',
    'data-1p-ignore',
    'data-honey-extension',
  ];

  function isAllowedUrl(url, allowlist) {
    if (!url || typeof url !== 'string') return true;
    var trimmed = url.trim();
    if (!trimmed || trimmed.charAt(0) === '/' || trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('#')) {
      return true;
    }
    for (var i = 0; i < allowlist.length; i++) {
      if (trimmed.indexOf(allowlist[i]) === 0) return true;
    }
    return false;
  }

  function inspectNodeForExtension(node) {
    if (!node || node.nodeType !== 1) return null;
    if (node.id === EXT_OVERLAY_ID || node.id === 'dt-blocked-screen') return null;

    var tag = String(node.tagName || '').toUpperCase();
    if (EXT_TAG_RE.test(tag)) {
      return 'tag:' + tag.toLowerCase();
    }
    if (tag.indexOf('-') !== -1 && !ALLOWED_CUSTOM_TAGS[tag] && tag.indexOf('MUSTER-') !== 0) {
      return 'custom-tag:' + tag.toLowerCase();
    }

    if (node.parentNode === document.documentElement && tag !== 'HEAD' && tag !== 'BODY') {
      return 'root-child:' + tag.toLowerCase();
    }

    if (node.shadowRoot && !ALLOWED_SHADOW_IDS[node.id]) {
      return 'shadow-root:' + (node.id || tag.toLowerCase());
    }

    if (node.classList && node.classList.contains('darkreader')) {
      return 'style:darkreader';
    }

    for (var a = 0; a < EXT_ATTRS.length; a++) {
      if (node.hasAttribute && node.hasAttribute(EXT_ATTRS[a])) {
        return 'attr:' + EXT_ATTRS[a];
      }
    }

    var src = node.getAttribute ? (node.getAttribute('src') || '') : '';
    var href = node.getAttribute ? (node.getAttribute('href') || '') : '';
    if (EXT_URI_RE.test(src) || EXT_URI_RE.test(href)) {
      return 'ext-uri:' + tag.toLowerCase();
    }
    if (tag === 'SCRIPT' && src && !isAllowedUrl(src, ALLOWED_SCRIPT_HOSTS)) {
      return 'ext-script:' + src.slice(0, 60);
    }
    if (tag === 'LINK') {
      var rel = String(node.getAttribute('rel') || '').toLowerCase();
      if (rel === 'stylesheet' && href && !isAllowedUrl(href, ALLOWED_STYLE_HOSTS)) {
        return 'ext-style:' + href.slice(0, 60);
      }
    }
    if (tag === 'IFRAME' && src && !isAllowedUrl(src, [window.location.origin])) {
      return 'ext-iframe';
    }

    return null;
  }

  function renderExtensionRestrictionOverlay() {
    if (!document.body) return;
    var existing = document.getElementById(EXT_OVERLAY_ID);
    if (existing) return;

    document.body.classList.add('muster-ext-restricted');
    Array.prototype.forEach.call(document.body.children, function (child) {
      if (child && child.id !== EXT_OVERLAY_ID) {
        try {
          child.setAttribute('aria-hidden', 'true');
          child.inert = true;
        } catch (_) {}
      }
    });

    var overlay = document.createElement('div');
    overlay.id = EXT_OVERLAY_ID;
    overlay.className = 'muster-ext-overlay';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'muster-ext-title');

    overlay.innerHTML =
      '<div class="muster-ext-card">' +
        '<div class="muster-ext-icon">' +
          '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>' +
            '<line x1="12" y1="8" x2="12" y2="12"></line>' +
            '<line x1="12" y1="16" x2="12.01" y2="16"></line>' +
          '</svg>' +
        '</div>' +
        '<div class="muster-ext-badge">Extension Restriction</div>' +
        '<h2 id="muster-ext-title">Third-Party Browser Extension Detected</h2>' +
        '<p class="muster-ext-desc">An active browser extension is running on this page. For security and data integrity, access is restricted while extensions are enabled.</p>' +
        '<ol class="muster-ext-steps">' +
          '<li>Click the <strong>Extensions</strong> puzzle icon in your browser toolbar.</li>' +
          '<li>Disable active extensions for this site (or pause them globally).</li>' +
          '<li>Click <strong>Refresh Page</strong> below to resume safely.</li>' +
        '</ol>' +
        '<button type="button" id="muster-ext-refresh-btn" class="muster-ext-btn">Refresh Page</button>' +
        '<div class="muster-ext-foot">Muster Production Security Policy</div>' +
      '</div>';

    document.body.appendChild(overlay);
    var btn = document.getElementById('muster-ext-refresh-btn');
    if (btn) {
      btn.addEventListener('click', function () {
        window.location.reload();
      });
    }
  }

  function triggerExtensionRestriction(indicator) {
    if (lockTriggered) return;
    extensionRestricted = true;
    window.__MUSTER_EXTENSION_RESTRICTED = true;

    if (document.body) {
      renderExtensionRestrictionOverlay();
    } else {
      document.addEventListener('DOMContentLoaded', renderExtensionRestrictionOverlay, { once: true });
    }

    if (!extensionReported) {
      extensionReported = true;
      var tok = '';
      try { tok = sessionStorage.getItem('eams_token') || ''; } catch (_) {}
      var devId = getDeviceId();
      var headers = { 'Content-Type': 'application/json' };
      if (devId) headers['X-Device-Id'] = devId;
      if (tok) headers['Authorization'] = 'Bearer ' + tok;
      try {
        fetch('/api/security/extension-detected', {
          method: 'POST',
          headers: headers,
          body: JSON.stringify({
            deviceId: devId,
            pagePath: String(window.location.pathname || '/').slice(0, 200),
            indicators: [String(indicator || 'dom_injection').slice(0, 120)],
          }),
          keepalive: true,
          credentials: 'same-origin',
        }).catch(function () {});
      } catch (_) {}
    }
  }

  function scanDomForExtensions() {
    if (extensionRestricted || lockTriggered) return;
    var rootMatch = inspectNodeForExtension(document.documentElement);
    if (rootMatch) {
      triggerExtensionRestriction(rootMatch);
      return;
    }
    var all = document.documentElement ? document.documentElement.querySelectorAll('*') : [];
    for (var i = 0; i < all.length; i++) {
      var hit = inspectNodeForExtension(all[i]);
      if (hit) {
        triggerExtensionRestriction(hit);
        return;
      }
    }
  }

  document.addEventListener('securitypolicyviolation', function (e) {
    var uri = String((e && (e.blockedURI || e.sourceFile)) || '');
    if (EXT_URI_RE.test(uri)) {
      triggerExtensionRestriction('csp:' + uri.slice(0, 60));
    }
  });

  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    var observer = new MutationObserver(function (mutations) {
      if (extensionRestricted && document.body && !document.getElementById(EXT_OVERLAY_ID)) {
        renderExtensionRestrictionOverlay();
        return;
      }
      if (extensionRestricted || lockTriggered) return;
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        if (m.type === 'attributes') {
          var attrHit = inspectNodeForExtension(m.target);
          if (attrHit) {
            triggerExtensionRestriction(attrHit);
            return;
          }
        } else if (m.addedNodes && m.addedNodes.length) {
          for (var j = 0; j < m.addedNodes.length; j++) {
            var added = m.addedNodes[j];
            var hit = inspectNodeForExtension(added);
            if (hit) {
              triggerExtensionRestriction(hit);
              return;
            }
            if (added.querySelectorAll) {
              var nested = added.querySelectorAll('*');
              for (var k = 0; k < nested.length; k++) {
                var nHit = inspectNodeForExtension(nested[k]);
                if (nHit) {
                  triggerExtensionRestriction(nHit);
                  return;
                }
              }
            }
          }
        }
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: EXT_ATTRS.concat(['src', 'href', 'class']),
    });
  }

  // ── 4. Boot Sequence ───────────────────────────────────────────────────
  resolveFingerprintHash();

  var existingLockUntil = getLocalLockUntil();
  if (existingLockUntil > Date.now()) {
    clearClientSession();
    if (isOnIndexPage()) {
      showIndexBlockedScreen(existingLockUntil);
    } else {
      window.location.replace('/index.html?lock=devtools');
      return;
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      scanDomForExtensions();
      verifyServerBlockStatus();
      setTimeout(runDevToolsCheck, 350);
    }, { once: true });
  } else {
    scanDomForExtensions();
    verifyServerBlockStatus();
    setTimeout(runDevToolsCheck, 350);
  }

  setInterval(runDevToolsCheck, 2000);
  window.addEventListener('resize', function () {
    setTimeout(runDevToolsCheck, 150);
  });

  window.MusterProdGuard = {
    isLocked: function () { return Boolean(lockTriggered || window.__MUSTER_DEVTOOLS_LOCKED); },
    isExtensionRestricted: function () { return Boolean(extensionRestricted || window.__MUSTER_EXTENSION_RESTRICTED); },
    getDeviceId: getDeviceId,
  };
})(window, document);
