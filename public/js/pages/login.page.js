// ── Client-Side Timing Marks Collector ──
window._eamsLoginTiming = {
  marks: {},
  durations: {},
  initTime: (window.performance && performance.now) ? performance.now() : Date.now(),

  mark: function (name, metadata) {
    var now = (window.performance && performance.now) ? performance.now() : Date.now();
    var relMs = Math.round(now - this.initTime);
    this.marks[name] = relMs;
    try {
      if (window.performance && performance.mark) {
        performance.mark('eams-login-' + name);
      }
    } catch (e) {}

    if (this.marks.submit && name !== 'submit') {
      this.durations['submit_to_' + name] = relMs - this.marks.submit;
    }
    if (this.marks.load && name !== 'load') {
      this.durations['load_to_' + name] = relMs - this.marks.load;
    }

    if (metadata) {
      if (!this.meta) this.meta = {};
      this.meta[name] = metadata;
    }

    try {
      sessionStorage.setItem('eams_login_timing', JSON.stringify({
        marks: this.marks,
        durations: this.durations,
        meta: this.meta,
        serverTiming: this.serverTiming || null
      }));
    } catch (e) {}

    var isDebug = (window._pubSettings && window._pubSettings.advanced && window._pubSettings.advanced.debugMode) || window._eamsDebug;
    if (isDebug) {
      console.log('[Timing Mark] ' + name + ' at +' + relMs + 'ms' + (metadata ? ' (' + JSON.stringify(metadata) + ')' : ''));
    }
  },

  setServerTiming: function (headerValue) {
    if (!headerValue) return;
    this.serverTiming = headerValue;
    try {
      sessionStorage.setItem('eams_login_timing', JSON.stringify({
        marks: this.marks,
        durations: this.durations,
        meta: this.meta,
        serverTiming: this.serverTiming
      }));
    } catch (e) {}
    var isDebug = (window._pubSettings && window._pubSettings.advanced && window._pubSettings.advanced.debugMode) || window._eamsDebug;
    if (isDebug) {
      console.log('[Server-Timing]:', headerValue);
    }
  }
};

// ── Device Identity Context ──
function getOrCreateDeviceInstallId() {
  try {
    var id = localStorage.getItem('eams_device_install_id');
    if (!id) {
      if (window.crypto && window.crypto.randomUUID) {
        id = window.crypto.randomUUID();
      } else {
        id = 'inst_' + Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
      }
      localStorage.setItem('eams_device_install_id', id);
    }
    return id;
  } catch (e) {
    return 'inst_ephemeral_' + Date.now();
  }
}

function detectBrowserAndOS() {
  var ua = navigator.userAgent || '';
  var browser = 'Other';
  var os = 'Other';

  if (/edg/i.test(ua)) browser = 'Edge';
  else if (/brave/i.test(ua)) browser = 'Brave';
  else if (/opr|opera/i.test(ua)) browser = 'Opera';
  else if (/chrome|crios/i.test(ua)) browser = 'Chrome';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/safari/i.test(ua)) browser = 'Safari';

  if (/windows/i.test(ua)) os = 'Windows';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
  else if (/mac os|macintosh/i.test(ua)) os = 'MacOS';
  else if (/linux/i.test(ua)) os = 'Linux';

  return { browser: browser, os: os };
}

function getClientDeviceInfo() {
  var installId = getOrCreateDeviceInstallId();
  var bOs = detectBrowserAndOS();
  var deviceType = /Mobile|Android|iPhone|iPad/i.test(navigator.userAgent)
    ? 'Mobile'
    : (/Tablet/i.test(navigator.userAgent) ? 'Tablet' : 'Desktop');
  var deviceName = bOs.browser + ' on ' + bOs.os + ' (' + deviceType + ')';

  return {
    installId: installId,
    deviceId: installId,
    deviceName: deviceName,
    deviceType: deviceType,
    browser: bOs.browser,
    os: bOs.os,
    platform: navigator.platform || 'Unknown',
    userAgent: navigator.userAgent || '',
    screen: window.screen ? (window.screen.width + 'x' + window.screen.height + ' (' + (window.screen.colorDepth || 24) + '-bit)') : null,
    pixelRatio: window.devicePixelRatio || 1,
    language: navigator.language || navigator.userLanguage || 'en',
    timezone: (window.Intl && Intl.DateTimeFormat) ? Intl.DateTimeFormat().resolvedOptions().timeZone : null,
    touchSupport: ('ontouchstart' in window) || (navigator.maxTouchPoints > 0),
    hardwareConcurrency: navigator.hardwareConcurrency || null
  };
}

// ── Fast Background Geolocation Prefetch ──
var locPromise = null;
var locState = { s: 'idle', p: null, code: null, at: null };

// 'granted', 'denied' or 'prompt' once the browser has told us; '' when it cannot say.
var locPermission = '';

function toggleLocHelp(show) {
  var drawer = document.getElementById('loc-help-drawer');
  if (!drawer) return;
  drawer.style.display = show ? 'block' : 'none';
}

function getLocationFast() {
  if (!navigator.geolocation) {
    var err = new Error('Geolocation unsupported');
    err.code = 2;
    return Promise.reject(err);
  }
  var once = function (o) {
    return new Promise(function (ok, no) {
      navigator.geolocation.getCurrentPosition(ok, no, o);
    });
  };

  if (typeof Promise.any === 'function') {
    return Promise.any([
      once({ enableHighAccuracy: false, maximumAge: 5 * 60 * 1000, timeout: 4000 }),
      once({ enableHighAccuracy: true, maximumAge: 0, timeout: 12000 })
    ]).catch(function (agg) {
      var err = (agg && agg.errors) ? (agg.errors.find(function (e) { return e.code === 1; }) || agg.errors[0]) : agg;
      throw err;
    });
  }

  // Fallback for older browsers without Promise.any
  return once({ enableHighAccuracy: false, maximumAge: 5 * 60 * 1000, timeout: 4000 })
    .catch(function () {
      return once({ enableHighAccuracy: true, maximumAge: 0, timeout: 12000 });
    });
}

function prefetchLocation(force) {
  if (locPromise && !force) return locPromise;
  locPromise = getLocationFast().then(
    function (p) {
      locState = { s: 'ready', p: p, code: null, at: Date.now() };
      window._eamsLoginTiming.mark('location ready', { accuracy: p.coords.accuracy });
      toggleLocHelp(false);
      return p;
    },
    function (e) {
      var code = (e && e.code) ? e.code : 2;
      locState = { s: 'error', p: null, code: code, at: Date.now() };
      window._eamsLoginTiming.mark('location ready', { error: true, code: code });
      if (code === 1 && !window._eamsIsDev && !window._eamsLocDisabled) toggleLocHelp(true);
      throw e;
    }
  );
  return locPromise;
}

// User-only sign-in (Smart Board login is handled exclusively in board.html)

// ── Page Initialization ──
document.addEventListener('DOMContentLoaded', function () {
  window._eamsLoginTiming.mark('load');

  // Location is not requested on load: the browser asks when Sign In is pressed.

  var firstFocusRecorded = false;
  function handleFirstFocus() {
    if (!firstFocusRecorded) {
      firstFocusRecorded = true;
      window._eamsLoginTiming.mark('first focus');
    }
  }

  var uInp = document.getElementById('lu');
  var pInp = document.getElementById('lp');
  if (uInp) uInp.addEventListener('focusin', handleFirstFocus, { once: true });
  if (pInp) pInp.addEventListener('focusin', handleFirstFocus, { once: true });

  // Pre-check permissions without prompting
  if (navigator.permissions && navigator.permissions.query) {
    navigator.permissions.query({ name: 'geolocation' }).then(function (s) {
      locPermission = s.state;
      if (s.state === 'denied') {
        if (!window._eamsIsDev && !window._eamsLocDisabled) toggleLocHelp(true);
      } else if (s.state === 'granted') {
        prefetchLocation();
      }
      s.onchange = function () {
        locPermission = s.state;
        if (s.state === 'granted') {
          locPromise = null;
          prefetchLocation(true);
        } else if (s.state === 'denied') {
          locPromise = null;
          locState = { s: 'error', p: null, code: 1, at: Date.now() };
          if (!window._eamsIsDev && !window._eamsLocDisabled) toggleLocHelp(true);
        }
      };
    }).catch(function () {});
  }

  function sanitizeReturnUrl(url) {
    if (!url || typeof url !== 'string') return null;
    var trimmed = url.trim();
    // Reject absolute URLs, scheme-relative URLs, backslashes, and script URIs
    if (/^(?:[a-z]+:|\/\/|\\)/i.test(trimmed)) return null;
    if (/^(?:javascript|data|vbscript):/i.test(trimmed)) return null;
    // New-form address (/hod/attendance/daily?pop=...): rebuilt from its parsed parts, so it can only be a
    // same-site portal path (URL plan Task 3). Anything else starting with '/' is refused.
    if (trimmed.charAt(0) === '/') return window.MusterRoute ? window.MusterRoute.safeReturn(trimmed) : null;

    var allowedPages = [
      'attendance.html',
      'student.html',
      'teacher.html',
      'selector.html',
      'controller.html',
      'admin.html',
      'manage.html',
      'control.html',
      'bulk.html',
      'export.html',
      'logs.html',
      'rooms.html',
      'settings.html',
      'timetable.html'
    ];

    var pageMatch = trimmed.match(/^([a-zA-Z0-9_\-]+\.html)(?:\?.*)?$/);
    if (pageMatch && allowedPages.includes(pageMatch[1].toLowerCase())) {
      return trimmed;
    }
    return null;
  }

  const params = new URLSearchParams(window.location.search);
  const type = params.get('type') || 'info';
  const time = parseInt(params.get('time') || '0', 10);
  const method = params.get('method');
  const action = params.get('action');
  const returnUrl = sanitizeReturnUrl(params.get('returnUrl') || params.get('redirect') || params.get('next'));

  try {
    if (sessionStorage.getItem('eams_pw_changed_flash') === '1') {
      sessionStorage.removeItem('eams_pw_changed_flash');
      msgToast('Password changed successfully! Please sign in again with your new password.', 'success');
      if (pInp) pInp.value = '';
      if (uInp && !uInp.value) uInp.focus();
      else if (pInp) pInp.focus();
    }
  } catch (_) {}

  if (method === 'att') {
    const sid = params.get('sid') || '';
    const qid = params.get('qid') || '';
    let t = params.get('t');
    if (!t) {
      t = btoa(String(Date.now()));
    }
    const attReturnUrl = 'attendance.html?sid=' + encodeURIComponent(sid) + '&qid=' + encodeURIComponent(qid) + '&t=' + encodeURIComponent(t);
    sessionStorage.setItem('eams_return_url', attReturnUrl);

    // Update URL with &t=<encryptedTime>
    history.replaceState({}, '', '/signin?method=att&sid=' + encodeURIComponent(sid) + '&qid=' + encodeURIComponent(qid) + '&t=' + encodeURIComponent(t));

    // Fast-path: if student is already authenticated, redirect straight to attendance
    const existingToken = sessionStorage.getItem('eams_token');
    let existingUser = null;
    try { existingUser = JSON.parse(sessionStorage.getItem('eams_user')); } catch (e) {}
    if (existingToken && existingUser && existingUser.role === 'student') {
      window.location.href = attReturnUrl;
      return;
    }
  } else if (returnUrl) {
    sessionStorage.setItem('eams_return_url', returnUrl);
    var verify = params.get('verify') === 'true';
    if (verify) {
      sessionStorage.setItem('eams_verify_return', 'true');
    }
    history.replaceState({}, '', '/signin?returnUrl=' + encodeURIComponent(returnUrl) + (verify ? '&verify=true' : ''));

    // Check if user is already logged in
    var existingToken = sessionStorage.getItem('token') || sessionStorage.getItem('eams_token');
    var existingUser = null;
    try { existingUser = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('eams_user')); } catch (e) {}
    if (existingToken && existingUser) {
      if (verify && returnUrl.indexOf('timetable') !== -1) {
        if (canUserAccessTimetable(existingUser)) {
          sessionStorage.removeItem('eams_return_url');
          sessionStorage.removeItem('eams_verify_return');
          window.location.href = returnUrl;
          return;
        } else {
          sessionStorage.removeItem('eams_return_url');
          sessionStorage.removeItem('eams_verify_return');
          history.replaceState({}, '', '/signin');
          var errBox = document.getElementById('lerr');
          if (errBox) {
            errBox.textContent = 'User is not authorized to access this page. Coordinator or Admin credentials required.';
            errBox.style.display = 'block';
          }
          msgToast('User is not authorized to access Timetable page.', 'error');
        }
      } else if (!verify) {
        sessionStorage.removeItem('eams_return_url');
        window.location.href = returnUrl;
        return;
      }
    }
  } else if (action === 'change-password') {
    var pendingPwToken = null;
    var pendingPwUser = null;
    try {
      pendingPwToken = sessionStorage.getItem('eams_pw_change_token');
      pendingPwUser = JSON.parse(sessionStorage.getItem('eams_pw_change_user') || 'null');
    } catch (_) {}
    if (pendingPwToken) {
      openLoginPasswordChangeModal(pendingPwToken, pendingPwUser, '', sessionStorage.getItem('eams_pw_skip_current') === '1');
    } else {
      history.replaceState({}, '', '/signin');
      msgToast('Please sign in with your current credentials to update your password.', 'info');
    }
  } else {
    history.replaceState({}, '', '/signin');
  }


  var currentToken = sessionStorage.getItem('eams_token');
  var logoutReason = params.get('logout');
  var hasPendingPwChange = action === 'change-password' && Boolean(sessionStorage.getItem('eams_pw_change_token'));
  if (!currentToken && !logoutReason && !hasPendingPwChange && typeof window.DeviceKey === 'object' && typeof window.DeviceKey.trySessionRefresh === 'function') {
    window.DeviceKey.trySessionRefresh().then(function (res) {
      if (res && res.maintenance) {
        try { sessionStorage.setItem('maint_data', JSON.stringify(res)); } catch (_) {}
        doRedirect('/maintenance');
        return;
      }
      if (res && (res.requiresPasswordChange || res.code === 'PASSWORD_CHANGE_REQUIRED')) {
        openLoginPasswordChangeModal(res.pwChangeToken, res.user, res.error);
        return;
      }
      if (res && res.token && res.user && res.user.role === 'student') {
        if (method === 'att') {
          var sid = params.get('sid') || '';
          var qid = params.get('qid') || '';
          var t = params.get('t') || btoa(String(Date.now()));
          window.location.href = '/attendance.html?sid=' + encodeURIComponent(sid) + '&qid=' + encodeURIComponent(qid) + '&t=' + encodeURIComponent(t);
        } else if (returnUrl && !/^\/?(admin|teacher)(\.html|\/|\?|$)/.test(returnUrl)) {
          sessionStorage.removeItem('eams_return_url');
          window.location.href = returnUrl;
        } else {
          window.location.href = '/student';
        }
      }
    }).catch(function () {});
  }

  var logoutNotice = params.get('logout') || params.get('reason');
  switch (logoutNotice) {
    case 'timeout':
      msgToast('Session expired. Please Sign in again.', type);
      break;
    case 'restricted':
      var rMsg = 'Your account is restricted. Please contact an administrator.';
      msgToast(rMsg, 'error');
      var rErrBox = document.getElementById('lerr');
      if (rErrBox) { rErrBox.textContent = rMsg; rErrBox.style.display = 'block'; }
      break;
    case 'locked':
      var lkMsg = 'Your account is locked. Please contact an administrator.';
      msgToast(lkMsg, 'error');
      var lkErrBox = document.getElementById('lerr');
      if (lkErrBox) { lkErrBox.textContent = lkMsg; lkErrBox.style.display = 'block'; }
      break;
    case 'suspended':
      var spMsg = 'Your account is suspended. Please contact an administrator.';
      msgToast(spMsg, 'error');
      var spErrBox = document.getElementById('lerr');
      if (spErrBox) { spErrBox.textContent = spMsg; spErrBox.style.display = 'block'; }
      break;
    case 'inactive':
      var inMsg = 'Your account is inactive. Please contact an administrator.';
      msgToast(inMsg, 'error');
      var inErrBox = document.getElementById('lerr');
      if (inErrBox) { inErrBox.textContent = inMsg; inErrBox.style.display = 'block'; }
      break;
    case 'deactivated':
      var dMsg = 'Your account has been deactivated. Please contact an administrator.';
      msgToast(dMsg, 'error');
      var dErrBox = document.getElementById('lerr');
      if (dErrBox) { dErrBox.textContent = dMsg; dErrBox.style.display = 'block'; }
      break;
    case 'device_revoked':
      var dvMsg = 'Your trusted device was revoked or replaced. Please sign in again.';
      msgToast(dvMsg, 'error');
      var dvErrBox = document.getElementById('lerr');
      if (dvErrBox) { dvErrBox.textContent = dvMsg; dvErrBox.style.display = 'block'; }
      break;
    case 'manual':
      msgToast('Logged out successfully.', type);
      break;
    case 'error':
      msgToast('Logged out due to an unexpected error.', type);
      break;
  }

  if (params.get('bootstrap') === 'complete') {
    msgToast('Initial setup completed successfully! Please sign in with your new password.', 'success');
  }

  if (sessionStorage.getItem('eams_bootstrapPending') === '1' && sessionStorage.getItem('eams_token')) {
    initBootstrapWizard();
  }

  if (time > 0) { setTimeout(hideMsgToast, time); }
});

function canUserAccessTimetable(user) {
  if (!user) return false;
  if (user.isSudoAdmin || user.isSuperAdmin || user.isSubAdmin || user.isAdmin) return true;
  if (['sudoAdmin', 'superAdmin', 'subAdmin', 'admin'].includes(user.accessRole)) return true;
  if (user.role === 'admin' || user.role === 'sudo') return true;
  if (user.isTimeTableCoordinator === true || user.isHod === true || user.isPrincipal === true) return true;
  if (user.pages && (user.pages.timetable || user.pages['timetable'])) return true;
  if (user.access && (user.access.level === 'full' || user.access.level === 'sudo' || (Array.isArray(user.access.pages) && user.access.pages.includes('timetable')) || (user.access.pages && user.access.pages.timetable))) return true;
  if (Array.isArray(user.pageRights) && user.pageRights.some(function(p) { return p && p.enabled !== false && (p.page === '*' || p.page === 'timetable'); })) return true;
  if (Array.isArray(user.specials) && user.specials.some(function (s) { return s && (s.option === 'isAdmin' || s.option === 'isHod' || s.option === 'isTimeTableCoordinator'); })) return true;
  return false;
}

function msgToast(message, type) {
  if (typeof window.dbToast === "function") {
    window.dbToast(message, type || "info");
  }
}

function hideMsgToast() {
  if (typeof window.clearDbToasts === "function") {
    window.clearDbToasts();
  }
}

(function checkPublicStatusOnLoad() {
  fetch('/api/settings/public?_t=' + Date.now())
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d) return;
      window._pubSettings = d;

      // Maintenance Check & Brand Logo
      var mPhase = d.maintenancePhase || null;
      var maintOn = Boolean((d.maintenance && d.maintenance.active) || (d.timetableMaintenance && d.timetableMaintenance.active) || (mPhase && (mPhase.phase === 'closing' || mPhase.phase === 'active' || mPhase.phase === 'running-late')));
      (function syncLoginMaintBrand(on) {
        var maintUrl = '/assets/MusterMaintenance.png';
        var icons = document.querySelectorAll('link[rel~="icon"]');
        for (var i = 0; i < icons.length; i++) {
          var ln = icons[i];
          if (!ln.getAttribute('data-default-href')) {
            ln.setAttribute('data-default-href', ln.getAttribute('href') || '/img/brand/muster-mark.svg');
            ln.setAttribute('data-default-type', ln.getAttribute('type') || 'image/svg+xml');
          }
          ln.setAttribute('type', on ? 'image/png' : ln.getAttribute('data-default-type'));
          ln.setAttribute('href', on ? maintUrl : ln.getAttribute('data-default-href'));
        }
        var lg = document.querySelector('.ll img.lg');
        if (lg) {
          if (!lg.getAttribute('data-default-src')) lg.setAttribute('data-default-src', lg.getAttribute('src') || '/assets/logo.png');
          lg.setAttribute('src', on ? maintUrl : lg.getAttribute('data-default-src'));
        }
      })(maintOn);
      if ((d.timetableMaintenance && d.timetableMaintenance.active) || (mPhase && (mPhase.phase === 'closing' || mPhase.phase === 'active' || mPhase.phase === 'running-late'))) {
        try {
          var existingTok = sessionStorage.getItem('eams_token');
          var existingUser = JSON.parse(sessionStorage.getItem('eams_user') || 'null');
          var existingAccess = JSON.parse(sessionStorage.getItem('eams_access') || 'null');
          if (existingTok && existingUser) {
            var isTtOnly = Boolean(
              ((d.timetableMaintenance && d.timetableMaintenance.active) || (mPhase && mPhase.timetableActive)) &&
              !(d.maintenance && d.maintenance.active) &&
              !(mPhase && !mPhase.timetableActive && (mPhase.phase === 'closing' || mPhase.phase === 'active' || mPhase.phase === 'running-late'))
            );
            var isTtCoordOrSuper = Boolean(
              existingUser.isTimeTableCoordinator ||
              existingUser.isSuperAdmin ||
              existingUser.accessRole === 'coordinator' ||
              (existingAccess && existingAccess.flags && (existingAccess.flags.isTimeTableCoordinator || existingAccess.flags.isSuper))
            );
            var isEx = Boolean(
              existingUser.isSudoAdmin || existingUser.role === 'sudo' ||
              (existingAccess && existingAccess.flags && (existingAccess.flags.isSudo || existingAccess.flags.isSpecialMaintenance)) ||
              (isTtOnly && isTtCoordOrSuper)
            );
            if (!isEx) {
              doRedirect('/maintenance');
              return;
            }
          }
        } catch (_) {}
      }

      // Active Broadcast Banner (public login shows ONLY emergency, circular, announcement, or maintenance)
      var bcast = d.broadcast;
      var bItems = (bcast && Array.isArray(bcast.items)) ? bcast.items : [];
      var chosenLogin = bItems.find(function (it) {
        if (!it || !it.message) return false;
        var isEmg = Boolean(it.emergency && it.category === 'alert');
        return isEmg || it.category === 'circular' || it.category === 'announcement' || it.source === 'timetable_maintenance' || it.source === 'system_maintenance';
      });
      if (d.maintenance && d.maintenance.active && (!chosenLogin || chosenLogin.source !== 'system_maintenance')) {
        var notice = document.getElementById('maint-notice');
        if (notice) notice.style.display = 'block';
      } else if (d.security && d.security.allowSignIn === false) {
        var restrictNotice = document.getElementById('maint-notice');
        if (restrictNotice) {
          restrictNotice.innerHTML = '<re-icon icon="shield-lock"></re-icon> <b>Sign-in restricted</b> — only Sudo Admin can sign in right now.';
          restrictNotice.style.display = 'block';
        }
      }
      if (!chosenLogin && bcast && bcast.systemBannerActive && bcast.systemBannerMessage) {
        var bTargets = Array.isArray(bcast.targetRoles) && bcast.targetRoles.length ? bcast.targetRoles : ['all'];
        var fbCat = String(bcast.systemBannerCategory || 'announcement').toLowerCase();
        var fbEmg = Boolean(bcast.systemBannerEmergency && fbCat === 'alert');
        if ((fbEmg || fbCat === 'circular' || fbCat === 'announcement') && (bcast.isForcedAll || bTargets.includes('all') || bTargets.includes('student') || bTargets.includes('teacher'))) {
          chosenLogin = {
            category: fbCat,
            emergency: fbEmg,
            statusTier: bcast.systemBannerStatus || '',
            level: bcast.systemBannerLevel || 'info',
            message: bcast.systemBannerMessage
          };
        }
      }
      if (chosenLogin) {
        var bMeta = (typeof MusterBroadcast !== 'undefined')
          ? MusterBroadcast.getMeta(chosenLogin.category, chosenLogin.level, chosenLogin.emergency)
          : { key: chosenLogin.category || 'announcement', badge: 'ANNOUNCEMENT', icon: 'bullhorn', defaultStatus: 'normal' };
        var effStatus = chosenLogin.statusTier || bMeta.defaultStatus || 'normal';

        var bannerBox = document.getElementById('login-broadcast-banner');
        if (!bannerBox) {
          bannerBox = document.createElement('div');
          bannerBox.id = 'login-broadcast-banner';
          bannerBox.className = 'muster-bc-banner';
          var formBox = document.querySelector('.lc') || document.body;
          if (formBox && formBox.firstChild) {
            formBox.insertBefore(bannerBox, formBox.firstChild);
          }
        }
        bannerBox.className = 'muster-bc-banner';
        bannerBox.setAttribute('role', chosenLogin.emergency ? 'alert' : 'status');
        bannerBox.setAttribute('aria-live', 'polite');
        bannerBox.dataset.bcType = bMeta.key || 'announcement';
        bannerBox.dataset.bcEmergency = chosenLogin.emergency ? 'true' : 'false';
        bannerBox.dataset.bcStatus = effStatus;
        while (bannerBox.firstChild) bannerBox.removeChild(bannerBox.firstChild);

        var iconWrap = document.createElement('span');
        iconWrap.className = 'mgb-icon';
        var reIco = document.createElement('re-icon');
        reIco.setAttribute('icon', bMeta.icon || 'bullhorn');
        reIco.setAttribute('size', '15');
        iconWrap.appendChild(reIco);

        var badgeEl = document.createElement('span');
        badgeEl.className = 'muster-bc-pill';
        badgeEl.textContent = bMeta.badge || 'ANNOUNCEMENT';

        var stEl = document.createElement('span');
        stEl.className = 'muster-bc-status';
        stEl.dataset.bcStatus = effStatus;
        stEl.textContent = effStatus.toUpperCase();

        var msgEl = document.createElement('span');
        msgEl.className = 'mgb-msg';
        msgEl.textContent = chosenLogin.message;

        bannerBox.appendChild(iconWrap);
        bannerBox.appendChild(badgeEl);
        if (chosenLogin.source !== 'system_maintenance') {
          bannerBox.appendChild(stEl);
        }
        bannerBox.appendChild(msgEl);
      }

      if (d.institution) {
        if (d.institution.institutionShort) {
          document.title = 'Muster – Sign In | ' + d.institution.institutionShort;
        }
        // The API falls back to "EAMS" when no institution name is configured;
        // keep the product name "Muster" in that case and show real names as-is.
        if (d.institution.institutionName && d.institution.institutionName !== 'EAMS' && d.institution.institutionName !== 'Muster') {
          var lb = document.getElementById('login-inst-name') || document.querySelector('.lb');
          if (lb) lb.textContent = d.institution.institutionName;
        }
      }

      // Environment & Geolocation Settings
      window._eamsIsDev = !!(d.isDev || (d.security && d.security.isDev));
      window._eamsLocDisabled = !!(d.security && d.security.loginLocationRequired === false);
      if (window._eamsIsDev || window._eamsLocDisabled) toggleLocHelp(false);
      if (window._eamsIsDev) {
        initDevModeUI();
      }
    })
    .catch(function () { });
})();

// Uses global escapeHtml from core/escape.js (loaded before this page script)

function openLoginPasswordChangeModal(pwChangeToken, userObj, message, skipCurrentPassword) {
  try {
    if (pwChangeToken) sessionStorage.setItem('eams_pw_change_token', pwChangeToken);
    if (userObj) sessionStorage.setItem('eams_pw_change_user', JSON.stringify(userObj));
    sessionStorage.setItem('eams_pw_skip_current', skipCurrentPassword ? '1' : '0');
    sessionStorage.removeItem('eams_token');
    sessionStorage.removeItem('eams_user');
    sessionStorage.removeItem('eams_access');
    sessionStorage.removeItem('eams_mustChangePw');
  } catch (_) {}

  try {
    history.replaceState({}, '', 'index.html?action=change-password');
  } catch (_) {}

  var opts = {
    pwChangeToken: pwChangeToken,
    user: userObj,
    message: message || '',
    skipCurrentPassword: Boolean(skipCurrentPassword),
    isLoginPage: true
  };

  if (typeof window.showForcePwModal === 'function') {
    window.showForcePwModal(opts);
    return;
  }
  var s = document.createElement('script');
  s.src = '/js/core/forceChangePw.js?v=20261231a';
  s.onload = function () {
    if (typeof window.showForcePwModal === 'function') {
      window.showForcePwModal(opts);
    }
  };
  (document.head || document.documentElement).appendChild(s);
}

// ── Unified Single-Call Sign In ──
var signingIn = false;

async function checkLoginMaintenanceFast(username) {
  try {
    var res = await fetch('/api/auth/maintenance-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username })
    });
    var data = await res.json().catch(function () { return null; });
    if (res.status === 503 || (data && (data.blocked || (data.maintenance && data.blocked !== false)))) {
      return data || { maintenance: true, blocked: true };
    }
    return null;
  } catch (_) {
    return null;
  }
}

async function doSignIn() {
  if (signingIn) return;
  if (window.__MUSTER_DEVTOOLS_LOCKED || window.__MUSTER_EXTENSION_RESTRICTED) return;
  window._eamsLoginTiming.mark('submit');

  var uInp = document.getElementById('lu');
  var pInp = document.getElementById('lp');
  var usernameInput = uInp ? uInp.value.trim() : '';
  var passwordInput = pInp ? pInp.value.trim() : '';
  var errorBox = document.getElementById('lerr');
  var signInButton = document.getElementById('lbn');
  if (errorBox) errorBox.style.display = 'none';

  if (!usernameInput || !passwordInput) {
    if (window._eamsIsDev && usernameInput && !passwordInput) {
      return doDevSignIn(usernameInput);
    }
    if (errorBox) {
      errorBox.textContent = 'Please enter username and password.';
      errorBox.style.display = 'block';
    }
    return;
  }

  signingIn = true;
  if (uInp) uInp.disabled = true;
  if (pInp) pInp.disabled = true;
  if (signInButton) {
    signInButton.disabled = true;
    signInButton.innerHTML = '<div class="spin"></div><span>Signing In…</span>';
  }

  // Auto-detect Smart Board Device ID
  var isBoardAuth = false;

  if (!isBoardAuth) {
    var fastMaintData = await checkLoginMaintenanceFast(usernameInput);
    window._eamsLoginTiming.mark('maint_check', { blocked: Boolean(fastMaintData) });
    if (fastMaintData) {
      try { sessionStorage.setItem('maint_data', JSON.stringify(fastMaintData)); } catch (_) {}
      doRedirect('/maintenance');
      return;
    }
  }

  var locationPayload = null;
  var locationErrorPayload = null;

  if (!isBoardAuth) {
    if (!locPromise) {
      prefetchLocation();
    }

    // If location is currently acquiring or idle, wait for it with a budget
    if (locState.s === 'requesting' || (locPromise && locState.s === 'idle')) {
      if (signInButton) {
        signInButton.innerHTML = '<div class="spin"></div><span>' + (locPermission === 'granted' ? 'Acquiring location…' : 'Allow location in your browser…') + '</span>';
      }
      // The server locks an account when location is not answered, so someone who is still reading
      // the browser's question gets a minute, not the 8 seconds a position fix needs.
      var waitBudgetMs = (window._eamsIsDev || window._eamsLocDisabled) ? 4000 : (locPermission === 'granted' ? 8000 : 60000);
      var timeoutTimer = null;
      var timeoutPromise = new Promise(function (resolve) {
        timeoutTimer = setTimeout(function () {
          resolve({ timeout: true });
        }, waitBudgetMs);
      });

      try {
        var raceResult = await Promise.race([locPromise, timeoutPromise]);
        clearTimeout(timeoutTimer);
        if (raceResult && raceResult.timeout && locState.s !== 'ready') {
          locationErrorPayload = 'PROMPT_TIMEOUT';
        }
      } catch (raceErr) {
        clearTimeout(timeoutTimer);
      }
    }

    if (locState.s === 'ready' && locState.p) {
      locationPayload = {
        latitude: locState.p.coords.latitude,
        longitude: locState.p.coords.longitude,
        accuracy: (typeof locState.p.coords.accuracy === 'number' && Number.isFinite(locState.p.coords.accuracy))
          ? Math.max(0, locState.p.coords.accuracy)
          : null,
        ageMs: Math.max(0, Date.now() - (locState.at || Date.now()))
      };
    } else if (locState.s === 'error') {
      if (locState.code === 1) {
        locationErrorPayload = 'PERMISSION_DENIED';
      } else if (locationErrorPayload !== 'PROMPT_TIMEOUT') {
        locationErrorPayload = 'POSITION_UNAVAILABLE';
      }
    }
  }

  var clientDevice = getClientDeviceInfo();
  var payload = {
    username: usernameInput,
    password: passwordInput,
    device: clientDevice,
    location: locationPayload,
    locationError: locationErrorPayload
  };

  if (window.DeviceKey && typeof window.DeviceKey.createDeviceProof === 'function') {
    try {
      var proof = await window.DeviceKey.createDeviceProof({
        username: String(usernameInput || '').trim().toLowerCase(),
        installId: clientDevice.installId
      });
      if (proof && proof.signature && proof.ts) {
        payload.deviceProof = proof;
      }
    } catch (_) {}
  }

  try {
    var response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    var serverTiming = response.headers ? response.headers.get('Server-Timing') : null;
    if (serverTiming) window._eamsLoginTiming.setServerTiming(serverTiming);
    window._eamsLoginTiming.mark('response', { endpoint: 'login', status: response.status });

    var data = await response.json();
    data._httpStatus = response.status;

    if (response.status === 503 || data.maintenance) {
      sessionStorage.setItem('maint_data', JSON.stringify(data));
      doRedirect('/maintenance');
      return;
    }

    if (data && (data.requiresPasswordChange || data.code === 'PASSWORD_CHANGE_REQUIRED')) {
      resetSignInUI();
      if (pInp) pInp.value = '';
      openLoginPasswordChangeModal(data.pwChangeToken, data.user, data.error, Boolean(data.skipCurrentPassword));
      return;
    }

    if (response.status === 423 || data.code === 'LOCATION_LOCKED') {
      resetSignInUI();
      toggleLocHelp(true);
      if (errorBox) {
        errorBox.textContent = data.error || 'Account locked for 1 hour due to denied location permission. Please contact administrator.';
        errorBox.style.display = 'block';
      }
      if (typeof dbToast === 'function') dbToast('Signing you in didn’t work. Check your details and try again.', 'error');
      if (pInp) pInp.value = '';
      return;
    }

    if (response.status === 403 && data.code === 'SYSTEM_DEVTOOLS_BLOCKED') {
      resetSignInUI();
      try {
        var untilMs = data.blockedUntil ? Date.parse(data.blockedUntil) : (Date.now() + 2 * 60 * 60 * 1000);
        if (Number.isFinite(untilMs)) localStorage.setItem('muster_devtools_lock_until', String(untilMs));
      } catch (_) {}
      window.location.replace('/signin?lock=devtools');
      return;
    }

    if (response.status === 403 && (data.code === 'LOCATION_REQUIRED' || data.code === 'LOCATION_INVALID')) {
      resetSignInUI();
      if (errorBox) {
        errorBox.textContent = data.error || 'Location coordinates are required to sign in.';
        errorBox.style.display = 'block';
      }
      if (typeof dbToast === 'function') dbToast('Signing you in didn’t work. Check your details and try again.', 'error');
      return;
    }

    if (response.status === 403 && (data.code === 'PORTAL_DISABLED' || data.code === 'STUDENTS_LOGIN_PAUSED' || data.portalDisabled)) {
      resetSignInUI();
      var msg = data.error || (data.code === 'STUDENTS_LOGIN_PAUSED' ? 'Students Login are paused temporary.' : 'Portal is currently disabled by administrator.');
      if (errorBox) {
        errorBox.textContent = msg;
        errorBox.style.display = 'block';
      }
      if (typeof dbToast === 'function') dbToast('Signing you in didn’t work. Check your details and try again.', 'error');
      if (pInp) pInp.value = '';
      return;
    }

    if (data && data.registration) {
      resetSignInUI();
      startDeviceRegistrationFlow(data);
      return;
    }

    if (!response.ok || data.error) {
      resetSignInUI();
      var errorMsg = data.error || 'Invalid credentials. Please try again.';
      if (data.fields && Array.isArray(data.fields) && data.fields.length > 0) {
        errorMsg = data.fields.map(function (f) { return (f.path ? f.path + ': ' : '') + f.message; }).join('; ');
      }
      if (errorBox) {
        errorBox.textContent = errorMsg;
        errorBox.style.display = 'block';
      }
      if (typeof dbToast === 'function') {
        if (data.code === 'ACCOUNT_RESTRICTED' || /restricted/i.test(errorMsg)) {
          dbToast('Your account is restricted. Please contact an administrator.', 'error');
        } else {
          dbToast('Signing you in didn’t work', 'error', { status: response.status, data: data, message: errorMsg });
        }
      }
      if (pInp) pInp.value = '';
      return;
    }

    if (signInButton) {
      signInButton.innerHTML = '<span>Signed in</span>';
      signInButton.classList.add('is-done');
    }
    // Success!
    handleLoginResponse(data);
  } catch (netErr) {
    resetSignInUI();
    if (errorBox) {
      errorBox.textContent = 'Cannot reach server. Please check your network and try again.';
      errorBox.style.display = 'block';
    }
    if (typeof dbToast === 'function') dbToast('Signing you in didn’t work. Check your details and try again.', 'error');
  }
}

async function startDeviceRegistrationFlow(regData) {
  var loginForm = document.getElementById('login-form');
  var heading = document.getElementById('login-heading');
  var sbLinkWrap = document.querySelector('.sb-toggle-wrap');
  var regPanel = document.getElementById('device-reg-panel');

  if (loginForm) loginForm.style.display = 'none';
  if (sbLinkWrap) sbLinkWrap.style.display = 'none';
  if (heading) heading.textContent = 'Device Registration';

  if (!regPanel) {
    regPanel = document.createElement('div');
    regPanel.id = 'device-reg-panel';
    if (loginForm && loginForm.parentNode) {
      loginForm.parentNode.insertBefore(regPanel, loginForm.nextSibling);
    }
  }
  regPanel.style.display = 'block';

  var studentName = (regData.student && (regData.student.fullName || regData.student.username)) || 'Student';
  var safeStudentName = typeof escapeHtml === 'function' ? escapeHtml(studentName) : String(studentName).replace(/[<>&"']/g, '');
  var pwaStatus = window.DeviceKey ? window.DeviceKey.checkIosPwaStatus() : { isIos: false, needsHomeScreen: false };
  var xSvg = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/></svg>';
  var okSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 12.5 4.3 4.3L18.5 8"/></svg>';
  var phSvg = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none;margin-top:2px;"><rect x="6.5" y="2.5" width="11" height="19" rx="3"/><path d="M11 18.5h2"/></svg>';

  regPanel.innerHTML = `
    <div class="dr-head">
      <button type="button" class="dr-x" id="dr-x-btn" aria-label="Cancel">${xSvg}</button>
      <h2>New phone</h2>
    </div>
    <div class="dr-body">
      <h1 class="dr-title">Registering this phone for ${safeStudentName}</h1>
      <p class="dr-lead">Only a registered phone can mark your attendance.</p>
      <ul class="dr-jobs" id="reg-jobs">
        <li class="on"><em>${okSvg}</em>Making a key that stays on this phone</li>
        <li class=""><em>${okSvg}</em>Sending it to Muster</li>
        <li class=""><em>${okSvg}</em>Getting your code</li>
      </ul>
      ${pwaStatus.needsHomeScreen ? `
        <div class="dr-ios">${phSvg}<span><b style="font-weight:600;">On an iPhone?</b> First tap Share, then Add to Home Screen, and open Muster from there. Safari clears the registration after 7 days otherwise.</span></div>
      ` : ''}
    </div>
  `;
  var drX = document.getElementById('dr-x-btn');
  if (drX) drX.onclick = function () { resetToSignInForm(); };

  function setJobStep(n) {
    var items = document.querySelectorAll('#reg-jobs li');
    items.forEach(function (li, i) { li.className = i < n ? 'd' : (i === n ? 'on' : ''); });
  }

  try {
    if (!window.DeviceKey) {
      throw new Error('Device key cryptographic module is not loaded');
    }

    // Generate / retrieve non-extractable key
    var keyEntry = await window.DeviceKey.initOrGetDeviceKey(regData.student.trackId);
    var installId = window.DeviceKey.getOrCreateInstallId();
    var fingerprintHash = await window.DeviceKey.getFingerprintHash();
    var deviceInfo = await window.DeviceKey.getDeviceInfo();
    var storedThumbprints = await window.DeviceKey.getAllStoredKeyThumbprints();

    setJobStep(1);

    // Submit public key to /api/devices/register/key
    var res = await fetch('/api/devices/register/key', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + regData.regToken
      },
      body: JSON.stringify({
        publicKeyJwk: {
          kty: keyEntry.publicKeyJwk.kty,
          crv: keyEntry.publicKeyJwk.crv,
          x: keyEntry.publicKeyJwk.x,
          y: keyEntry.publicKeyJwk.y
        },
        installId: installId,
        fingerprintHash: fingerprintHash,
        info: deviceInfo,
        storedKeyThumbprints: storedThumbprints
      })
    });

    var data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Failed to register device profile');
    }

    setJobStep(2);

    // Show 6-digit verification code on student screen
    var verifyCode = String(data.verifyCode || '');
    var formattedCode = verifyCode.length === 6 ? (verifyCode.slice(0, 3) + ' ' + verifyCode.slice(3)) : verifyCode;
    var expiresInSec = data.expiresInSec || 300;
    var totalExpSec = expiresInSec;

    regPanel.innerHTML = `
      <div class="dr-head">
        <button type="button" class="dr-x" id="dr-x-btn" aria-label="Cancel">${xSvg}</button>
        <h2>New phone</h2>
      </div>
      <div class="dr-body">
        <h1 class="dr-title">Show this code to your class advisor</h1>
        <p class="dr-lead">They type it on their own phone to approve yours.</p>
        <div class="dr-show">
          <div class="dr-code" aria-label="${escapeHtml(verifyCode.split('').join(' '))}">${escapeHtml(formattedCode)}</div>
          <div class="dr-bar" style="--p:100%"><i id="reg-code-bar"></i></div>
          <div class="dr-exp">Works for <span id="reg-code-timer">${Math.floor(expiresInSec / 60)}:${String(expiresInSec % 60).padStart(2, '0')}</span></div>
        </div>
        <div class="dr-wait" role="status"><i class="dr-beat"></i><span>Waiting for your advisor</span></div>
      </div>
      <div class="dr-foot">
        <button type="button" class="dr-cancel" id="reg-cancel-btn">Cancel registration</button>
      </div>
    `;

    var cancelFn = function () {
      clearInterval(pollTimer);
      clearInterval(countTimer);
      resetToSignInForm();
    };
    document.getElementById('reg-cancel-btn').onclick = cancelFn;
    var drX2 = document.getElementById('dr-x-btn');
    if (drX2) drX2.onclick = cancelFn;

    // Countdown timer
    var timerEl = document.getElementById('reg-code-timer');
    var barEl = document.getElementById('reg-code-bar');
    var secondsLeft = expiresInSec;
    var countTimer = setInterval(function () {
      secondsLeft--;
      if (secondsLeft <= 0) {
        clearInterval(countTimer);
        clearInterval(pollTimer);
        if (timerEl) timerEl.textContent = 'Expired';
        if (barEl) barEl.style.width = '0%';
        msgToast('Verification code expired. Please request a new code from your advisor.', 'error');
        resetToSignInForm();
        return;
      }
      var mins = Math.floor(secondsLeft / 60);
      var secs = String(secondsLeft % 60).padStart(2, '0');
      if (timerEl) timerEl.textContent = mins + ':' + secs;
      if (barEl && totalExpSec > 0) barEl.style.width = ((secondsLeft / totalExpSec) * 100).toFixed(1) + '%';
    }, 1000);

    // Poll verification status every 2.5s (advisor types 6-digit code -> device TRUSTED)
    var pollTimer = setInterval(async function () {
      try {
        var statusRes = await fetch('/api/devices/register/status?_t=' + Date.now(), {
          headers: { 'Authorization': 'Bearer ' + regData.regToken }
        });
        var statusData = await statusRes.json();
        if (statusData && statusData.verified) {
          clearInterval(pollTimer);
          clearInterval(countTimer);

          if (statusData.deviceTrackId && keyEntry) {
            keyEntry.deviceTrackId = statusData.deviceTrackId;
            try {
              await window.DeviceKey.storeKeyEntry(keyEntry);
            } catch (kErr) {}
          }

          // Confirmed!
          regPanel.innerHTML = `
            <div class="dr-done">
              <svg class="lp-reg ent ok" viewBox="416 584 1215 961" aria-hidden="true">
                <path class="l" d="m444 612 519 324v581H444z"></path>
                <path class="r" d="m1603 612-519 324v581h519z"></path>
                <path class="b" d="M576 1108h255M576 1300h255"></path>
                <path class="c" d="m1213 1212 105 134 177-261"></path>
              </svg>
              <h1 class="dr-title">Phone registered</h1>
              <p>Your class advisor approved it. Now sign in with your usual password.</p>
            </div>
            <div class="dr-done-foot">
              <button type="button" class="lbn" id="reg-done-btn"><span>Sign in with password</span></button>
            </div>
          `;

          document.getElementById('reg-done-btn').onclick = function () {
            resetToSignInForm();
          };
          msgToast('Device registered and trusted successfully!', 'success');
        } else if (statusData && statusData.error) {
          clearInterval(pollTimer);
          clearInterval(countTimer);
          msgToast(statusData.error, 'error');
          resetToSignInForm();
        }
      } catch (pollErr) {
        // network polling error, retry
      }
    }, 2500);

  } catch (err) {
    regPanel.innerHTML = `
      <div class="dr-done">
        <div style="font-size:36px;margin-bottom:8px;">❌</div>
        <h3 style="font-size:18px;font-weight:700;margin:0 0 6px;color:#b42318;">Registration Error</h3>
        <p style="font-size:14px;color:var(--td,#475569);margin:0 0 18px;line-height:1.5;">${typeof escapeHtml === 'function' ? escapeHtml(err.message || 'Could not complete device registration.') : String(err.message || 'Could not complete device registration.').replace(/[<>&"']/g, '')}</p>
      </div>
      <div class="dr-done-foot">
        <button type="button" class="lbn" id="reg-retry-btn"><span>Back to Sign In</span></button>
      </div>
    `;
    document.getElementById('reg-retry-btn').onclick = function () {
      resetToSignInForm();
    };
  }

  function resetToSignInForm() {
    if (regPanel) regPanel.style.display = 'none';
    if (loginForm) loginForm.style.display = 'block';
    if (sbLinkWrap) sbLinkWrap.style.display = 'block';
    if (heading) heading.textContent = 'Sign In';
    var pInp = document.getElementById('lp');
    if (pInp) { pInp.value = ''; pInp.focus(); }
  }
}

function doRedirect(url) {
  window._eamsLoginTiming.mark('redirect', { destination: url });
  var isMobile = window.matchMedia && window.matchMedia('(max-width: 768px)').matches;
  var flood = document.getElementById('lp-signedin-flood');
  var isMaint = /maintenance/i.test(String(url || ''));
  if (isMobile && flood && !isMaint) {
    try {
      var u = JSON.parse(sessionStorage.getItem('eams_user') || 'null');
      var rawName = (u && (u.fullName || u.name || u.username)) || '';
      var first = rawName ? rawName.trim().split(/\s+/)[0] : '';
      var h = new Date().getHours();
      var greet = h < 12 ? 'Good morning' : (h < 17 ? 'Good afternoon' : 'Good evening');
      var ttl = document.getElementById('lp-flood-title');
      var sub = document.getElementById('lp-flood-sub');
      if (ttl) ttl.textContent = first ? (greet + ', ' + first) : greet;
      if (sub) sub.textContent = /student/i.test(url) ? 'Opening your student page' : (/teacher/i.test(url) ? 'Opening your teacher page' : 'Opening your workspace');
      var reg = document.getElementById('lp-reg');
      if (reg) reg.classList.add('ok');
      flood.hidden = false;
      setTimeout(function () { window.location.href = url; }, 620);
      return;
    } catch (_) {}
  }
  window.location.href = url;
}

function handleLoginResponse(data) {
  // S11: Scrub legacy tokens and storage keys at login
  try {
    localStorage.removeItem('token');
    localStorage.removeItem('eams_token');
    localStorage.removeItem('user');
    sessionStorage.removeItem('token');
    sessionStorage.removeItem('user');
  } catch (e) {}
  sessionStorage.setItem('eams_token', data.token);
  sessionStorage.setItem('eams_sessionId', data.sessionId || '');
  sessionStorage.setItem('eams_session_class', data.sessionClass || 'staff');
  if (data.deviceTrackId) {
    sessionStorage.setItem('eams_device_track_id', data.deviceTrackId);
  }
  var isDevMode = !!(window._eamsIsDev || (window._pubSettings && (window._pubSettings.isDev || (window._pubSettings.security && window._pubSettings.security.isDev))));
  sessionStorage.setItem('eams_mustChangePw', data.mustChangePassword ? '1' : '0');
  var loginNow = Date.now().toString();
  sessionStorage.setItem('eams_login_time', loginNow);
  sessionStorage.setItem('eams_last_activity', loginNow);
  try { localStorage.setItem('eams_last_activity', loginNow); } catch (_) {}

  if (!isDevMode && data.bootstrapPending) {
    sessionStorage.setItem('eams_bootstrapPending', '1');
    sessionStorage.setItem('eams_user', JSON.stringify(data.user || {}));
    resetSignInUI();
    initBootstrapWizard();
    return;
  }

  if (data.identityType === 'board' || data.role === 'board') {
    if (data.board && data.board.deviceId) {
      localStorage.setItem('eams_board_deviceId', data.board.deviceId);
      // Scrub any plain text board passwords and tokens from persistent localStorage
      localStorage.removeItem('eams_board_key');
      localStorage.removeItem('eams_token');
      // Store device token for kiosk reboot recovery, and session token in sessionStorage
      localStorage.setItem('eams_board_token', data.token);
      sessionStorage.setItem('eams_board_token', data.token);
      sessionStorage.setItem('eams_token', data.token);
    }
    doRedirect('/board');
    return;
  }

  sessionStorage.setItem('eams_user', JSON.stringify(data.user));

  var rawReturnUrl = sessionStorage.getItem('eams_return_url');
  var returnUrl = typeof sanitizeReturnUrl === 'function'
    ? sanitizeReturnUrl(rawReturnUrl)
    : (window.MusterRoute && typeof window.MusterRoute.safeReturn === 'function'
        ? window.MusterRoute.safeReturn(rawReturnUrl)
        : (rawReturnUrl && /^\/(?!\/|\\)/.test(rawReturnUrl) && !/\\|%5c|%2f/i.test(rawReturnUrl) ? rawReturnUrl : null));
  var verifyReturn = sessionStorage.getItem('eams_verify_return') === 'true';

  if (returnUrl) {
    sessionStorage.removeItem('eams_return_url');
    sessionStorage.removeItem('eams_verify_return');
    // admin.html and teacher.html don't keep next (open default landing page)
    var cleanReturn = returnUrl.split('?')[0].replace(/^\//, '');
    if (cleanReturn === 'admin.html' || cleanReturn === 'teacher.html' || cleanReturn === 'admin' || cleanReturn === 'teacher') {
      // Discard and proceed to server redirectTo below
    } else {
      if (verifyReturn && returnUrl.indexOf('timetable') !== -1) {
        if (canUserAccessTimetable(data.user)) {
          doRedirect(returnUrl);
          return;
        } else {
          sessionStorage.removeItem('eams_token');
          sessionStorage.removeItem('eams_user');
          sessionStorage.removeItem('token');
          sessionStorage.removeItem('user');
          sessionStorage.removeItem('eams_sessionId');
          sessionStorage.removeItem('eams_return_url');
          sessionStorage.removeItem('eams_verify_return');
          history.replaceState({}, '', '/signin');
          resetSignInUI();
          var errBox = document.getElementById('lerr');
          if (errBox) {
            errBox.textContent = 'User is not authorized to access this page. Coordinator or Admin credentials required.';
            errBox.style.display = 'block';
          }
          msgToast('User is not authorized to access Timetable page.', 'error');
          var pInp = document.getElementById('lp');
          if (pInp) pInp.value = '';
          return;
        }
      }
      doRedirect(returnUrl);
      return;
    }
  }

  // Follow server-determined redirectTo
  var targetUrl = data.redirectTo || data.redirectUrl;
  if (targetUrl) {
    if (targetUrl.startsWith('/') && targetUrl.indexOf('/', 1) !== -1) {
      doRedirect(targetUrl);
      return;
    }
    if (targetUrl.startsWith('/')) targetUrl = targetUrl.slice(1);
    doRedirect(targetUrl);
    return;
  }

  if (data.role === 'student' || (data.user && data.user.role === 'student')) {
    doRedirect('/student');
    return;
  }

  var isTeacherRole = data.role === 'teacher' || (data.user && data.user.role === 'teacher');
  var isAdminTeacher = Boolean(
    data.role === 'admin' ||
    data.role === 'sudo' ||
    (data.user && (data.user.isAdmin || data.user.isSudoAdmin || data.user.isSuperAdmin || data.user.isSubAdmin || data.user.role === 'admin' || data.user.role === 'sudo'))
  );

  if (isAdminTeacher) {
    doRedirect('/home');
  } else {
    doRedirect('/teacher');
  }
}

function resetSignInUI() {
  signingIn = false;
  var signInButton = document.getElementById('lbn');
  var lbnTxt = document.getElementById('lbn-txt');
  if (signInButton) {
    signInButton.disabled = false;
    signInButton.innerHTML = '<span id="lbn-txt">Sign In</span>';
  }
  var lu = document.getElementById('lu');
  if (lu) {
    lu.disabled = false;
  }
  var lp = document.getElementById('lp');
  if (lp) {
    lp.disabled = false;
  }
}

['lu', 'lp'].forEach(function (fieldId) {
  var el = document.getElementById(fieldId);
  if (el) {
    el.addEventListener('keypress', function (event) {
      if (event.key === 'Enter') {
        doSignIn();
      }
    });
    el.addEventListener('input', syncLoginRegisterMark);
  }
});

function syncLoginRegisterMark() {
  var reg = document.getElementById('lp-reg');
  if (!reg) return;
  var lu = document.getElementById('lu');
  var lp = document.getElementById('lp');
  var gap = (lu && lu.value.trim() ? 0 : 75) + (lp && lp.value ? 0 : 75);
  reg.style.setProperty('--o', String(gap));
}

function togglePw(inputId, btn) {
  var inp = document.getElementById(inputId);
  if (!inp) return;

  var show = inp.type === 'password';
  inp.type = show ? 'text' : 'password';

  // Design's eye / eye-slash icons. A fresh svg with class "ico" replays the pop (login.css)
  var svgOpen = '<svg class="pw-ico ico" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">';
  btn.innerHTML = show
    ? svgOpen + '<path d="M3 3l18 18"></path><path d="M10.6 5.1A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6C3.9 8.4 2 12 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6"></path><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"></path></svg>'
    : svgOpen + '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
  btn.title = show ? 'Hide password' : 'Show password';
  btn.setAttribute('aria-label', btn.title);
  btn.setAttribute('aria-pressed', show ? 'true' : 'false');
}

// ── Desktop sign-in motion: typing headline + Sign In pointer light ──
// Runs at parse time (this script is at the end of <body>) so the headline
// starts empty before first paint. Visuals are scoped to ≥ 901px in login.css.
(function initSignInMotion() {
  var FULL = "You're here.\nThat counts.";
  var TYPE_SPEED_MS = 50;
  var START_DELAY_MS = 1000;
  var stage = document.querySelector('.lp');
  var typedEl = document.getElementById('lp-typed');
  var caretEl = document.getElementById('lp-caret');
  var ledeEl = document.getElementById('lp-lede');
  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // wait/done: blinking caret · typing: solid caret · rest: caret faded out
  function setPhase(phase) {
    if (caretEl) {
      caretEl.className = 'lp-caret' +
        ((phase === 'wait' || phase === 'done') ? ' blink' : '') +
        (phase === 'rest' ? ' gone' : '');
    }
    if (ledeEl) ledeEl.classList.toggle('show', phase === 'done' || phase === 'rest');
  }

  if (typedEl) {
    if (reduce) {
      typedEl.innerHTML = FULL.replace(/\n/g, '<br>');
      setPhase('done');
    } else {
      typedEl.textContent = '';
      setPhase('wait');
      var t = START_DELAY_MS;
      for (var i = 1; i <= FULL.length; i++) {
        var ch = FULL[i - 1];
        t += TYPE_SPEED_MS + (ch === ' ' ? 25 : 0) + Math.round(Math.random() * 30);
        (function (n, at) {
          setTimeout(function () {
            typedEl.innerHTML = escapeHtml(FULL.slice(0, n)).replace(/\n/g, '<br>');
            if (n === 1) setPhase('typing');
          }, at);
        })(i, t);
        if (ch === '.' && i < FULL.length) t += 380; // beat between sentences
      }
      setTimeout(function () { setPhase('done'); }, t + 150);
      setTimeout(function () { setPhase('rest'); }, t + 3600);
    }
  }

  // After the staggered entrance (last item ends ≈ 2.2s), stop it replaying
  // when the form is hidden and re-shown (e.g. after device registration).
  if (stage) {
    if (reduce) stage.classList.add('lp-settled');
    else setTimeout(function () { stage.classList.add('lp-settled'); }, 2400);
  }

  // Bound to the button element itself: resetSignInUI() rewrites its innerHTML.
  var signInBtn = document.getElementById('lbn');
  if (signInBtn) {
    signInBtn.addEventListener('pointermove', function (e) {
      var r = signInBtn.getBoundingClientRect();
      var k = r.width ? signInBtn.offsetWidth / r.width : 1; // undo the hover scale
      signInBtn.style.setProperty('--mx', ((e.clientX - r.left) * k) + 'px');
      signInBtn.style.setProperty('--my', ((e.clientY - r.top) * k) + 'px');
    });
  }
})();

// ══════════════════════════════════════════════════════════════════════════════
//  INITIAL SETUP BOOTSTRAP WIZARD
// ══════════════════════════════════════════════════════════════════════════════
var _bootstrapState = {
  step: 1,
  department: null,
  profile: null
};

function initBootstrapWizard() {
  var modal = document.getElementById('m-bootstrap-wizard');
  if (!modal) return;
  modal.style.display = 'flex';
  modal.classList.add('open');

  // Prevent closing by outside clicks
  modal.onclick = function(e) {
    if (e.target === modal) {
      e.stopPropagation();
    }
  };

  showBootstrapStep(1);
}

function showBootstrapStep(stepNum) {
  _bootstrapState.step = stepNum;
  var errEl = document.getElementById('bw-err-msg');
  if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }

  for (var i = 1; i <= 4; i++) {
    var panel = document.getElementById('bw-step-' + i);
    var ind = document.getElementById('bw-step-ind-' + i);
    var num = document.getElementById('bw-step-num-' + i);
    if (panel) panel.style.display = (i === stepNum) ? 'block' : 'none';
    if (ind && num) {
      if (i < stepNum) {
        ind.style.color = 'var(--success, #16a34a)';
        num.style.background = 'var(--success, #16a34a)';
        num.style.color = '#fff';
        num.textContent = '✓';
      } else if (i === stepNum) {
        ind.style.color = 'var(--gK, #2e7d32)';
        num.style.background = 'var(--gK, #2e7d32)';
        num.style.color = '#fff';
        num.textContent = String(i);
      } else {
        ind.style.color = 'var(--tmu, #5a7a5a)';
        num.style.background = 'var(--gLt, #e8f5e9)';
        num.style.color = 'var(--tmu, #5a7a5a)';
        num.textContent = String(i);
      }
    }
  }
}

function showBootstrapError(msg) {
  var errEl = document.getElementById('bw-err-msg');
  if (errEl) {
    errEl.textContent = msg;
    errEl.style.display = 'block';
  }
}

function submitBootstrapStep1() {
  var curPw = (document.getElementById('bw-cur-pw')?.value || '').trim();
  var newPw = (document.getElementById('bw-new-pw')?.value || '').trim();
  var confirmPw = (document.getElementById('bw-confirm-pw')?.value || '').trim();

  if (!curPw) return showBootstrapError('Please enter your current password.');
  if (!newPw) return showBootstrapError('Please enter a new password.');
  if (newPw.length < 8) return showBootstrapError('New password must be at least 8 characters long.');
  if (newPw !== confirmPw) return showBootstrapError('New passwords do not match.');
  if (curPw === newPw) return showBootstrapError('New password cannot be identical to current password.');

  var btn = document.getElementById('bw-btn-step1');
  var token = sessionStorage.getItem('eams_token');
  withBtn(btn, {
    busy: 'Creating…',
    done: 'Created',
    doneMs: 600,
    onDone: function() { showBootstrapStep(2); }
  }, function() {
    return fetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: JSON.stringify({ currentPassword: curPw, newPassword: newPw })
    })
    .then(function(r) { return r.json(); })
    .then(function(res) {
      if (res.error) throw new Error(res.error);
      return res;
    });
  }).catch(function(err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t change the password. Check your current password and', 'error', err);
    showBootstrapError(err && err.message ? err.message : 'Network error while updating password');
  });
}

function submitBootstrapStep2() {
  var name = (document.getElementById('bw-dept-name')?.value || '').trim();
  var code = (document.getElementById('bw-dept-code')?.value || '').trim().toUpperCase();
  var number = (document.getElementById('bw-dept-num')?.value || '').trim();

  if (!name) return showBootstrapError('Please enter department name.');
  if (!code) return showBootstrapError('Please enter department code.');

  var btn = document.getElementById('bw-btn-step2');
  var token = sessionStorage.getItem('eams_token');
  withBtn(btn, {
    busy: 'Creating…',
    done: 'Created',
    doneMs: 600,
    onDone: function() { showBootstrapStep(3); }
  }, function() {
    return fetch('/api/bootstrap/department', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: JSON.stringify({ name: name, code: code, number: number })
    })
    .then(function(r) { return r.json(); })
    .then(function(res) {
      if (res.error) throw new Error(res.error);
      _bootstrapState.department = res.department;
      return res;
    });
  }).catch(function(err) {
    if (typeof dbToast === 'function') dbToast('We couldn’t create the department just now', 'error', err);
    showBootstrapError(err && err.message ? err.message : 'Network error while creating department');
  });
}

function submitBootstrapStep3() {
  var fullName = (document.getElementById('bw-prof-name')?.value || '').trim();
  var employeeNo = (document.getElementById('bw-prof-emp')?.value || '').trim();
  var designation = (document.getElementById('bw-prof-desig')?.value || '').trim();
  var email = (document.getElementById('bw-prof-email')?.value || '').trim();

  if (!fullName || fullName.length < 2) return showBootstrapError('Please enter a valid full name.');

  var btn = document.getElementById('bw-btn-step3');
  var token = sessionStorage.getItem('eams_token');
  withBtn(btn, {
    busy: 'Creating…',
    done: 'Created',
    doneMs: 600,
    onDone: function() { showBootstrapStep(4); }
  }, function() {
    return fetch('/api/bootstrap/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: JSON.stringify({ fullName: fullName, employeeNo: employeeNo, designation: designation, email: email })
    })
    .then(function(r) { return r.json(); })
    .then(function(res) {
      if (res.error) throw new Error(res.error);
      _bootstrapState.profile = { fullName: fullName, employeeNo: employeeNo, designation: designation, email: email };
      try { sessionStorage.removeItem('eams_bootstrapPending'); } catch (e) {}
      return res;
    });
  }).catch(function(err) {
    if (typeof dbToast === 'function') dbToast('Finishing the setup didn’t work', 'error', err);
    showBootstrapError(err && err.message ? err.message : 'Network error while saving profile');
  });
}

function finishBootstrapAndLogout() {
  var token = sessionStorage.getItem('eams_token');
  var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[onclick*="finishBootstrapAndLogout"]');
  try {
    sessionStorage.clear();
  } catch (e) {}

  function completeResetOnIndex() {
    var modal = document.getElementById('m-bootstrap-wizard');
    if (modal) {
      modal.style.display = 'none';
      modal.classList.remove('open');
    }
    var pInp = document.getElementById('lp');
    if (pInp) { pInp.value = ''; pInp.focus(); }
    resetSignInUI();
  }

  if (token) {
    withBtn(btn, {
      busy: 'Signing in…',
      done: 'Signed in',
      doneMs: 500,
      onDone: completeResetOnIndex
    }, function() {
      return fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token }
      });
    }).catch(function(_dbErr) {
      if (typeof dbToast === 'function') dbToast('We couldn’t sign you out just now', 'error', _dbErr);
      completeResetOnIndex();
    });
  } else {
    completeResetOnIndex();
  }
}

// ══════════════════════════════════════════════════════
//  DEVELOPMENT QUICK-LOGIN FLOATING WIDGET
// ══════════════════════════════════════════════════════

var _devUsersList = [];
var _devActiveTab = 'all';

function initDevModeUI() {
  var pInp = document.getElementById('lp');
  if (pInp) {
    pInp.removeAttribute('required');
    pInp.setAttribute('placeholder', 'Enter password (optional in dev)');
  }
  var uInp = document.getElementById('lu');
  if (uInp) {
    uInp.setAttribute('placeholder', 'Enter username (press Enter in dev)');
  }
  initDevFloatingWidget();
}

async function doDevSignIn(username) {
  if (!username) return;
  if (signingIn) return;
  signingIn = true;

  var uInp = document.getElementById('lu');
  if (uInp) uInp.value = username;

  var btn = document.getElementById('lbn');
  var activeItem = document.querySelector('.dev-user-item[data-username="' + username + '"]');
  if (activeItem) {
    activeItem.classList.add('loading');
  }

  try {
    await withBtn(btn, { busy: 'Signing In…', done: 'Signed in' }, async function () {
      var deviceInfo = getClientDeviceInfo();
      var devLocation = (locState && locState.s === 'ready' && locState.p) ? {
        latitude: locState.p.coords.latitude,
        longitude: locState.p.coords.longitude,
        accuracy: (typeof locState.p.coords.accuracy === 'number' && Number.isFinite(locState.p.coords.accuracy))
          ? Math.max(0, locState.p.coords.accuracy)
          : null,
        ageMs: Math.max(0, Date.now() - (locState.at || Date.now()))
      } : null;
      var res = await fetch('/api/auth/dev-login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify({
          username: username,
          device: deviceInfo,
          location: devLocation
        })
      });

      var data = await res.json().catch(function () { return {}; });
      if (res.status === 503 || (data && data.maintenance)) {
        try { sessionStorage.setItem('maint_data', JSON.stringify(data)); } catch (_) {}
        if (activeItem) activeItem.classList.remove('loading');
        doRedirect('/maintenance');
        return data;
      }
      if (!res.ok || data.error) {
        var devErrorMsg = data.error || 'Dev sign-in failed';
        if (data.fields && Array.isArray(data.fields) && data.fields.length > 0) {
          devErrorMsg = data.fields.map(function (f) { return (f.path ? f.path + ': ' : '') + f.message; }).join('; ');
        }
        var devErr = new Error(devErrorMsg);
        devErr.code = data.code || '';
        devErr.status = res.status;
        devErr.data = data;
        throw devErr;
      }

      if (activeItem) activeItem.classList.remove('loading');
      handleLoginResponse(data);
      return data;
    });
  } catch (err) {
    console.error('[dev-login error]', err);
    signingIn = false;
    if (activeItem) activeItem.classList.remove('loading');
    var errorBox = document.getElementById('lerr');
    if (errorBox) {
      errorBox.textContent = err.message || 'Sign in failed';
      errorBox.style.display = 'block';
    }
    if (typeof dbToast === 'function') {
      if (err && (err.code === 'ACCOUNT_RESTRICTED' || /restricted/i.test(String(err.message || '')))) {
        dbToast('Your account is restricted. Please contact an administrator.', 'error');
      } else {
        dbToast('Signing you in didn’t work', 'error', err);
      }
    }
  }
}
window.doDevSignIn = doDevSignIn;

async function initDevFloatingWidget() {
  if (document.getElementById('dev-floating-widget')) return;

  var widgetWrap = document.createElement('div');
  widgetWrap.id = 'dev-floating-widget';
  widgetWrap.className = 'dev-floating-container';
  widgetWrap.innerHTML = `
    <!-- Floating Pill Button -->
    <button type="button" id="dev-pill-btn" class="dev-floating-pill" title="Dev Quick Login (Click to open accounts)">
      <span class="dev-dot"></span>
      <re-icon icon="bolt" size="14"></re-icon>
      <span class="dev-pill-label">Dev Accounts</span>
      <span class="dev-pill-badge" id="dev-pill-badge">…</span>
    </button>

    <!-- Floating Popover Card -->
    <div id="dev-popover-card" class="dev-floating-card" style="display:none;" aria-hidden="true">
      <div class="dev-card-header">
        <div class="dev-card-title-wrap">
          <div class="dev-card-title">
            <re-icon icon="bolt" size="16"></re-icon>
            <span>Dev Quick Login</span>
          </div>
          <span class="dev-env-tag">DEV MODE</span>
        </div>
        <button type="button" id="dev-card-close" class="dev-card-close" aria-label="Close Quick Login">
          <re-icon icon="x" size="15"></re-icon>
        </button>
      </div>

      <p class="dev-card-sub">Click any account below to sign in instantly without entering a password.</p>

      <div class="dev-search-wrap">
        <span class="dev-search-icon"><re-icon icon="search" size="14"></re-icon></span>
        <input type="text" id="dev-user-search" class="dev-search-input" placeholder="Search by name, username, role, dept..." autocomplete="off">
        <button type="button" id="dev-search-clear" class="dev-search-clear" style="display:none;"><re-icon icon="x" size="12"></re-icon></button>
      </div>

      <div class="dev-tabs">
        <button type="button" class="dev-tab active" data-tab="all">All (<span id="dev-cnt-all">0</span>)</button>
        <button type="button" class="dev-tab" data-tab="Faculty">Faculty (<span id="dev-cnt-fac">0</span>)</button>
        <button type="button" class="dev-tab" data-tab="Student">Student (<span id="dev-cnt-stu">0</span>)</button>
      </div>

      <div id="dev-users-list" class="dev-users-list">
        ${window.MusterSkeleton ? window.MusterSkeleton.list(4) : '<div class="dev-loading-state"><span class="dev-spinner"></span><span>Loading available accounts…</span></div>'}
      </div>

      <div class="dev-card-footer">
        <span class="dev-footer-hint"><re-icon icon="sparkles" size="13"></re-icon> Tip: Type any username in the form &amp; hit Enter to log in</span>
      </div>
    </div>
  `;

  document.body.appendChild(widgetWrap);

  var pillBtn = document.getElementById('dev-pill-btn');
  var card = document.getElementById('dev-popover-card');
  var closeBtn = document.getElementById('dev-card-close');
  var searchInp = document.getElementById('dev-user-search');
  var clearBtn = document.getElementById('dev-search-clear');
  var tabs = widgetWrap.querySelectorAll('.dev-tab');

  function toggleCard(open) {
    var shouldOpen = typeof open === 'boolean' ? open : (card.style.display === 'none');
    card.style.display = shouldOpen ? 'flex' : 'none';
    card.setAttribute('aria-hidden', shouldOpen ? 'false' : 'true');
    pillBtn.classList.toggle('active', shouldOpen);
    if (shouldOpen) {
      if (searchInp) {
        setTimeout(function() { searchInp.focus(); }, 100);
      }
    }
  }

  pillBtn.addEventListener('click', function(e) {
    e.stopPropagation();
    toggleCard();
  });

  closeBtn.addEventListener('click', function(e) {
    e.stopPropagation();
    toggleCard(false);
  });

  // Close when clicking outside
  document.addEventListener('click', function(e) {
    if (!widgetWrap.contains(e.target) && card.style.display !== 'none') {
      toggleCard(false);
    }
  });

  // ESC key closes
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && card.style.display !== 'none') {
      toggleCard(false);
    }
  });

  // Filter tabs
  tabs.forEach(function(tab) {
    tab.addEventListener('click', function() {
      tabs.forEach(function(t) { t.classList.remove('active'); });
      tab.classList.add('active');
      _devActiveTab = tab.getAttribute('data-tab');
      renderDevUsersList();
    });
  });

  // Search input
  if (searchInp) {
    searchInp.addEventListener('input', function() {
      if (clearBtn) clearBtn.style.display = searchInp.value ? 'inline-flex' : 'none';
      renderDevUsersList();
    });
  }
  if (clearBtn) {
    clearBtn.addEventListener('click', function() {
      searchInp.value = '';
      clearBtn.style.display = 'none';
      searchInp.focus();
      renderDevUsersList();
    });
  }

  fetchDevUsers();
}

async function fetchDevUsers() {
  try {
    var res = await fetch('/api/auth/dev-users');
    var data = await res.json();
    if (data.ok && Array.isArray(data.users)) {
      _devUsersList = data.users;
      updateDevCounts();
      renderDevUsersList();
    } else {
      if (typeof dbToast === 'function') dbToast('Unable to load the test users right now. Check your connection and try again.', 'error');
      showDevUsersError(data.error || 'Failed to load dev users');
    }
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Unable to load the test users right now', 'error', err);
    showDevUsersError('Failed to connect to dev users endpoint');
  }
}

function updateDevCounts() {
  var all = _devUsersList.length;
  var fac = _devUsersList.filter(function(u) { return u.category === 'Faculty'; }).length;
  var stu = _devUsersList.filter(function(u) { return u.category === 'Student'; }).length;

  var pillBadge = document.getElementById('dev-pill-badge');
  if (pillBadge) pillBadge.textContent = all;

  var cntAll = document.getElementById('dev-cnt-all');
  var cntFac = document.getElementById('dev-cnt-fac');
  var cntStu = document.getElementById('dev-cnt-stu');

  if (cntAll) cntAll.textContent = all;
  if (cntFac) cntFac.textContent = fac;
  if (cntStu) cntStu.textContent = stu;
}

function renderDevUsersList() {
  var listEl = document.getElementById('dev-users-list');
  if (!listEl) return;

  var searchInp = document.getElementById('dev-user-search');
  var q = searchInp ? searchInp.value.trim().toLowerCase() : '';

  var filtered = _devUsersList.filter(function(u) {
    if (_devActiveTab !== 'all' && u.category !== _devActiveTab) return false;
    if (q) {
      var matchU = (u.username || '').toLowerCase().includes(q);
      var matchN = (u.name || '').toLowerCase().includes(q);
      var matchB = (u.badge || '').toLowerCase().includes(q);
      var matchD = (u.dept || '').toLowerCase().includes(q);
      var matchR = (u.regNo || '').toLowerCase().includes(q);
      var matchC = (u.class || '').toLowerCase().includes(q);
      var matchBatch = (u.batch || '').toLowerCase().includes(q);
      return matchU || matchN || matchB || matchD || matchR || matchC || matchBatch;
    }
    return true;
  });

  if (!filtered.length) {
    listEl.innerHTML = `
      <div class="dev-empty-state">
        <re-icon icon="users" size="24"></re-icon>
        <p>No matching accounts found${q ? ' for "' + escapeHtml(q) + '"' : ''}</p>
      </div>
    `;
    return;
  }

    // Ensure @admin is always pinned to the top of the filtered view
  filtered.sort(function(a, b) {
    if (a.username === 'admin') return -1;
    if (b.username === 'admin') return 1;
    return 0;
  });

  var html = '';
  filtered.forEach(function(u) {
    var isRootAdmin = (u.username === 'admin' || u.isRootAdmin);
    var initials = (u.name || u.username || 'U')
      .split(' ')
      .map(function(w) { return w[0]; })
      .join('')
      .slice(0, 2)
      .toUpperCase();

    var roleClass = 'dev-role-fac';
    if (isRootAdmin) roleClass = 'dev-role-root-admin';
    else if (u.badge === 'Sudo Admin' || u.badge === 'Root Admin') roleClass = 'dev-role-sudo';
    else if (u.badge === 'Principal') roleClass = 'dev-role-principal';
    else if (u.badge === 'Admin') roleClass = 'dev-role-admin';
    else if (u.badge === 'HOD') roleClass = 'dev-role-hod';
    else if (u.badge === 'TT Coord') roleClass = 'dev-role-tt';
    else if (u.badge === 'Class Rep') roleClass = 'dev-role-rep';
    else if (u.badge === 'Student') roleClass = 'dev-role-stu';

    var subMeta = '';
    if (isRootAdmin) {
      subMeta = u.dept || 'IT Administration';
    } else if (u.category === 'Student') {
      var metaParts = [];
      if (u.class) metaParts.push(u.class);
      else if (u.dept) metaParts.push(u.dept);
      if (u.regNo) metaParts.push(u.regNo);
      subMeta = metaParts.join(' • ');
    } else {
      subMeta = u.dept || '';
    }

    var itemClass = 'dev-user-item' + (isRootAdmin ? ' dev-user-admin' : '');
    var badgeLabel = isRootAdmin ? 'Root Admin' : u.badge;

    html += `
      <div class="${itemClass}" data-username="${escapeHtml(u.username)}" onclick="doDevSignIn('${escapeHtml(u.username)}')">
        <div class="dev-user-avatar ${roleClass}">
          ${isRootAdmin ? '<re-icon icon="shield-check" size="16"></re-icon>' : initials}
        </div>
        <div class="dev-user-info">
          <div class="dev-user-top">
            <span class="dev-user-name">${escapeHtml(u.name || u.username)}</span>
            <span class="dev-badge ${roleClass}">${escapeHtml(badgeLabel)}</span>
          </div>
          <div class="dev-user-bottom">
            <span class="dev-user-handle"${isRootAdmin ? ' style="color:#7e22ce;font-weight:700;"' : ''}>@${escapeHtml(u.username)}</span>
            ${subMeta ? `<span class="dev-user-meta">• ${escapeHtml(subMeta)}</span>` : ''}
          </div>
        </div>
        <div class="dev-user-action">
          <re-icon icon="arrow-right" size="14"></re-icon>
        </div>
      </div>
    `;
  });

  listEl.innerHTML = html;
}

function showDevUsersError(msg) {
  var listEl = document.getElementById('dev-users-list');
  if (listEl) {
    listEl.innerHTML = `
      <div class="dev-empty-state error">
        <p style="color:#dc2626;font-size:12px;">${escapeHtml(msg)}</p>
        <button type="button" class="btn-out" onclick="fetchDevUsers()" style="margin-top:8px;font-size:11px;padding:4px 10px;">Retry</button>
      </div>
    `;
  }
}

// ── Forgot password ──
document.addEventListener('DOMContentLoaded', function () {
  var open = document.getElementById('fp-open');
  var box = document.getElementById('fp-box');
  if (!open || !box || !window.MusterForgotPw) return;
  var ok = document.getElementById('fp-ok');
  var signInParts = ['login-heading', 'login-sub', 'login-form', 'lerr'].map(function (id) { return document.getElementById(id); });

  var returnEls = ['login-heading', 'login-sub', 'lbn', 'fp-open'].map(function (id) { return document.getElementById(id); })
    .concat(Array.prototype.slice.call(document.querySelectorAll('#login-form .lf2')));

  function replaySignInMotion() {
    returnEls.forEach(function (n) {
      if (!n) return;
      n.classList.remove('fp-return');
      void n.offsetWidth;
      n.classList.add('fp-return');
    });
  }

  function toggle(showForgot) {
    signInParts.forEach(function (n) { if (n && n.id !== 'lerr') n.hidden = showForgot; });
    signInParts[3].style.display = 'none';
    box.hidden = !showForgot;
    if (!showForgot) {
      box.textContent = '';
      replaySignInMotion();
    }
  }

  // Match Sign-In button pointer-tracking glow on Forgot Password submit buttons
  box.addEventListener('pointermove', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('.fp-main') : null;
    if (!btn) return;
    var r = btn.getBoundingClientRect();
    var k = r.width ? btn.offsetWidth / r.width : 1;
    btn.style.setProperty('--mx', ((e.clientX - r.left) * k) + 'px');
    btn.style.setProperty('--my', ((e.clientY - r.top) * k) + 'px');
  });

  open.addEventListener('click', function () {
    ok.hidden = true;
    toggle(true);
    window.MusterForgotPw.mount(box, {
      username: document.getElementById('lu').value.trim(),
      onCancel: function () { toggle(false); },
      onDone: function (message, username) {
        toggle(false);
        ok.textContent = message;
        ok.hidden = false;
        document.getElementById('lu').value = username;
        document.getElementById('lp').value = '';
        document.getElementById('lp').focus();
      }
    });
  });
});
