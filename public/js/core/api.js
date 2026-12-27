// Centralized API Client with Adaptive Low-Bandwidth Timeout, SWR Cache, Auto-Retry, Session Tracking, 401/403/429/503 Handling, and In-Flight Deduplication

var _apiInFlight = new Map();
var _apiCache = new Map();
var _lowBandwidthBannerTimeout = null;
var API_CACHE_TTL_MS = 10 * 60 * 1000;
var API_CACHE_MAX_ENTRIES = 150;

function triggerForcePwModal(opts) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof window.showForcePwModal === 'function') {
    window.showForcePwModal(opts);
    return;
  }
  if (!window.__musterForcePwPromise) {
    window.__musterForcePwPromise = new Promise(function (resolve) {
      var s = document.createElement('script');
      s.src = '/js/core/forceChangePw.js';
      s.async = true;
      s.onload = function () { resolve(true); };
      s.onerror = function () {
        window.__musterForcePwPromise = null;
        resolve(false);
      };
      (document.head || document.documentElement).appendChild(s);
    });
  }
  window.__musterForcePwPromise.then(function () {
    if (typeof window.showForcePwModal === 'function') {
      window.showForcePwModal(opts);
    }
  });
}

/**
 * The server wants the person's own password before a restore or a role change (403 CONFIRM_PASSWORD).
 * Asks for it and answers the confirmation id to send with the request, or null when they pressed Cancel.
 */
var _askingPassword = null;
function askOwnPassword(use) {
  if (_askingPassword && use === 'roles') return _askingPassword; // several changes sent together ask once
  function ask(problem) {
    return window.showPopup({
      isPrompt: true, inputType: 'password', icon: 'lock', type: problem ? 'warn' : 'info',
      title: 'Confirm it is you', inputLabel: 'Your password', confirmText: 'Continue',
      message: (problem ? problem + ' ' : '') + (use === 'roles'
        ? 'Type your own password to change roles and page rights. You will not be asked again for 10 minutes.'
        : 'Type your own password to continue.')
    }).then(function (password) {
      if (password === null) return null;
      if (!password) return ask('The password is empty.');
      return fetch('/api/auth/confirm-password', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + (sessionStorage.getItem('eams_token') || ''), 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password, use: use })
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (r.ok && d.data) return d.data.confirmId;
          return ask(d.error || 'That did not go through.');
        });
      }, function () { return ask('No connection.'); });
    });
  }
  var asking = ask('');
  if (use === 'roles') {
    _askingPassword = asking;
    asking.then(function () { _askingPassword = null; }, function () { _askingPassword = null; });
  }
  return asking;
}

/** fetch for pages with their own request function: asks for the password when the server wants it, then sends again. */
function confirmFetch(url, options) {
  return fetch(url, options).then(function (r) {
    if (r.status !== 403) return r;
    return r.clone().json().catch(function () { return {}; }).then(function (d) {
      if (d.code !== 'CONFIRM_PASSWORD' || typeof window.showPopup !== 'function') return r;
      return askOwnPassword(d.use).then(function (id) {
        if (!id) return r;
        return fetch(url, Object.assign({}, options, { headers: Object.assign({}, options.headers, { 'X-Confirm-Id': id }) }));
      });
    });
  });
}

function cloneCachedPayload(cachedData) {
  if (Array.isArray(cachedData)) {
    return cachedData.slice();
  }
  if (cachedData && typeof cachedData === 'object') {
    return Object.assign({}, cachedData);
  }
  return cachedData;
}

function isNetworkOrTimeoutError(err, timedOut, callerAborted) {
  if (callerAborted || !err) return false;
  if (err.status || err.isHttpError || err.isParseError) return false;
  if (timedOut) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (err instanceof TypeError) return true;
  if (err.name === 'AbortError') return true;
  if (typeof err.message === 'string' && /request timeout/i.test(err.message)) return true;
  return false;
}

function isLowBandwidthEnvironment() {
  try {
    if (typeof window !== 'undefined') {
      if (window.EAMS_LOW_BANDWIDTH === true) return true;
      if (sessionStorage.getItem('eams_low_bandwidth') === '1') return true;
    }
    if (typeof navigator !== 'undefined' && navigator.connection) {
      var c = navigator.connection;
      var eff = (c.effectiveType || '').toLowerCase();
      if (eff === 'slow-2g' || eff === '2g' || eff === '3g' || c.saveData === true || (c.rtt && c.rtt > 650) || (c.downlink && c.downlink < 1.0)) {
        return true;
      }
    }
  } catch (_) {}
  return false;
}

function showNetworkWarning(msg, type) {
  if (typeof document === 'undefined') return;
  if (window.MusterNet) return; // core/netStore.js has its own line on the page, which also says from when the data is
  var pill = document.getElementById('eams-net-indicator');
  if (!pill) {
    pill = document.createElement('div');
    pill.id = 'eams-net-indicator';
    pill.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:999998;background:#1e293b;color:#f8fafc;padding:8px 14px;border-radius:20px;font-size:12px;font-weight:600;display:flex;align-items:center;gap:8px;box-shadow:0 4px 12px rgba(0,0,0,0.22);transition:all 0.25s ease;border:1px solid #334155;';
    if (document.body) document.body.appendChild(pill);
  }
  var color = type === 'warn' ? '#f59e0b' : (type === 'danger' ? '#ef4444' : (type === 'success' ? '#10b981' : '#3b82f6'));
  pill.textContent = '';
  var dot = document.createElement('span');
  dot.style.cssText = 'display:inline-block;width:7px;height:7px;border-radius:50%;background:' + color + ';';
  var txt = document.createElement('span');
  txt.textContent = msg || 'Slow network connection';
  pill.appendChild(dot);
  pill.appendChild(txt);
  pill.style.display = 'flex';
  pill.style.opacity = '1';

  clearTimeout(_lowBandwidthBannerTimeout);
  _lowBandwidthBannerTimeout = setTimeout(function () {
    if (pill) {
      pill.style.opacity = '0';
      setTimeout(function () { if (pill) pill.style.display = 'none'; }, 250);
    }
  }, 4500);
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', function () {
    showNetworkWarning('Connection restored (online)', 'success');
  });
  window.addEventListener('offline', function () {
    showNetworkWarning('Connection lost (working offline)', 'danger');
  });
}

function show503Banner(msg) {
  if (typeof document === 'undefined') return;
  var banner = document.getElementById('eams-503-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'eams-503-banner';
    banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:999999;background:#b91c1c;color:#fff;text-align:center;padding:10px 16px;font-size:13px;font-weight:600;box-shadow:0 2px 10px rgba(0,0,0,0.25);display:flex;align-items:center;justify-content:center;gap:8px;';
    banner.innerHTML = '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#fca5a5;"></span> <span id="eams-503-banner-text"></span>';
    if (document.body) document.body.prepend(banner);
  }
  var textEl = document.getElementById('eams-503-banner-text');
  if (textEl) textEl.textContent = msg || 'Database or service temporarily unavailable. Please retry in a moment.';
  banner.style.display = 'flex';
  setTimeout(function () {
    if (banner) banner.style.display = 'none';
  }, 8000);
}

/**
 * Universal api wrapper supporting both fetch-style and apiCall-style invocations:
 *   api(url, options)
 *   api(method, path, body, options)
 */
function api(arg1, arg2, arg3, arg4) {
  var method, path, body, options;
  if (typeof arg1 === 'string' && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(arg1)) {
    method = arg1.toUpperCase();
    path = arg2;
    body = arg3;
    options = Object.assign({}, arg4);
  } else {
    path = arg1;
    options = Object.assign({}, arg2);
    method = (options.method || 'GET').toUpperCase();
    body = options.body;
  }

  var isBg = Boolean(options && (options.background === true || (options.headers && (options.headers['x-background-request'] === 'true' || options.headers['X-Background-Request'] === 'true'))));
  if (!isBg && typeof recordSessionActivity === 'function') {
    recordSessionActivity();
  }

  // Normalize path
  var cleanPath = path;
  if (typeof cleanPath === 'string' && !cleanPath.startsWith('http://') && !cleanPath.startsWith('https://')) {
    if (cleanPath.startsWith('/api')) {
      // already starts with /api
    } else if (cleanPath.startsWith('/')) {
      cleanPath = '/api' + cleanPath;
    } else {
      cleanPath = '/api/' + cleanPath;
    }
  }

  var cacheKey = method + ':' + cleanPath;

  // Deduplicate identical in-flight GET requests (only when not bound to a caller AbortSignal)
  var dedupeKey = null;
  if (method === 'GET' && options.dedupe !== false && !options.signal && typeof cleanPath === 'string') {
    dedupeKey = 'GET:' + cleanPath + (options.throwOnError ? ':strict' : '');
    if (_apiInFlight.has(dedupeKey)) {
      return _apiInFlight.get(dedupeKey);
    }
  }

  var tok = null;
  try {
    tok = sessionStorage.getItem('eams_token');
  } catch (e) {}
  if (!tok && typeof TOKEN !== 'undefined') tok = TOKEN;
  if (!tok && typeof getToken === 'function') tok = getToken();

  var isTeacherPortal = typeof window !== 'undefined' && window.location && window.location.pathname && (window.MusterRoute ? window.MusterRoute.isTeacherPortal(window.location.pathname) : /(^|\/)teacher(\.html)?$/i.test(window.location.pathname));
  if (typeof window !== 'undefined' && window.__MUSTER_EXTENSION_RESTRICTED) {
    return Promise.reject(Object.assign(new Error('Page restricted: please disable active browser extensions and refresh.'), {
      status: 403,
      isHttpError: true,
      code: 'EXTENSION_RESTRICTED',
    }));
  }
  var headers = {};
  if (options.headers) {
    if (typeof Headers !== 'undefined' && options.headers instanceof Headers) {
      options.headers.forEach(function (v, k) { headers[k] = v; });
    } else {
      headers = Object.assign({}, options.headers);
    }
  }
  if (isTeacherPortal && !headers['X-Portal'] && !headers['x-portal']) {
    headers['X-Portal'] = 'teacher';
  }
  if (tok && !headers['Authorization'] && !headers['authorization']) {
    headers['Authorization'] = 'Bearer ' + tok;
  }
  try {
    var devInstallId = localStorage.getItem('eams_device_id') || localStorage.getItem('eams_device_install_id');
    if (devInstallId && !headers['X-Device-Id'] && !headers['x-device-id']) {
      headers['X-Device-Id'] = devInstallId;
    }
    var fpHash = (typeof window !== 'undefined' && window.__MUSTER_FP_HASH) || sessionStorage.getItem('eams_fp_cache');
    if (fpHash && !headers['X-Device-Fingerprint'] && !headers['x-device-fingerprint']) {
      headers['X-Device-Fingerprint'] = fpHash;
    }
  } catch (_) {}

  // Process body and Content-Type
  var finalBody = body;
  if (finalBody !== undefined && finalBody !== null) {
    if (typeof finalBody === 'object' && !(finalBody instanceof FormData) && !(finalBody instanceof URLSearchParams) && !(finalBody instanceof Blob)) {
      finalBody = JSON.stringify(finalBody);
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    } else if (typeof finalBody === 'string' && !headers['Content-Type'] && !headers['content-type']) {
      var trimmedBody = finalBody.trim();
      if (trimmedBody && (trimmedBody.charAt(0) === '{' || trimmedBody.charAt(0) === '[')) {
        try {
          JSON.parse(trimmedBody);
          headers['Content-Type'] = 'application/json';
        } catch (_) {}
      }
    }
  }

  // Adaptive timeout for low bandwidth networks (60s on low bandwidth, 45s normal)
  var isSlowNet = isLowBandwidthEnvironment();
  var defaultTimeout = isSlowNet ? 60000 : 45000;
  var timeoutMs = options.timeout || defaultTimeout;

  // Max retries on low-bandwidth / network timeouts (GET requests default to 2 retries)
  var maxRetries = options.retries !== undefined ? options.retries : (method === 'GET' ? 2 : 0);

  function executeFetchWithRetry(attempt) {
    var controller = new AbortController();
    var timedOut = false;
    var callerAborted = Boolean(options.signal && options.signal.aborted);
    var onExternalAbort = null;

    var timeoutId = setTimeout(function () {
      timedOut = true;
      try {
        controller.abort(new Error('The server took too long to respond. Please try again in a moment.'));
      } catch (e) {
        controller.abort();
      }
    }, timeoutMs);

    function cleanupSignals() {
      clearTimeout(timeoutId);
      if (options.signal && onExternalAbort && typeof options.signal.removeEventListener === 'function') {
        options.signal.removeEventListener('abort', onExternalAbort);
        onExternalAbort = null;
      }
    }

    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timeoutId);
        try {
          controller.abort(options.signal.reason);
        } catch (e) {
          controller.abort();
        }
      } else {
        onExternalAbort = function () {
          callerAborted = true;
          clearTimeout(timeoutId);
          try {
            controller.abort(options.signal.reason);
          } catch (e) {
            controller.abort();
          }
        };
        options.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    return fetch(cleanPath, {
      method: method,
      headers: headers,
      body: finalBody,
      signal: controller.signal
    }).then(function (r) {
      cleanupSignals();
      var isSavedFallback = Boolean(r && r.headers && r.headers.get && r.headers.get('X-Muster-Saved'));
      if (r && !isSavedFallback && r.status < 502 && typeof window !== 'undefined' && window.MusterNet && typeof window.MusterNet.reportOnline === 'function') {
        window.MusterNet.reportOnline();
      }

      // Unauthorized / Expired session
      if (r.status === 401) {
        if (typeof window !== 'undefined' && window.__musterPwChangeRedirecting) {
          return new Promise(function () {});
        }
        return r.clone().json().catch(function () { return null; }).then(function (d401) {
          var reason = (typeof window !== 'undefined' && typeof window.resolveAuthLogoutReason === 'function')
            ? window.resolveAuthLogoutReason(d401)
            : 'timeout';
          var neverSignedIn = false;
          try { neverSignedIn = !sessionStorage.getItem('eams_token'); } catch (e) {}
          if (neverSignedIn && window.MusterRoute && window.MusterRoute.portalOf(window.location.pathname)) {
            // URL plan: a typed or shared link opened in a tab with no sign-in: sign in, then come back here
            var back = window.MusterRoute.safeReturn(window.location.pathname + window.location.search);
            window.location.replace('/index.html' + (back ? '?next=' + encodeURIComponent(back) : ''));
          } else if (typeof doLogout === 'function') {
            doLogout(reason);
          } else {
            try { sessionStorage.clear(); } catch (e) {}
            window.location.replace('/index.html');
          }
          var err401 = new Error((d401 && d401.error) || 'Authentication failed / Session expired');
          err401.status = 401;
          err401.isHttpError = true;
          throw err401;
        });
      }

      var ct = r.headers.get('content-type') || '';

      // Handle 204 No Content
      if (r.status === 204) {
        var emptyData = {};
        decorateData(emptyData, r);
        return emptyData;
      }

      // Verify JSON content-type
      var isJson = ct.includes('application/json');

      return r.text().then(function (rawText) {
        var data;
        if (!rawText || !rawText.trim()) {
          data = {};
        } else if (isJson) {
          try {
            data = JSON.parse(rawText);
          } catch (e) {
            var parseErr = new Error('The server sent an unreadable reply. Please try again in a moment.');
            parseErr.status = r.status;
            parseErr.isParseError = true;
            throw parseErr;
          }
        } else {
          var nonJsonErr = new Error(!r.ok ? 'The server could not complete your request.' : 'The server sent an unreadable reply. Please try again in a moment.');
          nonJsonErr.status = r.status;
          nonJsonErr.isHttpError = !r.ok;
          nonJsonErr.isParseError = r.ok;
          throw nonJsonErr;
        }

        // Forbidden with specific codes
        if (r.status === 403 && data) {
          if (data.code === 'SYSTEM_DEVTOOLS_BLOCKED') {
            try {
              var untilMs = data.blockedUntil ? Date.parse(data.blockedUntil) : (Date.now() + 2 * 60 * 60 * 1000);
              if (Number.isFinite(untilMs)) localStorage.setItem('muster_devtools_lock_until', String(untilMs));
              sessionStorage.clear();
            } catch (_) {}
            window.location.replace('/index.html?lock=devtools');
            var lockErr = new Error(data.error || 'System temporarily blocked.');
            lockErr.status = 403;
            lockErr.isHttpError = true;
            throw lockErr;
          }
          if (data.code === 'BOOTSTRAP_REQUIRED' || data.bootstrapPending) {
            try { sessionStorage.setItem('eams_bootstrapPending', '1'); } catch (e) {}
            window.location.replace('/index.html');
            var bootErr = new Error(data.error || 'Bootstrap required');
            bootErr.status = 403;
            bootErr.isHttpError = true;
            throw bootErr;
          }
          if (data.code === 'PASSWORD_CHANGE_REQUIRED') {
            if (typeof window !== 'undefined' && window.Guard && typeof window.Guard.redirectToPasswordChange === 'function') {
              if (window.Guard.redirectToPasswordChange(data)) {
                return new Promise(function () {});
              }
            } else {
              var pubSec = (typeof window !== 'undefined' && ((window._pubSettings && window._pubSettings.security) || (window._publicSettings && window._publicSettings.security))) || {};
              if (pubSec.forcePasswordChange !== false) {
                var activeTok = '';
                try { activeTok = sessionStorage.getItem('eams_token') || ''; } catch (_) {}
                try {
                  if (data.pwChangeToken) sessionStorage.setItem('eams_pw_change_token', data.pwChangeToken);
                  if (data.user) sessionStorage.setItem('eams_pw_change_user', JSON.stringify(data.user));
                  sessionStorage.removeItem('eams_token');
                  sessionStorage.removeItem('eams_user');
                  sessionStorage.removeItem('eams_access');
                  sessionStorage.removeItem('eams_mustChangePw');
                } catch (_) {}
                if (activeTok) {
                  try {
                    fetch('/api/auth/logout', {
                      method: 'POST',
                      headers: { 'Authorization': 'Bearer ' + activeTok, 'Content-Type': 'application/json' },
                      body: JSON.stringify({ method: 'auto' }),
                      keepalive: true
                    }).catch(function () {});
                  } catch (_) {}
                }
                if (typeof window !== 'undefined') {
                  window.location.replace('/index.html?action=change-password');
                  return new Promise(function () {});
                }
              }
            }
            try { sessionStorage.setItem('eams_mustChangePw', '1'); } catch (e) {}
            triggerForcePwModal(data);
            if (typeof dbToast === 'function') dbToast(data.error || 'You need to update your password before continuing.', 'warn', '', { key: 'pw-change-required' });
            var pwErr = new Error(data.error || 'You need to update your password before continuing.');
            pwErr.status = 403;
            pwErr.isHttpError = true;
            pwErr._toastShown = true;
            throw pwErr;
          }
          if (data.code === 'CONFIRM_PASSWORD' && !headers['X-Confirm-Id'] && typeof window.showPopup === 'function') {
            return askOwnPassword(data.use).then(function (id) {
              if (id) {
                headers['X-Confirm-Id'] = id;
                return executeFetchWithRetry(attempt);
              }
              var askErr = new Error('Nothing was changed. Your password is needed for this.');
              askErr.status = 403;
              askErr.isHttpError = true;
              askErr.code = 'CONFIRM_PASSWORD';
              throw askErr;
            });
          }
          if (data.portalDisabled && typeof dbToast === 'function') {
            dbToast(data.error || 'This portal is currently turned off by an administrator.', 'warn', '', { key: 'portal-disabled' });
          }
        }

        // Too Many Requests (Rate Limited)
        if (r.status === 429) {
          var retryAfter = r.headers.get('Retry-After') || r.headers.get('retry-after');
          var retryMsg = (data && data.error) || ('You are sending requests too quickly. Please wait ' + (retryAfter ? retryAfter + ' seconds' : 'a moment') + ' and try again.');
          if (typeof dbToast === 'function') dbToast(retryMsg, 'warn', '', { key: 'rate-limit' });
          var err429 = new Error(retryMsg);
          err429.status = 429;
          err429.isHttpError = true;
          err429._toastShown = true;
          err429.retryAfter = retryAfter;
          throw err429;
        }

        // Service Unavailable / Offline
        if (r.status === 503) {
          if (data && (data.freeze || data.code === 'MAINT_FREEZE')) {
            if (typeof window !== 'undefined' && window.Guard && typeof window.Guard.showMaintenancePausedModal === 'function') {
              window.Guard.showMaintenancePausedModal(data);
            } else if (typeof dbToast === 'function') {
              dbToast(data.error || 'Changes are paused because maintenance is about to begin.', 'warn', '', { key: 'maint-freeze' });
            }
            var freezeErr = new Error(data.error || 'Changes are paused because maintenance is about to begin.');
            freezeErr.status = 503;
            freezeErr.code = 'MAINT_FREEZE';
            freezeErr.isHttpError = true;
            freezeErr._toastShown = true;
            throw freezeErr;
          }
          if (data && data.maintenance) {
            try { sessionStorage.setItem('maint_data', JSON.stringify(data)); } catch (e) {}
            window.location.replace('/maintenance');
            var maintErr = new Error('System under maintenance');
            maintErr.status = 503;
            maintErr.isHttpError = true;
            throw maintErr;
          }
          var msg503 = (data && data.error) || 'The service is temporarily unavailable. Please wait a moment and try again.';
          show503Banner(msg503);
          if (typeof dbToast === 'function') dbToast(msg503, 'error', '', { key: 'service-503' });
          var err503 = new Error(msg503);
          err503.status = 503;
          err503.isHttpError = true;
          err503._toastShown = true;
          throw err503;
        }

        decorateData(data, r);

        if (r.status === 400 && data && Array.isArray(data.fields) && typeof window !== 'undefined' && window.FieldRules && typeof window.FieldRules.renderFieldErrors === 'function') {
          try { window.FieldRules.renderFieldErrors(document, data.fields); } catch (_) {}
        }

        if (options.throwOnError && (!r.ok || (data && data.error))) {
          var errMsg = (data && data.error) || ('Request failed with status ' + r.status);
          if (data && Array.isArray(data.fields) && data.fields.length) {
            errMsg = data.fields.map(function (f) {
              var fn = String(f.path || '').replace(/^body\./, '');
              return (fn ? fn + ': ' : '') + (f.message || 'Invalid value');
            }).join(' · ');
          } else if (data && Array.isArray(data.details) && data.details.length) {
            errMsg = data.details.map(function (d) {
              return (d.path ? d.path + ': ' : '') + (d.message || d);
            }).join(' · ');
          }
          var throwErr = new Error(errMsg);
          throwErr.status = r.status;
          throwErr.isHttpError = true;
          throwErr.data = data;
          throw throwErr;
        }

        // Cache only genuinely successful GET responses for low-bandwidth resilience
        if (method === 'GET' && options.cache !== false && r.ok && !(data && data.error)) {
          _apiCache.set(cacheKey, { data: data, timestamp: Date.now() });
          if (_apiCache.size > API_CACHE_MAX_ENTRIES) {
            var oldestKey = _apiCache.keys().next().value;
            if (oldestKey !== undefined) _apiCache.delete(oldestKey);
          }
        } else if (method !== 'GET' && r.ok) {
          // Mutating action succeeded: invalidate related cache entries
          var prefix = cleanPath.split('?')[0];
          var modulePrefix = prefix.split('/').slice(0, 3).join('/');
          _apiCache.forEach(function (val, key) {
            if (
              key.includes(prefix) ||
              (modulePrefix.length > 4 && key.includes(modulePrefix)) ||
              key.includes('leave') ||
              key.includes('od') ||
              key.includes('attendance')
            ) {
              _apiCache.delete(key);
            }
          });
        }

        return data;
      });
    }).catch(function (err) {
      cleanupSignals();

      // Explicit caller cancellation (AbortController) must never retry or fall back to stale cache
      if (callerAborted || (options.signal && options.signal.aborted)) {
        throw err;
      }

      // Only genuine network dropouts or request timeouts may retry or serve cached fallback
      var isTimeoutOrNetworkError = isNetworkOrTimeoutError(err, timedOut, callerAborted);
      if (isTimeoutOrNetworkError && attempt >= maxRetries && typeof window !== 'undefined' && window.MusterNet && typeof window.MusterNet.reportOffline === 'function') {
        window.MusterNet.reportOffline();
      }
      if (isTimeoutOrNetworkError && attempt < maxRetries) {
        var backoffMs = Math.min(1000 * Math.pow(1.5, attempt), 3000);
        if (!isBg) {
          showNetworkWarning('Weak connection: retrying (' + (attempt + 1) + '/' + maxRetries + ')...', 'warn');
        }
        return new Promise(function (resolve) {
          setTimeout(resolve, backoffMs);
        }).then(function () {
          return executeFetchWithRetry(attempt + 1);
        });
      }

      // If network fails completely (genuine timeout/dropout) and fresh cached data is available, return cached data
      if (isTimeoutOrNetworkError && method === 'GET' && options.cache !== false && _apiCache.has(cacheKey)) {
        var cachedEntry = _apiCache.get(cacheKey);
        var cacheAgeMs = (cachedEntry && cachedEntry.timestamp) ? (Date.now() - cachedEntry.timestamp) : Infinity;
        if (cachedEntry && cacheAgeMs <= API_CACHE_TTL_MS) {
          if (!isBg) {
            showNetworkWarning('Slow network: Showing cached records', 'warn');
          }
          var fallbackData = cloneCachedPayload(cachedEntry.data);
          if (fallbackData && typeof fallbackData === 'object') {
            fallbackData.__isCached = true;
            fallbackData.__isStale = true;
          }
          decorateData(fallbackData, { ok: true, status: 200, headers: new Headers() });
          return fallbackData;
        }
        _apiCache.delete(cacheKey);
      }

      throw err;
    });
  }

  var fetchPromise = executeFetchWithRetry(0);

  if (dedupeKey) {
    _apiInFlight.set(dedupeKey, fetchPromise);
    fetchPromise.then(
      function () { _apiInFlight.delete(dedupeKey); },
      function () { _apiInFlight.delete(dedupeKey); }
    );
  }

  return fetchPromise;
}

function decorateData(data, r) {
  if (data && (typeof data === 'object' || Array.isArray(data))) {
    if (data.ok === undefined) {
      Object.defineProperty(data, 'ok', { value: r ? r.ok : true, writable: true, configurable: true, enumerable: false });
    }
    if (data.status === undefined) {
      Object.defineProperty(data, 'status', { value: r ? r.status : 200, writable: true, configurable: true, enumerable: false });
    }
    if (data.headers === undefined) {
      Object.defineProperty(data, 'headers', { value: r ? r.headers : {}, writable: true, configurable: true, enumerable: false });
    }
    if (data.json === undefined) {
      Object.defineProperty(data, 'json', {
        value: function () { return Promise.resolve(this); },
        writable: true,
        configurable: true,
        enumerable: false
      });
    }
    if (data.text === undefined) {
      Object.defineProperty(data, 'text', {
        value: function () { return Promise.resolve(JSON.stringify(this)); },
        writable: true,
        configurable: true,
        enumerable: false
      });
    }
  }
}

/** A moment (default: now) on the clock of the college, as date and datetime-local inputs want it: "2026-12-27T10:40". */
function collegeTime(moment) {
  return new Date((moment === undefined ? Date.now() : new Date(moment).getTime()) + 330 * 60000).toISOString().slice(0, 16);
}

function apiCall(method, path, body, options) {
  return api(method, path, body, Object.assign({ throwOnError: true }, options));
}

function apiDownload(path, defaultFilename) {
  if (typeof recordSessionActivity === 'function') recordSessionActivity();
  var tok = sessionStorage.getItem('eams_token');
  var cleanPath = (typeof path === 'string' && path.startsWith('/api'))
    ? path.slice(4)
    : path;
  if (typeof cleanPath === 'string' && !cleanPath.startsWith('/')) {
    cleanPath = '/' + cleanPath;
  }
  var inTeacherPortal = typeof window !== 'undefined' && window.location && window.location.pathname && (window.MusterRoute ? window.MusterRoute.isTeacherPortal(window.location.pathname) : /(^|\/)teacher(\.html)?$/i.test(window.location.pathname));
  return fetch('/api' + cleanPath, {
    method: 'GET',
    headers: Object.assign({ 'Authorization': tok ? 'Bearer ' + tok : '' }, inTeacherPortal ? { 'X-Portal': 'teacher' } : {}) // an empty X-Portal is refused
  }).then(function (r) {
    if (r.status === 401) {
      if (typeof window !== 'undefined' && window.__musterPwChangeRedirecting) {
        return new Promise(function () {});
      }
      return r.clone().json().catch(function () { return null; }).then(function (d401) {
        var reason = (typeof window !== 'undefined' && typeof window.resolveAuthLogoutReason === 'function')
          ? window.resolveAuthLogoutReason(d401)
          : 'timeout';
        if (typeof doLogout === 'function') doLogout(reason);
        throw new Error((d401 && d401.error) || 'Authentication failed');
      });
    }
    if (!r.ok) {
      return r.json().catch(function () { return { error: 'Export failed (' + r.status + ')' }; }).then(function (err) {
        throw new Error(err.error || 'Export failed');
      });
    }
    var cd = r.headers.get('content-disposition') || '';
    var match = cd.match(/filename="?([^";]+)"?/);
    var filename = match ? match[1] : (defaultFilename || 'download');

    return r.blob().then(function (blob) {
      var blobUrl = window.URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        document.body.removeChild(a);
        window.URL.revokeObjectURL(blobUrl);
      }, 100);
    });
  });
}

if (typeof window !== 'undefined') {
  window.api = api;
  window.apiCall = apiCall;
  window.apiDownload = apiDownload;
  window.confirmFetch = confirmFetch;
  window.eamsIsLowBandwidth = isLowBandwidthEnvironment;
  window.eamsSetLowBandwidth = function(val) {
    window.EAMS_LOW_BANDWIDTH = Boolean(val);
    try {
      if (val) sessionStorage.setItem('eams_low_bandwidth', '1');
      else sessionStorage.removeItem('eams_low_bandwidth');
    } catch (_) {}
    showNetworkWarning(val ? 'Low-Bandwidth Mode Enabled' : 'Standard Network Mode', val ? 'warn' : 'success');
  };
}
