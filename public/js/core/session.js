/**
 * Returns YYYY-MM-DD in IST (Asia/Kolkata).
 * Eliminates midnight to 5:30 AM IST UTC rollover bug where toISOString.slice(0, 10) was yesterday.
 * @param {Date|string|number} [d] - Optional date to format in IST (defaults to now)
 * @returns {string} YYYY-MM-DD
 */
function todayIST(d) {
  var date = d ? new Date(d) : new Date();
  if (isNaN(date.getTime())) return '';
  try {
    var fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    return fmt.format(date);
  } catch (e) {
    var utc = date.getTime() + (date.getTimezoneOffset() * 60000);
    var istDate = new Date(utc + (330 * 60000));
    var y = istDate.getFullYear();
    var m = String(istDate.getMonth() + 1).padStart(2, '0');
    var day = String(istDate.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }
}
if (typeof window !== 'undefined') {
  window.todayIST = todayIST;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
if (typeof window !== 'undefined' && typeof window.escapeHtml !== 'function') {
  window.escapeHtml = escapeHtml;
}

function getToken() {
  return sessionStorage.getItem('eams_token') || '';
}

function getUser() {
  try {
    var stored = sessionStorage.getItem('eams_user');
    return stored ? JSON.parse(stored) : null;
  } catch (e) {
    return null;
  }
}

function isAdminUser(user) {
  if (!user) return false;
  if (['admin', 'sudo'].includes(user.role)) return true;
  if (user.role === 'teacher') {
    return Boolean(
      user.isSudoAdmin ||
      user.isSuperAdmin ||
      user.isSubAdmin ||
      ['sudoAdmin', 'superAdmin', 'subAdmin'].includes(user.accessRole) ||
      (user.access && user.access.level && user.access.level !== 'none') ||
      (Array.isArray(user.specials) && user.specials.some(function(s) { return s && s.option === 'isAdmin' && s.value !== false; }))
    );
  }
  return false;
}

function isSudoAdmin(user) {
  if (!user) return false;
  if (user.isSudoAdmin === true) return true;
  if (user.accessRole === 'sudoAdmin') return true;
  if (user.access && user.access.level === 'sudo') return true;
  return false;
}

function checkAuth() {
  var user = getUser();
  var token = getToken();
  if (!user || !token) {
    if (typeof window.Guard === 'object' && typeof window.Guard.init === 'function') {
      return user;
    }
    window.location.href = '/index.html';
    return null;
  }
  return user;
}

function isCurrentUserSuperAdmin() {
  try {
    var access = JSON.parse(sessionStorage.getItem('eams_access') || '{}');
    if (access && access.flags && access.flags.isSuper) return true;
    if (access && (access.tier === 'superAdmin' || access.accessRole === 'superAdmin')) return true;
    var user = JSON.parse(sessionStorage.getItem('eams_user') || '{}');
    return Boolean(user && (user.isSuperAdmin || user.accessRole === 'superAdmin' || user.adminTier === 'super'));
  } catch (e) {
    return false;
  }
}

function getUserRoleCategory(user) {
  var u = user;
  if (!u) {
    try {
      u = (typeof currentUser !== 'undefined' && currentUser) ? currentUser : (typeof getUser === 'function' ? getUser() : JSON.parse(sessionStorage.getItem('eams_user') || '{}'));
    } catch (e) {
      u = {};
    }
  }
  if (!u) return '';

  var accessObj = {};
  try { accessObj = JSON.parse(sessionStorage.getItem('eams_access') || '{}'); } catch (e) { }

  var isSudo = !!u.isSudoAdmin || u.adminTier === 'sudo' || u.role === 'sudo' || u.accessRole === 'sudoAdmin'
    || (accessObj.tier === 'sudoAdmin') || (accessObj.flags && accessObj.flags.isSudo)
    || (typeof isSudoAdmin === 'function' && isSudoAdmin(u))
    || (u.pageRights && u.pageRights.accessRole === 'sudoAdmin')
    || (Array.isArray(u.pageRights) && u.pageRights.some(function (p) { return p && p.enabled !== false && p.accessRole === 'sudoAdmin'; }));

  var isSuper = !isSudo && (!!u.isSuperAdmin || u.adminTier === 'super' || u.accessRole === 'superAdmin'
    || (accessObj.tier === 'superAdmin') || (accessObj.flags && accessObj.flags.isSuper)
    || (typeof isCurrentUserSuperAdmin === 'function' && isCurrentUserSuperAdmin())
    || (u.pageRights && u.pageRights.accessRole === 'superAdmin')
    || (Array.isArray(u.pageRights) && u.pageRights.some(function (p) { return p && p.enabled !== false && p.accessRole === 'superAdmin'; })));

  var hasGeneralAdmin = !isSudo && !isSuper && (!!u.isAdmin || (Array.isArray(u.specials) && u.specials.some(function (s) { return s && s.option === 'isAdmin'; })));
  if (hasGeneralAdmin) {
    var nameLower = ((u.name || '') + ' ' + (u.desig || '') + ' ' + (u.username || '')).toLowerCase();
    if (nameLower.indexOf('system admin') !== -1 || u.username === 'admin' || !u.deptId) {
      isSudo = true;
    } else {
      isSuper = true;
    }
  }

  var isHod = !isSudo && !isSuper && Boolean(u.isHOD || u.isHod
    || (Array.isArray(u.specials) && u.specials.some(function (s) { return s && s.option === 'isHod'; }))
    || (Array.isArray(u.roles) && u.roles.includes('hod'))
    || (accessObj && accessObj.isHod));

  if (isSudo) return 'sudo';
  if (isSuper) return 'super';
  if (isHod) return 'hod';
  return '';
}

function applyUserRoleBadgeStyling(user) {
  var role = getUserRoleCategory(user);
  var roleClass = role ? (role === 'hod' ? 'is-hod' : 'is-' + role + '-admin') : '';
  var allRoleClasses = ['is-sudo-admin', 'is-super-admin', 'is-hod'];

  var targetIds = ['topbar-av', 'sb-av', 'pr-av-big', 'topbar-avatar', 'u-av', 'tpav', 'av-initials', 'sb-user-avatar'];
  targetIds.forEach(function (id) {
    var el = document.getElementById(id);
    if (el) {
      allRoleClasses.forEach(function (cls) { el.classList.remove(cls); });
      if (roleClass) el.classList.add(roleClass);
    }
  });

  // shared sidebar / account menu avatars (public/js/shared/sidebar.shared.js), whatever their id
  document.querySelectorAll('.msb-av').forEach(function (el) {
    allRoleClasses.forEach(function (cls) { el.classList.remove(cls); });
    if (roleClass) el.classList.add(roleClass);
  });

  var chips = document.querySelectorAll('.profile-chip');
  chips.forEach(function (chip) {
    allRoleClasses.forEach(function (cls) { chip.classList.remove(cls); });
    if (roleClass) chip.classList.add(roleClass);
  });

  var uRoleEl = document.querySelector('.sb-urole');
  if (uRoleEl) {
    allRoleClasses.forEach(function (cls) { uRoleEl.classList.remove(cls); });
    if (roleClass) uRoleEl.classList.add(roleClass);
  }
}

if (typeof window !== 'undefined') {
  window.isAdminUser = isAdminUser;
  window.isSudoAdmin = isSudoAdmin;
  window.isCurrentUserSuperAdmin = isCurrentUserSuperAdmin;
  window.getUserRoleCategory = getUserRoleCategory;
  window.applyUserRoleBadgeStyling = applyUserRoleBadgeStyling;
  window.checkAuth = checkAuth;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { applyUserRoleBadgeStyling(); });
    } else {
      applyUserRoleBadgeStyling();
    }
    window.addEventListener('load', function () { applyUserRoleBadgeStyling(); });
  }
}

// ─── SIGN-OUT SCREEN ───
// Styles: css/base.css, "SIGN-OUT SCREEN". The session ends at once; only the way to the sign-in page waits for the screen.
var SIGN_OUT_COVER_MS = 740;  // until the covers are shut
var SIGN_OUT_HOLD_MS = 2100;  // how long they stand (two seconds at the least)
var SIGN_OUT_LEAVE_MS = 420;  // the dark green that leads into the sign-in page

var SIGN_OUT_WHY = {
  timeout: 'Your session ended. Please sign in again.',
  auto: 'Your session ended. Please sign in again.',
  password_change: 'Your password was changed. Sign in with the new one.',
  device_revoked: 'This device was removed from your account.',
  deactivated: 'This account is deactivated. Please contact an administrator.',
  inactive: 'This account is not active. Please contact an administrator.',
  locked: 'This account is locked. Please contact an administrator.',
  suspended: 'This account is suspended. Please contact an administrator.',
  restricted: 'This account is restricted. Please contact an administrator.'
};

/** Covers the page and lets nothing through any more: no clicks, no keys, no new requests. Returns the screen, or null. */
function freezeUIOnLogout(reasonType) {
  try {
    document.body.style.pointerEvents = 'none';
    document.body.style.userSelect = 'none';

    // Intercept and swallow all mouse and keyboard interactions
    var blockInteraction = function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      return false;
    };

    ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'mousemove', 'keydown', 'keypress', 'keyup', 'touchstart', 'touchend', 'contextmenu', 'selectstart'].forEach(function (evt) {
      window.addEventListener(evt, blockInteraction, { capture: true, passive: false });
    });
    window.fetch = function () { return new Promise(function () {}); };

    var side = '<i class="signout-sheet"></i><i class="signout-sheet"></i><i class="signout-sheet"></i>' +
      '<i class="signout-turn"></i><i class="signout-turn signout-turn--back"></i></div>';
    var svg = '<svg viewBox="416 584 1215 961" fill="none" stroke-linecap="round" stroke-linejoin="round" ';
    var screen = document.createElement('div');
    screen.id = 'signout-screen';
    screen.className = 'signout';
    screen.setAttribute('role', 'status');
    screen.innerHTML = '<div class="signout-side">' + side + '<div class="signout-side signout-side--r">' + side +
      '<div class="signout-label">' +
        '<div class="signout-mark" aria-hidden="true"><i class="signout-ring"></i>' +
          svg + 'class="signout-page"><path d="M444 612.1 963 936.4V1517H444Z" fill="#1b5e20" stroke="#1b5e20" stroke-width="56"/>' +
            '<path class="signout-rule" pathLength="1" d="M576 1108.5H831" stroke="#a5d6a7" stroke-width="74"/><path class="signout-rule" pathLength="1" d="M576 1300.5H831" stroke="#a5d6a7" stroke-width="74"/></svg>' +
          svg + 'class="signout-page signout-page--r"><path d="M1603 612.1 1084 936.4V1517H1603Z" fill="#66bb6a" stroke="#66bb6a" stroke-width="56"/>' +
            '<path class="signout-check" pathLength="1" d="M1213 1212 1318 1346 1495 1085" stroke="#0c3311" stroke-width="90"/></svg>' +
        '</div>' +
        '<div class="signout-title"><span aria-hidden="true">Signing you out</span><span>You’re signed out</span></div>' +
        '<p class="signout-why"></p>' +
        '<div class="signout-line" aria-hidden="true"><i></i></div>' +
      '</div>' +
      '<i class="signout-ink"></i>';
    screen.querySelector('.signout-why').textContent = SIGN_OUT_WHY[reasonType] || 'Your session on this device is closed.';
    document.body.appendChild(screen);
    if (typeof screen.showPopover === 'function') { // the browser's top layer: also above an open dialog and full screen
      screen.setAttribute('popover', 'manual');
      try { screen.showPopover(); } catch (e) { screen.removeAttribute('popover'); }
    }
    return screen;
  } catch (err) {
    return null;
  }
}

/** Calls done() once the sign-out screen has stood for its time, or at once when nobody can see it. */
function afterSignOutScreen(screen, done) {
  var finished = false;
  var finish = function () { if (!finished) { finished = true; done(); } };
  if (!screen || document.hidden || typeof requestAnimationFrame !== 'function') { finish(); return; }
  // counted from the first frame that shows it, so a busy page cannot shorten it
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      setTimeout(function () { document.documentElement.classList.add('signout-shut'); }, SIGN_OUT_COVER_MS);
      setTimeout(function () {
        screen.classList.add('is-leaving');
        setTimeout(finish, SIGN_OUT_LEAVE_MS);
      }, SIGN_OUT_COVER_MS + SIGN_OUT_HOLD_MS);
    });
  });
  setTimeout(finish, SIGN_OUT_COVER_MS + SIGN_OUT_HOLD_MS + SIGN_OUT_LEAVE_MS + 1500); // a tab put in the background draws no frames
}

function resolveAuthLogoutReason(data) {
  var code = data && data.code ? String(data.code).toUpperCase() : '';
  var err = data && data.error ? String(data.error).toLowerCase() : '';
  if (code === 'ACCOUNT_DEACTIVATED' || err.indexOf('deactivated') !== -1) return 'deactivated';
  if (code === 'ACCOUNT_RESTRICTED' || err.indexOf('restricted') !== -1) return 'restricted';
  if (code === 'ACCOUNT_SUSPENDED' || err.indexOf('suspended') !== -1) return 'suspended';
  if (code === 'ACCOUNT_LOCKED' || err.indexOf('locked') !== -1) return 'locked';
  if (code === 'ACCOUNT_INACTIVE' || err.indexOf('inactive') !== -1) return 'inactive';
  if (code === 'DEVICE_REVOKED' || err.indexOf('device has been revoked') !== -1) return 'device_revoked';
  return 'timeout';
}
if (typeof window !== 'undefined') {
  window.resolveAuthLogoutReason = resolveAuthLogoutReason;
}

async function doLogout(reasonType) {
  if (typeof window !== 'undefined' && window.__musterPwChangeRedirecting) {
    return;
  }
  var isAutoTimeout = reasonType === 'timeout' || reasonType === 'auto';
  var isAccountBlock = ['restricted', 'deactivated', 'inactive', 'locked', 'suspended', 'device_revoked'].indexOf(reasonType) !== -1;
  // The page is on its way to the sign-in page: a second sign-out or a late "not signed in" reply changes nothing
  // (guard.js, api.js and the pages look at this flag)
  window.__musterPwChangeRedirecting = true;

  try {
    var token = getToken();
    if (token && !isAccountBlock) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: isAutoTimeout ? 'auto' : 'manual' }),
        keepalive: true
      }).catch(function () {});
    }
  } catch (err) {}
  var screen = freezeUIOnLogout(reasonType);
  sessionStorage.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      Object.keys(localStorage).forEach(function (k) {
        if (k && (k.indexOf('eams_tt_scratchpad_') === 0 || k === 'eams_token' || k === 'token' || k === 'eams_user' || k === 'user')) {
          localStorage.removeItem(k);
        }
      });
    }
    if (typeof caches !== 'undefined' && caches.keys) {
      caches.keys().then(function (keys) {
        keys.forEach(function (k) { caches.delete(k).catch(function () {}); });
      }).catch(function () {});
    }
  } catch (err) {}
  var targetUrl = isAutoTimeout
    ? '/index.html?logout=timeout'
    : (isAccountBlock ? ('/index.html?logout=' + encodeURIComponent(reasonType)) : '/index.html?logout=manual');
  afterSignOutScreen(screen, function () {
    try { sessionStorage.clear(); } catch (e) {} // again: a reply that was still on its way may have saved something
    try { if (typeof history !== 'undefined' && history.replaceState) history.replaceState(null, '', targetUrl); } catch (e) {}
    try { if (typeof window !== 'undefined' && window.location && window.location.replace) window.location.replace(targetUrl); } catch (e) {}
  });
}

// ─── SESSION INACTIVITY & TIMEOUT MANAGEMENT ───
(function() {
  var IDLE_CHECK_INTERVAL = 5000; // Check every 5 seconds

  function getTimeoutConfig() {
    var enabledStr = sessionStorage.getItem('eams_session_timeout');
    // Default is enabled unless explicitly configured as 'false'
    var isEnabled = (enabledStr !== 'false');
    var rawMins = sessionStorage.getItem('eams_session_timeout_mins');
    var mins = (rawMins && !isNaN(parseInt(rawMins, 10))) ? parseInt(rawMins, 10) : 10;
    return {
      enabled: isEnabled,
      mins: mins,
      ms: mins * 60 * 1000
    };
  }

  function recordSessionActivity() {
    if (typeof sessionStorage === 'undefined') return;
    if (!sessionStorage.getItem('eams_token')) return;
    var nowStr = Date.now().toString();
    sessionStorage.setItem('eams_last_activity', nowStr);
    sessionStorage.setItem('eams_login_time', nowStr);
    try { localStorage.setItem('eams_last_activity', nowStr); } catch (e) {}
  }

  function isBackgroundApiCall(url, opts) {
    var urlStr = '';
    if (typeof url === 'string') {
      urlStr = url;
    } else if (url && typeof url.url === 'string') {
      urlStr = url.url;
    } else if (url && typeof url.toString === 'function') {
      urlStr = url.toString();
    }

    if (!urlStr.includes('/api/') && !urlStr.startsWith('/api')) {
      return true; // Not an API endpoint
    }

    // Exclude automatic background polls and session lifecycle endpoints from resetting user activity
    if (
      urlStr.includes('/api/auth/logout') ||
      urlStr.includes('/api/settings/public') ||
      urlStr.includes('/api/auth/ping') ||
      urlStr.includes('/api/inbox/summary')
    ) {
      return true;
    }

    var headers = (opts && opts.headers) || (url && url.headers);
    if (headers) {
      if (typeof headers.get === 'function') {
        if (headers.get('x-background-request') === 'true' || headers.get('X-Background-Request') === 'true') {
          return true;
        }
      } else if (typeof headers === 'object') {
        if (headers['x-background-request'] === 'true' || headers['X-Background-Request'] === 'true') {
          return true;
        }
      }
    }

    return false;
  }

  if (typeof window !== 'undefined') {
    window.recordSessionActivity = recordSessionActivity;
    window.getTimeoutConfig = getTimeoutConfig;
    window.isBackgroundApiCall = isBackgroundApiCall;
  }

  // Intercept all user API calls so each API call automatically detects active status & extends session
  if (typeof window !== 'undefined' && window.fetch) {
    var _origFetch = window.fetch;
    window.fetch = function() {
      var url = arguments[0];
      var opts = arguments[1];
      if (!isBackgroundApiCall(url, opts)) {
        recordSessionActivity();
      }
      return _origFetch.apply(this, arguments).then(function(res) {
        if (res && res.headers) {
          var serverExpiresAt = res.headers.get('x-session-expires-at');
          if (serverExpiresAt) {
            try { sessionStorage.setItem('eams_server_expires_at', serverExpiresAt); } catch (e) {}
          }
        }
        return res;
      });
    };
  }

  // Listen to all user interactions to reset idle timer
  var lastUserEvent = 0;
  function onUserInteraction() {
    var now = Date.now();
    if (now - lastUserEvent > 1000) {
      lastUserEvent = now;
      recordSessionActivity();
    }
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    [
      'click', 'keydown', 'keypress', 'keyup',
      'mousedown', 'mouseup', 'mousemove',
      'scroll', 'touchstart', 'touchmove',
      'input', 'change', 'paste', 'wheel',
      'pointerdown', 'pointermove'
    ].forEach(function(evt) {
      window.addEventListener(evt, onUserInteraction, { passive: true, capture: true });
    });
  }

  function applySecurityTimeoutPayload(sec) {
    if (!sec) return;
    var timeoutEnabled = sec.sessionTimeout !== false;
    var user = getUser();
    var timeoutMins = 10;
    if (isSudoAdmin(user) && sec.sudoSessionTimeoutMins !== undefined) {
      timeoutMins = Number(sec.sudoSessionTimeoutMins);
    } else if (user && user.role === 'teacher' && sec.teacherInactivityMins !== undefined) {
      timeoutMins = Number(sec.teacherInactivityMins);
    } else if (sec.sessionTimeoutMins !== undefined) {
      timeoutMins = Number(sec.sessionTimeoutMins);
    }
    if (!Number.isFinite(timeoutMins) || timeoutMins < 1) timeoutMins = 10;
    sessionStorage.setItem('eams_session_timeout', timeoutEnabled ? 'true' : 'false');
    sessionStorage.setItem('eams_session_timeout_mins', String(timeoutMins));
  }

  // Sync security settings from public endpoint (or an already-fetched public snapshot)
  function syncTimeoutSettings(pubOverride) {
    if (pubOverride && pubOverride.security) {
      applySecurityTimeoutPayload(pubOverride.security);
      checkSessionExpiry();
      return Promise.resolve(pubOverride.security);
    }
    if (typeof fetch === 'function') {
      return fetch('/api/settings/public?_t=' + Date.now(), { cache: 'no-store' })
        .then(function(r) { return r.json(); })
        .then(function(data) {
          if (data && data.security) {
            applySecurityTimeoutPayload(data.security);
            checkSessionExpiry();
          }
          return data && data.security;
        }).catch(function() { return null; });
    }
    return Promise.resolve(null);
  }

  if (sessionStorage.getItem('eams_token') && !sessionStorage.getItem('eams_last_activity')) {
    recordSessionActivity();
  }
  syncTimeoutSettings();

  function checkSessionExpiry() {
    if (!sessionStorage.getItem('eams_token')) return;


    if (sessionStorage.getItem('eams_session_class') === 'student-device') return;

    var cfg = getTimeoutConfig();
    // When false: do not logout until tab closes or logout btn is clicked
    if (!cfg.enabled) {
      return;
    }

    var sTime = parseInt(sessionStorage.getItem('eams_last_activity') || sessionStorage.getItem('eams_login_time'), 10);
    var lTime = 0;
    try {
      lTime = parseInt(localStorage.getItem('eams_last_activity'), 10) || 0;
    } catch (e) {}

    var latestActivity = Math.max(sTime || 0, lTime || 0);
    if (latestActivity > 0) {
      var elapsed = Date.now() - latestActivity;
      if (elapsed > cfg.ms) {
        doLogout('timeout');
      }
    }
  }

  checkSessionExpiry();
  setInterval(checkSessionExpiry, IDLE_CHECK_INTERVAL);
  window.MusterSession = {
    syncTimeoutSettings: syncTimeoutSettings,
    checkSessionExpiry: checkSessionExpiry,
    resolveAuthLogoutReason: resolveAuthLogoutReason
  };
})();
