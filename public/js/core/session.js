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
// Styles: css/base.css, "SIGN-OUT SCREEN". Total default wait = 3000ms (3s), zero buttons, auto-redirect to sign-in.
var SIGN_OUT_RING_DELAY_MS = 80; // start sweeping progress ring
var SIGN_OUT_DONE_MS = 2120;     // flip lock -> checkmark, ripple waves, show "Signed out"
var SIGN_OUT_HOLD_MS = 2600;     // begin parting planes & curtain fade
var SIGN_OUT_LEAVE_MS = 400;     // fade duration -> 2600 + 400 = 3000ms total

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

    var motesHtml = [
      [18, 74, 8.5, 0.2],
      [32, 82, 10.2, 1.8],
      [64, 78, 9.4, 0.9],
      [78, 70, 11.0, 2.4],
      [48, 86, 8.8, 3.1],
      [24, 58, 10.5, 4.0],
      [72, 54, 9.0, 1.4]
    ].map(function (m) {
      return '<span class="signout-mote" style="left:' + m[0] + '%;top:' + m[1] + '%;--so-d:' + m[2] + 's;--so-delay:' + m[3] + 's;"></span>';
    }).join('');

    var logoMark =
      '<svg viewBox="416 584 1215 961" aria-hidden="true">' +
        '<polygon points="444,612.1 963,936.4 963,1517 444,1517" fill="#1B5E20" stroke="#1B5E20" stroke-width="56" stroke-linejoin="round"/>' +
        '<polygon points="1603,612.1 1084,936.4 1084,1517 1603,1517" fill="#66BB6A" stroke="#66BB6A" stroke-width="56" stroke-linejoin="round"/>' +
        '<path d="M576 1108.5H831M576 1300.5H831" stroke="#A5D6A7" stroke-width="74" stroke-linecap="round"/>' +
        '<path d="M1213 1212 1318 1346 1495 1085" fill="none" stroke="#0C3311" stroke-width="90" stroke-linecap="round" stroke-linejoin="round"/>' +
      '</svg>';

    var screen = document.createElement('div');
    screen.id = 'signout-screen';
    screen.className = 'signout';
    screen.setAttribute('role', 'status');
    screen.setAttribute('aria-live', 'polite');
    screen.innerHTML =
      '<div class="signout-plane signout-plane--left" aria-hidden="true"></div>' +
      '<div class="signout-plane signout-plane--right" aria-hidden="true"></div>' +
      '<div class="signout-aura" aria-hidden="true"></div>' +
      '<div class="signout-motes" aria-hidden="true">' + motesHtml + '</div>' +
      '<section class="signout-card">' +
        '<div class="signout-brand">' +
          '<span class="signout-brand-mark">' + logoMark + '</span>' +
          '<span class="signout-brand-label">Muster</span>' +
        '</div>' +
        '<div class="signout-seal" aria-hidden="true">' +
          '<div class="signout-ripple signout-ripple--1"></div>' +
          '<div class="signout-ripple signout-ripple--2"></div>' +
          '<svg class="signout-orbit" viewBox="0 0 112 112">' +
            '<g class="signout-orbit-spin">' +
              '<circle cx="56" cy="56" r="53" fill="none" stroke="rgba(165,214,167,0.28)" stroke-width="1.3" stroke-dasharray="28 18 8 18" stroke-linecap="round"/>' +
            '</g>' +
          '</svg>' +
          '<svg class="signout-ring" viewBox="0 0 100 100">' +
            '<defs>' +
              '<linearGradient id="signoutEmeraldGrad" x1="0%" y1="0%" x2="100%" y2="100%">' +
                '<stop offset="0%" stop-color="#a5d6a7"/>' +
                '<stop offset="55%" stop-color="#66bb6a"/>' +
                '<stop offset="100%" stop-color="#2e7d32"/>' +
              '</linearGradient>' +
            '</defs>' +
            '<circle class="signout-ring-track" cx="50" cy="50" r="46"></circle>' +
            '<circle class="signout-ring-fill" cx="50" cy="50" r="46" stroke="url(#signoutEmeraldGrad)"></circle>' +
          '</svg>' +
          '<div class="signout-core">' +
            '<span class="signout-icon-layer signout-icon-lock">' +
              '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                '<rect x="4" y="11" width="16" height="10" rx="2.5"/>' +
                '<path d="M8 11V7.5a4 4 0 0 1 8 0V11"/>' +
              '</svg>' +
            '</span>' +
            '<span class="signout-icon-layer signout-icon-check">' +
              '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">' +
                '<polyline class="signout-check-stroke" points="20 6 9 17 4 12"/>' +
              '</svg>' +
            '</span>' +
          '</div>' +
        '</div>' +
        '<div class="signout-copy">' +
          '<div class="signout-copy-state signout-copy-working">' +
            '<h1 class="signout-heading">Signing out…</h1>' +
            '<p class="signout-sub signout-why-working"></p>' +
          '</div>' +
          '<div class="signout-copy-state signout-copy-done">' +
            '<h1 class="signout-heading">Signed out</h1>' +
            '<p class="signout-sub">You’re safely signed out of Muster.</p>' +
          '</div>' +
        '</div>' +
        '<div class="signout-shimmer" aria-hidden="true"><div class="signout-shimmer-bar"></div></div>' +
      '</section>' +
      '<div class="signout-curtain" aria-hidden="true"></div>';

    var whyEl = screen.querySelector('.signout-why-working');
    if (whyEl) whyEl.textContent = SIGN_OUT_WHY[reasonType] || 'Securing your session';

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

/** Waits 3 seconds for the sign-out animation, then calls done() to redirect to sign-in. */
function afterSignOutScreen(screen, done) {
  var finished = false;
  var finish = function () { if (!finished) { finished = true; done(); } };
  if (!screen || document.hidden || typeof requestAnimationFrame !== 'function') { finish(); return; }
  // counted from the first frame that shows it, so a busy page cannot shorten it
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      document.documentElement.classList.add('signout-shut');
      setTimeout(function () { screen.classList.add('is-running'); }, SIGN_OUT_RING_DELAY_MS);
      setTimeout(function () { screen.classList.add('is-done'); }, SIGN_OUT_DONE_MS);
      setTimeout(function () {
        screen.classList.add('is-leaving');
        setTimeout(finish, SIGN_OUT_LEAVE_MS);
      }, SIGN_OUT_HOLD_MS);
    });
  });
  setTimeout(finish, SIGN_OUT_HOLD_MS + SIGN_OUT_LEAVE_MS + 1500); // a tab put in the background draws no frames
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
