/**
 * public/js/core/guard.js
 * Electronic Attendance Management System (EAMS) - Page Guard & Continuous Checks
 * Invariants & Lifecycle:
 *  Token Check: If unauthenticated, redirect to index.html with sanitized next relative path.
 *  Access Gate: Fetch GET /api/auth/access before rendering page or trusting client storage.
 *  Page Authorization: If page not granted, flash toast and redirect to access.landing.
 *  Tab Guard: Remove unauthorized tabs from DOM; deep links fallback to first allowed tab.
 *  Action Guard: Hide elements carrying data-requires="<action>"; expose Guard.can(action).
 *  Continuous Check: Staff session ping every 60s, on visibility change, and on window focus.
 *  Students excluded from ping per D6.
 */

(function (window, document) {
  'use strict';

  // Small "Development mode" label when running in development on a non-localhost host
  if (typeof document !== 'undefined' && typeof window !== 'undefined' && typeof document.addEventListener === 'function') {
    var _showDevBadgeIfRemote = function () {
      try {
        var meta = document.querySelector('meta[name="muster-env"]');
        var isDevMeta = meta && String(meta.getAttribute('content') || '').toLowerCase() === 'development';
        var host = String((window.location && window.location.hostname) || '').toLowerCase();
        var isLocal = !host || host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
        if (!isDevMeta || isLocal || document.getElementById('muster-dev-mode-pill')) return;
        var pill = document.createElement('div');
        pill.id = 'muster-dev-mode-pill';
        pill.textContent = 'Development mode';
        pill.setAttribute('aria-label', 'This site is running in development mode');
        pill.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:2147483000;background:#78350f;color:#fef3c7;border:1px solid #d97706;border-radius:999px;padding:3px 10px;font:700 11px/1.3 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.18);opacity:.92;';
        if (document.body) document.body.appendChild(pill);
      } catch (_) {}
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _showDevBadgeIfRemote);
    else _showDevBadgeIfRemote();
  }
  // BUG-035: Never show cached authenticated portal data after logout via browser Back/Forward cache
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pageshow', function (evt) {
      if (!evt || !evt.persisted) return;
      var p = String((window.location && window.location.pathname) || '').toLowerCase();
      var isPublic = p === '/' || p === '/index.html' || p === '/signin' || p === '/login' || p === '/board.html' || p === '/maintenance' || p === '/maintenance.html';
      if (isPublic) return;
      var tok = '';
      try { tok = sessionStorage.getItem('eams_token') || ''; } catch (_) {}
      if (!tok) {
        window.location.replace('/index.html');
      }
    });
  }

  if (!window.todayIST) {
    window.todayIST = function(d) {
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
    };
  }

  var PAGE_ALIASES = {};

  var PORTAL_SETTING_BY_PAGE = {
    student: 'pageStudents',
    students: 'pageStudents',
    teacher: 'pageTeachers',
    teachers: 'pageTeachers',
    controller: 'pageController',
    hod: 'pageController',
    rooms: 'pageRooms',
    manage: 'pageManage',
    bulk: 'pageBulk',
    timetable: 'pageTimeTable',
    tt: 'pageTimeTable',
    selector: 'pageSelector',
    home: 'pageSelector',
    hostel: 'pageHostel',
    trust: 'pageTrust',
    export: 'pageExport',
    control: 'pageControl',
    logs: 'pageLogs'
  };

  var SUBADMIN_MODULE_SETTING_MAP = {
    controlPage: 'pageControl',
    timetablePage: 'pageTimeTable',
    managePage: 'pageManage',
    bulkPage: 'pageBulk'
  };

  function isSettingStateHidden(pagesMap, settingKey) {
    if (!pagesMap || !settingKey) return false;
    var val = pagesMap[settingKey];
    return val === false || String(val || '').toLowerCase() === 'hidden';
  }

  function extractSettingKeyFromUrl(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return null;
    var trimmed = urlStr.trim();
    var m = trimmed.match(/^(?:https?:\/\/[^\/]+)?\/?(selector|home|student|teacher|controller|hod|rooms|manage|bulk|timetable|hostel|export|control|logs)(?:\.html)?(?:[\/?#]|$)/i);
    if (!m) return null;
    return PORTAL_SETTING_BY_PAGE[m[1].toLowerCase()] || null;
  }

  function extractSettingKeyFromOnclick(onclickStr) {
    if (!onclickStr || typeof onclickStr !== 'string') return null;
    if (/\bnav\(\s*['"]trust['"]\s*\)/.test(onclickStr)) return 'pageTrust';
    var urlMatch = onclickStr.match(/(?:window\.)?location(?:\.href)?\s*=\s*['"]([^'"]+)['"]/) ||
                   onclickStr.match(/window\.open\(\s*['"]([^'"]+)['"]/);
    return urlMatch ? extractSettingKeyFromUrl(urlMatch[1]) : null;
  }

  function setGuardElementHidden(el, hidden) {
    if (!el) return;
    if (hidden) {
      el.setAttribute('data-guard-hidden', '1');
      el.hidden = true;
      el.style.setProperty('display', 'none', 'important');
    } else if (el.hasAttribute('data-guard-hidden')) {
      el.removeAttribute('data-guard-hidden');
      el.hidden = false;
      el.style.removeProperty('display');
    }
  }

  var ALLOWED_PAGES_LIST = [
    'admin',
    'manage',
    'control',
    'bulk',
    'export',
    'logs',
    'rooms',
    'settings',
    'timetable',
    'teacher',
    'controller',
    'selector',
    'student',
    'attendance'
  ];

  function getCurrentPageKey() {
    // URL plan: /admin/department/q7m4x2k is the 'admin' page, /hod/attendance is 'controller' (route.shared.js)
    var raw = window.MusterRoute
      ? window.MusterRoute.pageKeyOf(window.location.pathname)
      : (window.location.pathname.split('/').pop().replace(/\.html$/, '').toLowerCase() || 'index');
    return PAGE_ALIASES[raw] || raw;
  }

  function sanitizeNextPath(url) {
    if (!url || typeof url !== 'string') return null;
    var trimmed = url.trim();
    // New-form address (/hod/attendance/daily): rebuilt from its parts, so it can only be a same-site portal path
    if (trimmed.charAt(0) === '/' && window.MusterRoute) return window.MusterRoute.safeReturn(trimmed);
    if (/^(?:[a-z]+:|\/\/|\\)/i.test(trimmed)) return null;
    if (/^(?:javascript|data|vbscript):/i.test(trimmed)) return null;

    var match = trimmed.match(/^([a-zA-Z0-9_\-]+)(?:\.html)?(?:\?.*)?$/);
    if (!match) return null;
    var baseName = match[1].toLowerCase();
    if (ALLOWED_PAGES_LIST.includes(baseName)) {
      return trimmed.endsWith('.html') || trimmed.includes('.html?') ? trimmed : (match[1] + '.html' + (trimmed.includes('?') ? trimmed.slice(trimmed.indexOf('?')) : ''));
    }
    return null;
  }

  function isForcedPasswordChangeEnabled(data) {
    var pub = window._pubSettings || window._publicSettings || {};
    if (pub.security && pub.security.forcePasswordChange === false) return false;
    if (data && data.security && data.security.forcePasswordChange === false) return false;
    return true;
  }

  function redirectToPasswordChange(data) {
    if (!isForcedPasswordChangeEnabled(data)) {
      try { sessionStorage.removeItem('eams_mustChangePw'); } catch (_) {}
      return false;
    }
    if (window.__musterPwChangeRedirecting) return true;
    window.__musterPwChangeRedirecting = true;

    var activeToken = '';
    try { activeToken = sessionStorage.getItem('eams_token') || ''; } catch (_) {}

    try {
      if (data && data.pwChangeToken) {
        sessionStorage.setItem('eams_pw_change_token', data.pwChangeToken);
      }
      if (data && data.user) {
        sessionStorage.setItem('eams_pw_change_user', JSON.stringify(data.user));
      }
      sessionStorage.removeItem('eams_token');
      sessionStorage.removeItem('eams_user');
      sessionStorage.removeItem('eams_access');
      sessionStorage.removeItem('eams_mustChangePw');
    } catch (_) {}

    if (activeToken) {
      try {
        fetch('/api/auth/logout', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + activeToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ method: 'auto' }),
          keepalive: true
        }).catch(function () {});
      } catch (_) {}
    }

    window.location.replace('/index.html?action=change-password');
    return true;
  }

  function triggerForcePwModal(data) {
    if (typeof window.showForcePwModal === 'function') {
      window.showForcePwModal(data);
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
        window.showForcePwModal(data);
      }
    });
  }

  function showNotificationToast(msg, type) {
    if (typeof window.dbToast === 'function') {
      window.dbToast(msg, type || 'info');
    }
  }

  function resolve401Reason(data) {
    if (typeof window !== 'undefined' && typeof window.resolveAuthLogoutReason === 'function') {
      return window.resolveAuthLogoutReason(data);
    }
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

  function handleAuthFailure(reason) {
    if (typeof window !== 'undefined' && window.__musterPwChangeRedirecting) {
      return;
    }
    if (typeof window.doLogout === 'function') {
      window.doLogout(reason || 'timeout');
      return;
    }
    try { sessionStorage.clear(); } catch (e) {}
    window.location.replace('/index.html?logout=' + encodeURIComponent(reason || 'timeout'));
  }

  // These pages load their own data in steps, so they close their loader and show themselves when that is in.
  // Every other page is opened by revealPage() as soon as access is confirmed.
  var CUSTOM_LOADER_PAGES = ['selector', 'admin', 'manage', 'timetable', 'timetable-share', 'controller', 'control', 'rooms', 'hostel'];

  var Guard = {
    access: null,
    currentAccessVersion: null,
    currentSettingsVersion: null,
    isReady: false,
    _readyCallbacks: [],
    _lastPingAt: 0,
    _lastVersionCheckAt: 0,
    _pingTimer: null,
    _settingsPollTimer: null,
    _settingsChannel: null,
    _settingsSocket: null,
    _refreshingSettings: false,
    publicSettings: null,
    liveBroadcasts: null,
    _lastEmergencyAck: null,
    redirectToPasswordChange: redirectToPasswordChange,

    isPageHidden: function (settingKey, pubOverride) {
      var pub = pubOverride || this.publicSettings || window._pubSettings;
      if (!pub || !pub.pages || !settingKey) return false;
      return isSettingStateHidden(pub.pages, settingKey);
    },

    fetchPublicSettings: function () {
      var self = this;
      return fetch('/api/settings/public?_t=' + Date.now(), { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (pub) {
          if (pub) {
            self.publicSettings = pub;
            window._pubSettings = pub;
            if (pub.settingsVersion !== undefined) {
              self.currentSettingsVersion = pub.settingsVersion;
            }
          }
          return pub || null;
        })
        .catch(function () {
          return self.publicSettings || window._pubSettings || null;
        });
    },

    fetchLiveBroadcasts: function () {
      var self = this;
      var token = sessionStorage.getItem('eams_token');
      if (!token) return Promise.resolve(null);
      return fetch('/api/settings/live-broadcasts?_t=' + Date.now(), {
        method: 'GET',
        headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' },
        cache: 'no-store'
      })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (res) {
          if (res && res.ok) {
            self.liveBroadcasts = res;
            self.renderSystemBroadcastBanner(self.publicSettings, res);
          }
          return res || null;
        })
        .catch(function () {
          return self.liveBroadcasts || null;
        });
    },

    _resolveBroadcastVisual: function (category, level, emergency) {
      var lvl = String(level || 'info').toLowerCase();
      var isEmg = Boolean(emergency);
      if (typeof window.MusterBroadcast !== 'undefined') {
        var meta = window.MusterBroadcast.getMeta(category, lvl, isEmg);
        var tier = typeof window.MusterBroadcast.resolveStatusTier === 'function'
          ? window.MusterBroadcast.resolveStatusTier('', meta.key, meta.emergency)
          : (meta.defaultStatus || 'normal');
        return {
          meta: meta,
          theme: window.MusterBroadcast.getBannerTheme(lvl, meta.key, meta.emergency),
          statusTier: tier,
          lvl: lvl
        };
      }
      var fallbackMetaMap = {
        alert: { key: 'alert', badge: isEmg ? 'EMERGENCY' : 'ALERT', icon: isEmg ? 'siren' : 'alert-triangle', defaultStatus: 'imp' },
        circular: { key: 'circular', badge: 'CIRCULAR', icon: 'bookmark', defaultStatus: 'normal' },
        announcement: { key: 'announcement', badge: 'ANNOUNCEMENT', icon: 'bullhorn', defaultStatus: 'normal' },
        reminder: { key: 'reminder', badge: 'REMINDER', icon: 'clock', defaultStatus: 'imp' },
        update: { key: 'update', badge: 'UPDATE', icon: 'sparkles', defaultStatus: 'new' }
      };
      var aliases = { news: 'update', notice: 'circular', emergency: 'alert' };
      var lvlFallbackCat = { urgent: 'alert', warning: 'reminder', success: 'update', message: 'announcement', info: 'announcement' };
      var normCat = typeof category === 'string' ? category.trim().toLowerCase() : '';
      var effCat = fallbackMetaMap[normCat] ? normCat : (aliases[normCat] || lvlFallbackCat[lvl] || 'announcement');
      var metaFb = Object.assign({}, fallbackMetaMap[effCat] || fallbackMetaMap.announcement);
      if (effCat === 'alert' && isEmg) {
        metaFb.badge = 'EMERGENCY';
        metaFb.icon = 'siren';
        metaFb.emergency = true;
      }
      return { meta: metaFb, theme: {}, statusTier: metaFb.defaultStatus || 'normal', lvl: lvl };
    },

    _triggerEmergencyModal: function (item, stamp) {
      var path = String((window.location && window.location.pathname) || '').toLowerCase();
      // Skip strict-CSP QR /attendance portal per specification
      if (path === '/attendance' || path.indexOf('/attendance') === 0) return;
      if (!item || !item.emergency || !item.message) return;
      var ackKey = 'eams_ack_emergency_' + stamp;
      try {
        if (sessionStorage.getItem(ackKey) === '1') return;
      } catch (_) {}
      if (this._lastEmergencyAck === stamp) return;
      if (typeof window.showPopup !== 'function') return;
      var self = this;
      this._lastEmergencyAck = stamp;
      window.showPopup({
        title: 'Emergency Campus Alert',
        subtitle: 'MANDATORY NOTICE · PLEASE ACKNOWLEDGE',
        message: item.message,
        type: 'danger',
        icon: 'siren',
        backdropClose: false,
        escapeClose: false,
        hideClose: true,
        showCancel: false,
        confirmText: 'Acknowledge Emergency'
      }).then(function () {
        try {
          sessionStorage.setItem(ackKey, '1');
          sessionStorage.setItem('eams_ack_broadcast_popup', stamp);
        } catch (_) {}
        self._lastEmergencyAck = stamp;
      });
    },

    _renderBroadcastPopup: function (item, visual, stamp) {
      var popupId = 'muster-broadcast-popup';
      var oldPopup = document.getElementById(popupId);
      if (!item || !item.message || item.emergency) {
        if (oldPopup && oldPopup.parentNode) oldPopup.parentNode.removeChild(oldPopup);
        return;
      }
      var durSec = Math.min(120, Math.max(3, parseInt(item.popupDurationSec, 10) || 10));
      var isUrgent = Boolean(item.category === 'alert' || visual.lvl === 'urgent');
      try {
        if (!isUrgent && sessionStorage.getItem('eams_seen_broadcast_popup') === stamp) return;
        if (isUrgent && sessionStorage.getItem('eams_ack_broadcast_popup') === stamp) return;
        sessionStorage.setItem('eams_seen_broadcast_popup', stamp);
      } catch (_) {}

      if (oldPopup && oldPopup.parentNode) oldPopup.parentNode.removeChild(oldPopup);
      var pop = document.createElement('div');
      pop.id = popupId;
      pop.dataset.bcType = visual.meta.key || 'announcement';
      pop.dataset.bcEmergency = 'false';
      pop.dataset.bcStatus = item.statusTier || visual.statusTier || 'normal';
      pop.setAttribute('role', isUrgent ? 'alertdialog' : 'status');

      var head = document.createElement('div');
      head.className = 'mbp-head';
      var titleWrap = document.createElement('div');
      titleWrap.className = 'mbp-title-wrap';
      var ico = document.createElement('re-icon');
      ico.setAttribute('icon', visual.meta.icon || 'bullhorn');
      ico.setAttribute('size', '15');
      var pill = document.createElement('span');
      pill.className = 'mbp-pill';
      pill.textContent = visual.meta.badge || 'ANNOUNCEMENT';
      var stPill = document.createElement('span');
      stPill.className = 'muster-bc-status';
      var effTier = item.statusTier || visual.statusTier || 'normal';
      stPill.dataset.bcStatus = effTier;
      stPill.textContent = effTier.toUpperCase();
      titleWrap.appendChild(ico);
      titleWrap.appendChild(pill);
      titleWrap.appendChild(stPill);
      head.appendChild(titleWrap);

      var msg = document.createElement('div');
      msg.className = 'mbp-msg';
      msg.textContent = item.message;

      var foot = document.createElement('div');
      foot.className = 'mbp-foot';
      var barWrap = document.createElement('div');
      barWrap.className = 'mbp-bar-wrap';
      var bar = document.createElement('div');
      bar.className = 'mbp-bar';
      barWrap.appendChild(bar);

      var closeTimer = null;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mbp-btn';
      btn.textContent = isUrgent ? 'Acknowledge' : 'Dismiss';
      btn.addEventListener('click', function () {
        if (closeTimer) clearTimeout(closeTimer);
        if (isUrgent) {
          try { sessionStorage.setItem('eams_ack_broadcast_popup', stamp); } catch (_) {}
        }
        if (pop.parentNode) pop.parentNode.removeChild(pop);
      });

      if (isUrgent) {
        barWrap.style.display = 'none';
      } else {
        bar.style.transition = 'transform ' + durSec + 's linear';
        setTimeout(function () { bar.style.transform = 'scaleX(0)'; }, 40);
        closeTimer = setTimeout(function () {
          if (pop.parentNode) pop.parentNode.removeChild(pop);
        }, durSec * 1000);
      }

      foot.appendChild(barWrap);
      foot.appendChild(btn);
      pop.appendChild(head);
      pop.appendChild(msg);
      pop.appendChild(foot);
      if (document.body) document.body.appendChild(pop);
    },

    _fmtMaintClock: function (iso) {
      if (!iso) return '—';
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '—';
      try {
        return d.toLocaleTimeString('en-US', {
          timeZone: 'Asia/Kolkata',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true
        });
      } catch (_) {
        return d.toTimeString().slice(0, 5);
      }
    },

    _closeMaintModal: function () {
      var ov = document.getElementById('muster-maint-modal-overlay');
      if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
    },

    _openMaintModalShell: function (innerHtml) {
      this._closeMaintModal();
      var ov = document.createElement('div');
      ov.id = 'muster-maint-modal-overlay';
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'true');
      ov.innerHTML = '<div class="muster-maint-dialog">' + innerHtml + '</div>';
      document.body.appendChild(ov);
      return ov;
    },

    showMaintenanceDetailsModal: function (mp, seenKey) {
      var self = this;
      var startClock = self._fmtMaintClock(mp && mp.startsAt);
      var freezeClock = self._fmtMaintClock((mp && mp.freezeAt) || (mp && mp.startsAt));
      var signOutClock = self._fmtMaintClock((mp && mp.signOutAt) || (mp && mp.startsAt));
      var endClock = mp && mp.endsAt ? self._fmtMaintClock(mp.endsAt) : 'soon';
      var minsLeft = mp && mp.startsAt ? Math.max(1, Math.ceil((new Date(mp.startsAt).getTime() - Date.now()) / 60000)) : 30;
      var bellSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>';

      var html = ''
        + '<div class="mmd-icon-tile">' + bellSvg + '</div>'
        + '<h2 class="mmd-title">Maintenance starts at ' + escapeHtml(startClock) + '</h2>'
        + '<p class="mmd-sub">In ' + escapeHtml(String(minsLeft)) + ' minute' + (minsLeft === 1 ? '' : 's') + ' Muster will be unavailable until about ' + escapeHtml(endClock) + '.</p>'
        + '<div class="mmd-divider"></div>'
        + '<div class="mmd-timeline">'
        +   '<div class="mmd-tl-row"><span class="mmd-tl-time">' + escapeHtml(freezeClock) + '</span><span class="mmd-tl-desc">Attendance and long actions pause. Pages become read-only.</span></div>'
        +   '<div class="mmd-tl-row"><span class="mmd-tl-time">' + escapeHtml(signOutClock) + '</span><span class="mmd-tl-desc">Open work is saved automatically and you are signed out. No sign-in until it is over.</span></div>'
        +   '<div class="mmd-tl-row"><span class="mmd-tl-time">' + escapeHtml(startClock) + '</span><span class="mmd-tl-desc">Maintenance starts.</span></div>'
        +   '<div class="mmd-tl-row"><span class="mmd-tl-time">~' + escapeHtml(endClock) + '</span><span class="mmd-tl-desc">Back online. Sign in again.</span></div>'
        + '</div>'
        + '<div class="mmd-divider"></div>'
        + '<p class="mmd-tip">Tip: mark attendance for your classes before ' + escapeHtml(freezeClock) + '.</p>'
        + '<button type="button" class="mmd-btn-pri" id="mmd-got-it-btn">Got it</button>';

      self._openMaintModalShell(html);
      var btn = document.getElementById('mmd-got-it-btn');
      if (btn) {
        btn.addEventListener('click', function () {
          if (seenKey) {
            try { sessionStorage.setItem(seenKey, '1'); } catch (_) {}
          }
          self._closeMaintModal();
        });
        btn.focus();
      }
    },

    showMaintenancePausedModal: function (info) {
      var self = this;
      var mp = (this.publicSettings && this.publicSettings.maintenancePhase) || this._lastMaintPhase || info || {};
      var signOutClock = self._fmtMaintClock(mp.signOutAt || mp.startsAt);
      var lockSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';

      var html = ''
        + '<div class="mmd-icon-tile">' + lockSvg + '</div>'
        + '<h2 class="mmd-title">Taking attendance is paused</h2>'
        + '<p class="mmd-sub">New attendance sessions can\'t start now. Sessions already open can finish until ' + escapeHtml(signOutClock) + ', then they are saved automatically and you are signed out.</p>'
        + '<div class="mmd-callout">'
        +   '<div class="mmd-callout-hd">Paused until maintenance ends</div>'
        +   '<div class="mmd-callout-body">Taking attendance · Imports and exports · Reports and backups · Approvals and pushes</div>'
        +   '<div class="mmd-callout-body" style="color:#55705a;margin-top:4px;">Everything else is read-only until ' + escapeHtml(signOutClock) + '.</div>'
        + '</div>'
        + '<button type="button" class="mmd-btn-pri" id="mmd-ok-btn">OK</button>';

      self._openMaintModalShell(html);
      var btn = document.getElementById('mmd-ok-btn');
      if (btn) {
        btn.addEventListener('click', function () { self._closeMaintModal(); });
        btn.focus();
      }
    },

    showSpecialAccessWhoElseModal: function () {
      var self = this;
      var token = sessionStorage.getItem('eams_token');
      var shieldSvg = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg>';

      self._openMaintModalShell(
        '<div class="mmd-icon-tile" style="background:#e8f5ec;color:#166534;">' + shieldSvg + '</div>'
        + '<h2 class="mmd-title">Special access during maintenance</h2>'
        + '<p class="mmd-sub">These people stay signed in with full portal access.</p>'
        + '<div class="mmd-spec-list" id="mmd-spec-who-list">'
        + (typeof window.MusterSkeleton === 'object' ? window.MusterSkeleton.modal(3) : '<div class="ui-skeleton-list" aria-busy="true" aria-label="Loading"><div class="ui-skeleton-row"><div class="ui-skeleton ui-skeleton-avatar" style="width:32px;height:32px;border-radius:50%;"></div><div style="flex:1;"><div class="ui-skeleton ui-skeleton-title" style="width:55%;height:12px;"></div><div class="ui-skeleton ui-skeleton-line" style="width:35%;height:10px;"></div></div></div></div>')
        + '</div>'
        + '<button type="button" class="mmd-btn-pri" id="mmd-close-who-btn">Close</button>'
      );
      var cBtn = document.getElementById('mmd-close-who-btn');
      if (cBtn) cBtn.addEventListener('click', function () { self._closeMaintModal(); });

      fetch('/api/system/maintenance/special-users?_t=' + Date.now(), {
        headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' },
        cache: 'no-store'
      }).then(function (r) { return r.json(); }).then(function (resp) {
        var box = document.getElementById('mmd-spec-who-list');
        if (!box) return;
        var users = (resp && (resp.users || (resp.data && resp.data.users))) || [];
        var rowsHtml = users.map(function (u) {
          var init = String(u.name || u.trackId || '?').trim().split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase();
          var meta = [u.designation || 'Faculty', u.deptCode || ''].filter(Boolean).join(' · ');
          return '<div class="mmd-spec-row">'
            + '<span class="mmd-spec-av">' + escapeHtml(init || 'U') + '</span>'
            + '<div style="flex:1;min-width:0;">'
            + '<div style="font-size:13.5px;font-weight:600;color:#14241a;">' + escapeHtml(u.name || u.trackId) + '</div>'
            + '<div style="font-size:12px;color:#55705a;">' + escapeHtml(meta) + '</div>'
            + '</div></div>';
        }).join('');
        rowsHtml += '<div class="mmd-spec-row">'
          + '<span class="mmd-spec-av" style="background:#ede9fe;color:#5b21b6;">S</span>'
          + '<div style="flex:1;min-width:0;">'
          + '<div style="font-size:13.5px;font-weight:600;color:#14241a;">Sudo Admin</div>'
          + '<div style="font-size:12px;color:#55705a;">Always allowed, not counted</div>'
          + '</div></div>';
        box.innerHTML = rowsHtml;
      }).catch(function () {});
    },

    _freezeClickHandler: null,

    applyMaintenanceFreezeUI: function (mp) {
      var self = this;
      self._lastMaintPhase = mp;
      if (!self._freezeClickHandler) {
        self._freezeClickHandler = function (ev) {
          if (!self._freezeActive) return;
          var btn = ev.target && ev.target.closest ? ev.target.closest('.muster-maint-paused-btn') : null;
          if (btn) {
            ev.preventDefault();
            ev.stopPropagation();
            self.showMaintenancePausedModal(self._lastMaintPhase);
          }
        };
        document.addEventListener('click', self._freezeClickHandler, true);
      }
      self._freezeActive = true;

      var scanControls = function () {
        if (!self._freezeActive) return;
        var candidates = document.querySelectorAll(
          '[data-feature="exportSheet"], [onclick*="export"], [onclick*="nav(\'att\')"], [onclick*="takeAttendance"], [onclick*="QuickPass"], [onclick*="startScan"], [onclick*="Approve"], [data-action*="bulk"], [data-action*="submit"]'
        );
        for (var i = 0; i < candidates.length; i++) {
          var el = candidates[i];
          if (el.closest('#pg-maintenance, #muster-maint-portal-banner, #muster-maint-modal-overlay, .msb, nav, aside')) continue;
          if (!el.classList.contains('muster-maint-paused-btn')) {
            el.classList.add('muster-maint-paused-btn');
            if (!el.querySelector('.muster-paused-pill')) {
              var pill = document.createElement('span');
              pill.className = 'muster-paused-pill';
              pill.textContent = 'Paused';
              el.appendChild(pill);
            }
          }
        }
      };
      scanControls();
      if (!self._freezeObserver && typeof MutationObserver === 'function' && document.body) {
        self._freezeObserver = new MutationObserver(function () {
          if (self._freezeActive) scanControls();
        });
        self._freezeObserver.observe(document.body, { childList: true, subtree: true });
      }
    },

    clearMaintenanceFreezeUI: function () {
      this._freezeActive = false;
      if (this._freezeObserver) {
        try { this._freezeObserver.disconnect(); } catch (_) {}
        this._freezeObserver = null;
      }
      var els = document.querySelectorAll('.muster-maint-paused-btn');
      for (var i = 0; i < els.length; i++) {
        els[i].classList.remove('muster-maint-paused-btn');
        var p = els[i].querySelector('.muster-paused-pill');
        if (p && p.parentNode) p.parentNode.removeChild(p);
      }
    },

    isMaintenanceOn: function (pubOverride) {
      var pub = pubOverride || this.publicSettings || window._pubSettings || {};
      var acc = this.access || {};
      var m = pub.maintenance || null;
      var mp = pub.maintenancePhase || acc.maintenancePhase || this._lastMaintPhase || null;
      if (m && m.active) return true;
      return Boolean(mp && (mp.phase === 'closing' || mp.phase === 'active' || mp.phase === 'running-late'));
    },

    syncBrandMaintenanceLogo: function (isOn) {
      var on = Boolean(isOn);
      var maintLogo = '/assets/MusterMaintenance.png';
      try {
        if (document.documentElement) document.documentElement.classList.toggle('muster-maint-on', on);
      } catch (_) {}

      var icons = document.querySelectorAll('link[rel~="icon"]');
      for (var i = 0; i < icons.length; i++) {
        var ln = icons[i];
        if (!ln.getAttribute('data-default-href')) {
          ln.setAttribute('data-default-href', ln.getAttribute('href') || '/img/brand/muster-mark.svg');
          ln.setAttribute('data-default-type', ln.getAttribute('type') || 'image/svg+xml');
        }
        var nextHref = on ? maintLogo : ln.getAttribute('data-default-href');
        var nextType = on ? 'image/png' : ln.getAttribute('data-default-type');
        if (ln.getAttribute('href') !== nextHref) {
          ln.setAttribute('type', nextType);
          ln.setAttribute('href', nextHref);
        }
      }

      var rows = document.querySelectorAll('.msb .msb-brand-row');
      for (var j = 0; j < rows.length; j++) {
        var row = rows[j];
        if (on && !row.querySelector('.msb-logo--maint')) { // a 70 KB picture: only fetched when it is shown
          var img = document.createElement('img');
          img.className = 'msb-logo msb-logo--maint';
          img.src = maintLogo;
          img.alt = '';
          img.setAttribute('aria-hidden', 'true');
          var svgLogo = row.querySelector('svg.msb-logo');
          if (svgLogo && svgLogo.nextSibling) row.insertBefore(img, svgLogo.nextSibling);
          else row.insertBefore(img, row.firstChild);
        }
      }

      var loginLogos = document.querySelectorAll('.ll img.lg');
      for (var k = 0; k < loginLogos.length; k++) {
        var lg = loginLogos[k];
        if (!lg.getAttribute('data-default-src')) {
          lg.setAttribute('data-default-src', lg.getAttribute('src') || '/assets/logo.png');
        }
        var nextSrc = on ? maintLogo : lg.getAttribute('data-default-src');
        if (lg.getAttribute('src') !== nextSrc) lg.setAttribute('src', nextSrc);
      }
    },

    renderSystemMaintenancePhase: function (pubOverride) {
      var pub = pubOverride || this.publicSettings || window._pubSettings || {};
      var acc = this.access || {};
      var flags = acc.flags || {};
      var mp = pub.maintenancePhase || acc.maintenancePhase || null;
      this.syncBrandMaintenanceLogo(this.isMaintenanceOn(pub));
      var path = String((window.location && window.location.pathname) || '').toLowerCase();
      if (path === '/' || path === '/index.html' || path.indexOf('/maintenance') !== -1) return;

      var isSpecial = Boolean(
        (acc.exempt && acc.exempt.maintenance) ||
        flags.isSudo ||
        flags.isSpecialMaintenance
      );
      var bannerId = 'muster-maint-portal-banner';
      var existing = document.getElementById(bannerId);

      if (!mp || mp.phase === 'normal' || mp.phase === 'back-online') {
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        this.clearMaintenanceFreezeUI();
        return;
      }

      if (!isSpecial) {
        var isMaintBlocked = false;
        if (mp.phase === 'closing') {
          isMaintBlocked = true;
        } else if (mp.phase === 'freeze' && (flags.isSub || flags.isSuper)) {
          isMaintBlocked = true;
        } else if ((mp.phase === 'active' || mp.phase === 'running-late') && !mp.timetableActive) {
          var maintCfg = pub.maintenance;
          if (maintCfg && maintCfg.active) {
            var userObj = {};
            try { userObj = JSON.parse(sessionStorage.getItem('eams_user') || '{}'); } catch (_) {}
            var uRole = userObj.role || acc.accessRole || acc.role || '';
            var affRoles = Array.isArray(maintCfg.affectedRoles) && maintCfg.affectedRoles.length ? maintCfg.affectedRoles : ['teacher', 'student'];
            if (flags.isSuper) {
              isMaintBlocked = affRoles.includes('superadmin') || affRoles.includes('admin');
            } else if (flags.isSub) {
              isMaintBlocked = affRoles.includes('subadmin') || affRoles.includes('admin');
            } else {
              isMaintBlocked = affRoles.includes(uRole)
                || (uRole === 'hostel_warden' && affRoles.includes('warden'))
                || (((flags.isAdmin || uRole === 'admin') && affRoles.includes('admin')));
            }
          } else {
            isMaintBlocked = true;
          }
        }
        if (isMaintBlocked) {
          window.location.replace('/maintenance');
          return;
        }
      }

      this._lastMaintPhase = mp;
      if (!existing) {
        existing = document.createElement('div');
        existing.id = bannerId;
      }

      var mountHost = document.querySelector('.mc, #bulk-main, body > .main, .sel-shell, .hostel-container, .att-container');
      if (mountHost) {
        existing.classList.remove('mmpb-fixed');
        if (existing.parentNode !== mountHost || mountHost.firstChild !== existing) {
          mountHost.insertBefore(existing, mountHost.firstChild);
        }
      } else if (document.body) {
        existing.classList.add('mmpb-fixed');
        if (existing.parentNode !== document.body) document.body.insertBefore(existing, document.body.firstChild);
      }

      var self = this;
      if (isSpecial) {
        this.clearMaintenanceFreezeUI();
        if (mp.phase === 'active' || mp.phase === 'running-late' || mp.phase === 'closing') {
          existing.dataset.phase = 'special';
          var endStr = mp.endsAt ? self._fmtMaintClock(mp.endsAt) : 'further notice';
          var roleNote = flags.isSudo && !flags.isSpecialMaintenance
            ? 'You have Sudo Admin access. Everyone else sees the maintenance page.'
            : 'You have special access. Everyone else sees the maintenance page.';
          existing.innerHTML = ''
            + '<div class="mmpb-left">'
            +   '<span class="mmpb-ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg></span>'
            +   '<div class="mmpb-txt"><b>Maintenance is on until ' + escapeHtml(endStr) + '.</b> ' + escapeHtml(roleNote) + '</div>'
            + '</div>'
            + '<button type="button" class="mmpb-btn" id="mmpb-who-btn">Who else?</button>';
          var whoBtn = document.getElementById('mmpb-who-btn');
          if (whoBtn) whoBtn.addEventListener('click', function () { self.showSpecialAccessWhoElseModal(); });
        } else if (existing.parentNode) {
          existing.parentNode.removeChild(existing);
        }
        return;
      }

      if (mp.phase === 'heads-up') {
        this.clearMaintenanceFreezeUI();
        existing.dataset.phase = 'heads-up';
        var startStr = self._fmtMaintClock(mp.startsAt);
        var signOutStr = self._fmtMaintClock(mp.signOutAt || mp.startsAt);
        var minsLeft = mp.startsAt ? Math.max(1, Math.ceil((new Date(mp.startsAt).getTime() - Date.now()) / 60000)) : 30;
        var seenKey = 'muster_maint_notice_seen_' + String(mp.startsAt || 'now');

        existing.innerHTML = ''
          + '<div class="mmpb-left">'
          +   '<span class="mmpb-ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg></span>'
          +   '<div class="mmpb-txt"><b>Maintenance starts at ' + escapeHtml(startStr) + ',</b> in ' + escapeHtml(String(minsLeft)) + ' minute' + (minsLeft === 1 ? '' : 's') + '. You\'ll be signed out at ' + escapeHtml(signOutStr) + ', so finish and save your work.</div>'
          + '</div>'
          + '<button type="button" class="mmpb-btn" id="mmpb-details-btn">Details</button>';
        var dBtn = document.getElementById('mmpb-details-btn');
        if (dBtn) dBtn.addEventListener('click', function () { self.showMaintenanceDetailsModal(mp, seenKey); });

        var alreadySeen = false;
        try { alreadySeen = sessionStorage.getItem(seenKey) === '1'; } catch (_) {}
        if (!alreadySeen) {
          try { sessionStorage.setItem(seenKey, '1'); } catch (_) {}
          self.showMaintenanceDetailsModal(mp, seenKey);
        }
        return;
      }

      if (mp.phase === 'freeze') {
        existing.dataset.phase = 'freeze';
        var soStr = self._fmtMaintClock(mp.signOutAt || mp.startsAt);
        existing.innerHTML = ''
          + '<div class="mmpb-left">'
          +   '<span class="mmpb-ico"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></span>'
          +   '<div class="mmpb-txt"><b>Attendance and long actions are paused.</b> Pages are read-only. You\'ll be signed out at ' + escapeHtml(soStr) + '.</div>'
          + '</div>'
          + '<button type="button" class="mmpb-btn" id="mmpb-details-frz-btn">Details</button>';
        var fBtn = document.getElementById('mmpb-details-frz-btn');
        if (fBtn) fBtn.addEventListener('click', function () { self.showMaintenancePausedModal(mp); });
        this.applyMaintenanceFreezeUI(mp);
      }
    },

    renderSystemBroadcastBanner: function (pubOverride, liveOverride) {
      var pub = pubOverride || this.publicSettings || window._pubSettings;
      var live = liveOverride || this.liveBroadcasts;
      var bannerId = 'muster-global-broadcast-banner';
      var existing = document.getElementById(bannerId);
      var popupExisting = document.getElementById('muster-broadcast-popup');
      var path = String((window.location && window.location.pathname) || '').toLowerCase();
      if (path === '/' || path === '/index.html') return;
      if (typeof this.renderSystemMaintenancePhase === 'function') {
        this.renderSystemMaintenancePhase(pub);
      }

      var acc = this.access || {};
      var user = {};
      try { user = JSON.parse(sessionStorage.getItem('eams_user') || '{}'); } catch (_) {}
      var role = (user.role || acc.accessRole || acc.role || '').toLowerCase();
      var flags = acc.flags || {};

      var rawItems = (live && Array.isArray(live.items))
        ? live.items.slice()
        : ((pub && pub.broadcast && Array.isArray(pub.broadcast.items)) ? pub.broadcast.items.slice() : []);

      // Legacy snapshot fallback if items array is empty
      if (!rawItems.length && pub && pub.broadcast && pub.broadcast.systemBannerActive && pub.broadcast.systemBannerMessage) {
        var bLegacy = pub.broadcast;
        rawItems.push({
          id: 'settings:' + (bLegacy.updatedAt || '1'),
          message: bLegacy.systemBannerMessage,
          category: bLegacy.systemBannerCategory,
          emergency: Boolean(bLegacy.systemBannerEmergency),
          statusTier: bLegacy.systemBannerStatus || '',
          level: bLegacy.systemBannerLevel || 'info',
          targetRoles: bLegacy.targetRoles || ['all'],
          isForcedAll: Boolean(bLegacy.isForcedAll),
          endsAt: bLegacy.systemBannerEndsAt || null,
          popupDurationSec: bLegacy.defaultPopupDurationSec || 10,
          updatedAt: bLegacy.updatedAt
        });
      }

      var nowMs = Date.now();
      var self = this;
      var candidates = rawItems.filter(function (item) {
        if (!item || !item.message) return false;
        if (item.source === 'system_maintenance') return false;
        var vis = self._resolveBroadcastVisual(item.category, item.level, item.emergency);
        var cat = vis.meta.key;
        var isEmg = Boolean(item.emergency && cat === 'alert');
        // Type-by-surface matrix: Portal top banner shows alert, emergency (sticky), announcement, reminder until endsAt
        var portalAllowed = isEmg || cat === 'alert' || cat === 'announcement' || cat === 'reminder';
        if (!portalAllowed) return false;
        if (!isEmg && item.endsAt) {
          var ems = new Date(item.endsAt).getTime();
          if (Number.isFinite(ems) && nowMs > ems) return false;
        }
        var targets = Array.isArray(item.targetRoles) && item.targetRoles.length ? item.targetRoles : ['all'];
        if (!isEmg && !item.isForcedAll && !targets.includes('all')) {
          var matched = Boolean(role && targets.includes(role));
          if (!matched && (flags.isHod || user.isHod) && targets.includes('hod')) matched = true;
          if (!matched && (flags.isPrincipal || user.isPrincipal) && targets.includes('principal')) matched = true;
          if (!matched && (flags.isAdmin || flags.isSudo || flags.isSuper || flags.isSub || user.isAdmin || user.isSudoAdmin || role === 'admin' || role === 'sudo') && targets.includes('admin')) matched = true;
          if (role && !matched) return false;
        }
        var stamp = String(item.id || item.updatedAt || item.message);
        if (!isEmg && !item.isForcedAll) {
          try {
            if (sessionStorage.getItem('eams_dismissed_broadcast_' + stamp) === '1') return false;
            if (sessionStorage.getItem('eams_dismissed_broadcast') === stamp) return false;
          } catch (_) {}
        }
        return true;
      });

      if (!candidates.length) {
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        if (popupExisting && popupExisting.parentNode) popupExisting.parentNode.removeChild(popupExisting);
        return;
      }

      var chosen = candidates[0];
      var visual = this._resolveBroadcastVisual(chosen.category, chosen.level, chosen.emergency);
      var bMeta = visual.meta;
      var effTier = chosen.statusTier || visual.statusTier || 'normal';
      var isEmg = Boolean(chosen.emergency && bMeta.key === 'alert');
      var isUrgent = Boolean(isEmg || bMeta.key === 'alert');
      var stamp = String(chosen.id || chosen.updatedAt || chosen.message);

      if (!existing) {
        existing = document.createElement('div');
        existing.id = bannerId;
        existing.className = 'muster-bc-banner';

        var left = document.createElement('div');
        left.className = 'mgb-left';
        var icoWrap = document.createElement('span');
        icoWrap.className = 'mgb-icon';
        var reIco = document.createElement('re-icon');
        reIco.setAttribute('size', '15');
        icoWrap.appendChild(reIco);
        var badge = document.createElement('span');
        badge.className = 'mgb-badge muster-bc-pill';
        var stPill = document.createElement('span');
        stPill.className = 'muster-bc-status';
        var msgSpan = document.createElement('span');
        msgSpan.className = 'mgb-msg';
        var endsSpan = document.createElement('span');
        endsSpan.className = 'muster-bc-meta mgb-ends';
        left.appendChild(icoWrap);
        left.appendChild(badge);
        left.appendChild(stPill);
        left.appendChild(msgSpan);
        left.appendChild(endsSpan);
        existing.appendChild(left);

        var actions = document.createElement('div');
        actions.className = 'mgb-actions';
        var closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'mgb-close';
        closeBtn.setAttribute('aria-label', 'Dismiss broadcast');
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', function () {
          var sKey = existing.dataset.stamp || '1';
          try {
            sessionStorage.setItem('eams_dismissed_broadcast_' + sKey, '1');
            sessionStorage.setItem('eams_dismissed_broadcast', sKey);
            sessionStorage.setItem('eams_ack_broadcast_popup', sKey);
          } catch (_) {}
          if (existing.parentNode) existing.parentNode.removeChild(existing);
          var p = document.getElementById('muster-broadcast-popup');
          if (p && p.parentNode) p.parentNode.removeChild(p);
        });
        actions.appendChild(closeBtn);
        existing.appendChild(actions);
      }

      // Mount right after sticky topbar inside main content column (fixes sidebar overlap on flex-row shells)
      var topbar = document.querySelector('.mc > header.top, .main > header.top, .mc > .topbar, .mc > .ctrl-topbar, .main > .topbar, #bulk-main > header, .hostel-header, .sel-topbar, header.hb-wrap.hb-head');
      if (topbar && topbar.parentNode) {
        existing.classList.remove('mgb-fixed-fallback');
        if (topbar.nextSibling !== existing) {
          topbar.parentNode.insertBefore(existing, topbar.nextSibling);
        }
      } else {
        var host = document.querySelector('.mc, #bulk-main, body > .main, .sel-shell, .hb-shell, .hostel-container, .att-container');
        if (host) {
          existing.classList.remove('mgb-fixed-fallback');
          if (existing.parentNode !== host) host.insertBefore(existing, host.firstChild);
        } else if (document.body) {
          existing.classList.add('mgb-fixed-fallback');
          if (existing.parentNode !== document.body) document.body.insertBefore(existing, document.body.firstChild);
        }
      }

      existing.setAttribute('role', isUrgent ? 'alert' : 'status');
      existing.dataset.stamp = stamp;
      existing.dataset.bcType = bMeta.key || 'announcement';
      existing.dataset.bcEmergency = isEmg ? 'true' : 'false';
      existing.dataset.bcStatus = effTier;

      var icoEl = existing.querySelector('.mgb-icon re-icon');
      if (icoEl) icoEl.setAttribute('icon', bMeta.icon || 'bullhorn');
      var badgeEl = existing.querySelector('.mgb-badge');
      if (badgeEl) badgeEl.textContent = bMeta.badge || 'ANNOUNCEMENT';
      var stEl = existing.querySelector('.muster-bc-status');
      if (stEl) {
        stEl.dataset.bcStatus = effTier;
        stEl.textContent = effTier.toUpperCase();
      }
      var msgEl = existing.querySelector('.mgb-msg');
      if (msgEl) msgEl.textContent = chosen.message;
      var endsEl = existing.querySelector('.mgb-ends');
      if (endsEl) {
        if (bMeta.key === 'reminder' && chosen.endsAt) {
          var edt = new Date(chosen.endsAt);
          endsEl.textContent = Number.isFinite(edt.getTime())
            ? ('Ends ' + edt.toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }))
            : '';
        } else {
          endsEl.textContent = '';
        }
      }
      var btnEl = existing.querySelector('.mgb-close');
      if (btnEl) {
        btnEl.style.display = (isEmg || chosen.isForcedAll) ? 'none' : '';
        if (!isEmg && bMeta.key === 'alert') {
          btnEl.className = 'mgb-close mgb-ack-btn';
          btnEl.textContent = 'Acknowledge';
        } else {
          btnEl.className = 'mgb-close';
          btnEl.textContent = '×';
        }
      }

      if (isEmg) {
        this._triggerEmergencyModal(chosen, stamp);
      } else {
        this._renderBroadcastPopup(chosen, visual, stamp);
      }
    },

    applyLiveSettings: function (pub) {
      if (!pub) return;
      this.publicSettings = pub;
      window._pubSettings = pub;
      if (typeof this.syncBrandMaintenanceLogo === 'function') {
        this.syncBrandMaintenanceLogo(this.isMaintenanceOn(pub));
      }
      if (pub.settingsVersion !== undefined) {
        this.currentSettingsVersion = pub.settingsVersion;
      }

      // Live maintenance redirect if newly enabled for current role (Sudo Admin always exempt; Sub/Super controlled by Admins toggle)
      var maint = pub.maintenance;
      if (maint && maint.active) {
        var acc = this.access || {};
        var isSudoExempt = Boolean(acc.exempt && acc.exempt.maintenance) || (acc.flags && acc.flags.isSudo);
        if (!isSudoExempt) {
          var user = {};
          try { user = JSON.parse(sessionStorage.getItem('eams_user') || '{}'); } catch (_) {}
          var role = user.role || acc.accessRole || acc.role || '';
          var affected = Array.isArray(maint.affectedRoles) && maint.affectedRoles.length ? maint.affectedRoles : ['teacher', 'student'];
          var isSuper = Boolean(acc.flags && acc.flags.isSuper);
          var isSub = Boolean(acc.flags && acc.flags.isSub);
          var isMaintMatch = false;
          if (isSuper) {
            isMaintMatch = affected.includes('superadmin') || affected.includes('admin');
          } else if (isSub) {
            isMaintMatch = affected.includes('subadmin') || affected.includes('admin');
          } else {
            isMaintMatch = affected.includes(role)
              || (role === 'hostel_warden' && affected.includes('warden'))
              || ((acc.flags && acc.flags.isAdmin || role === 'admin') && affected.includes('admin'));
          }
          if (isMaintMatch && getCurrentPageKey() !== 'maintenance') {
            try {
              sessionStorage.setItem('eams_flash_toast', JSON.stringify({
                msg: maint.message || 'System entered maintenance mode.',
                type: 'warn'
              }));
            } catch (_) {}
            window.location.replace('/maintenance.html');
            return;
          }
        }
      }

      this.applyHiddenPagePolicies(pub);
      if (this.enforceCurrentPageNotHidden(this.access, pub)) return;
      this.renderSystemBroadcastBanner(pub);

      if (window.MusterSession && typeof window.MusterSession.syncTimeoutSettings === 'function') {
        window.MusterSession.syncTimeoutSettings(pub);
      }

      if (pub.institution && pub.institution.institutionName) {
        document.querySelectorAll('[data-inst-name]').forEach(function (el) {
          el.textContent = pub.institution.institutionName;
        });
      }

      try {
        window.dispatchEvent(new CustomEvent('muster:settings-updated', { detail: { pub: pub } }));
      } catch (_) {}
    },

    refreshSettings: function (opts) {
      var self = this;
      if (self._refreshingSettings) return Promise.resolve(self.publicSettings);
      self._refreshingSettings = true;
      var tasks = [self.fetchPublicSettings(), self.fetchLiveBroadcasts().catch(function () { return null; })];
      if (opts && opts.refreshAccess) {
        tasks.push(self.refreshAccess().catch(function () { return null; }));
      }
      return Promise.all(tasks).then(function (results) {
        var pub = results[0];
        if (pub) self.applyLiveSettings(pub);
        return pub;
      }).finally(function () {
        self._refreshingSettings = false;
      });
    },

    checkSettingsVersion: function (force) {
      var self = this;
      var token = sessionStorage.getItem('eams_token');
      if (!token) return;
      var now = Date.now();
      if (!force && now - self._lastVersionCheckAt < 10000) return;
      if (force && now - self._lastVersionCheckAt < 3000) return;
      self._lastVersionCheckAt = now;

      fetch('/api/settings/version?_t=' + now, {
        method: 'GET',
        headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' },
        cache: 'no-store'
      })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || d.version === undefined) return;
        if (self.currentSettingsVersion === null) {
          self.currentSettingsVersion = d.version;
          return;
        }
        if (d.version !== self.currentSettingsVersion) {
          self.refreshSettings({ source: 'poll', version: d.version });
        }
      })
      .catch(function () {});
    },

    startSettingsSync: function () {
      var self = this;
      // 1. Cross-tab instant broadcast on the same browser
      if (!self._settingsChannel && typeof window.BroadcastChannel === 'function') {
        try {
          self._settingsChannel = new window.BroadcastChannel('muster_settings');
          self._settingsChannel.onmessage = function () {
            self.refreshSettings({ source: 'broadcast-channel' });
          };
        } catch (_) {}
      }

      // 2. Passive 30s version check + focus/visibility check
      if (self._settingsPollTimer) clearInterval(self._settingsPollTimer);
      self._settingsPollTimer = setInterval(function () {
        if (!document.hidden) self.checkSettingsVersion(false);
      }, 30000);

      if (!self._settingsFocusBound) {
        self._settingsFocusBound = true;
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') self.checkSettingsVersion(true);
        });
        window.addEventListener('focus', function () {
          self.checkSettingsVersion(true);
        });
      }

      // 3. Open WebSocket listener if notifications.page.js isn't already running one
      var token = sessionStorage.getItem('eams_token');
      if (token && window.WebSocket && !window.__musterNotifyWsActive && !self._settingsSocket) {
        var openSock = function () {
          if (window.__musterNotifyWsActive || self._settingsSocket || !sessionStorage.getItem('eams_token')) return;
          try {
            var url = (window.location.protocol === 'https:' ? 'wss://' : 'ws://') + window.location.host + '/ws/notify';
            var ws = new window.WebSocket(url, ['muster', sessionStorage.getItem('eams_token')]);
            self._settingsSocket = ws;
            ws.onmessage = function (evt) {
              try {
                var msg = evt && typeof evt.data === 'string' ? JSON.parse(evt.data) : null;
                if (msg && msg.kind === 'settings') {
                  self.refreshSettings({ source: 'ws', key: msg.key, version: msg.version });
                }
              } catch (_) {}
            };
            ws.onclose = function (evt) {
              if (self._settingsSocket === ws) self._settingsSocket = null;
              if (evt && evt.code === 4401) return;
            };
          } catch (_) {}
        };
        setTimeout(openSock, 400);
      }
    },

    resolveSafeRedirectUrl: function (rawTarget, accessData, pubOverride) {
      var pub = pubOverride || this.publicSettings || window._pubSettings || {};
      var pagesMap = pub.pages || {};
      var data = accessData || this.access || {};
      var flags = data.flags || {};
      var user = {};
      try { user = JSON.parse(sessionStorage.getItem('eams_user') || '{}'); } catch (_) {}

      var isStudentRole = Boolean(
        data.accessRole === 'student' ||
        data.kind === 'student' ||
        (data.access && data.access.kind === 'student') ||
        (data.user && data.user.role === 'student') ||
        user.role === 'student'
      );
      var isAnyAdmin = Boolean(
        flags.isSudo || flags.isSuper || flags.isSub || flags.isAdmin ||
        data.isSuperAdmin || data.isSubAdmin ||
        user.isAdmin || user.isSuperAdmin || user.role === 'admin' || user.role === 'sudo'
      );

      var candidate = rawTarget ? (window.MusterRoute ? window.MusterRoute.toAddress(rawTarget) : rawTarget) : null;
      if (candidate) {
        var candidateKey = extractSettingKeyFromUrl(candidate);
        if (!candidateKey || !isSettingStateHidden(pagesMap, candidateKey)) {
          return candidate;
        }
      }

      if (isStudentRole) {
        return isSettingStateHidden(pagesMap, 'pageStudents') ? '/index.html' : '/student';
      }
      if (isAnyAdmin) {
        return '/admin';
      }
      var landing = data.landing ? (window.MusterRoute ? window.MusterRoute.toAddress(data.landing) : data.landing) : '';
      var landingKey = extractSettingKeyFromUrl(landing);
      if (landing && (!landingKey || !isSettingStateHidden(pagesMap, landingKey))) {
        return landing;
      }
      if (!isSettingStateHidden(pagesMap, 'pageTeachers')) {
        return '/teacher';
      }
      return '/index.html';
    },

    enforceCurrentPageNotHidden: function (accessData, pubOverride) {
      var pub = pubOverride || this.publicSettings || window._pubSettings;
      if (!pub || !pub.pages) return false;
      var pageKey = getCurrentPageKey();
      var settingKey = PORTAL_SETTING_BY_PAGE[pageKey];
      if (!settingKey || !isSettingStateHidden(pub.pages, settingKey)) return false;

      var target = this.resolveSafeRedirectUrl(null, accessData, pub);
      var targetKey = extractSettingKeyFromUrl(target);
      if (targetKey && targetKey === settingKey) {
        target = '/index.html';
      }
      try {
        sessionStorage.setItem('eams_flash_toast', JSON.stringify({
          msg: 'This portal is currently hidden in System Settings.',
          type: 'warn'
        }));
      } catch (_) {}
      window.location.replace(target);
      return true;
    },

    applyHiddenPagePolicies: function (pubOverride) {
      var pub = pubOverride || this.publicSettings || window._pubSettings;
      if (!pub || !pub.pages) return;
      if (pubOverride && pubOverride.pages) {
        this.publicSettings = pubOverride;
        window._pubSettings = pubOverride;
      }
      var pagesMap = pub.pages;
      var currentPage = getCurrentPageKey();

      document.querySelectorAll('a[href]:not([data-msb="home"])').forEach(function (el) {
        var key = extractSettingKeyFromUrl(el.getAttribute('href'));
        if (!key) return;
        var hidden = isSettingStateHidden(pagesMap, key);
        setGuardElementHidden(el, hidden);
        if (key === 'pageManage' && el.parentElement && el.parentElement.classList.contains('field-hint')) {
          setGuardElementHidden(el.parentElement, hidden);
        }
      });

      document.querySelectorAll('[onclick]').forEach(function (el) {
        var key = extractSettingKeyFromOnclick(el.getAttribute('onclick'));
        if (key) {
          setGuardElementHidden(el, isSettingStateHidden(pagesMap, key));
        }
      });

      document.querySelectorAll('[data-page="trust"]').forEach(function (el) {
        setGuardElementHidden(el, isSettingStateHidden(pagesMap, 'pageTrust'));
      });
      if (currentPage === 'export') {
        document.querySelectorAll('[data-page="tt"]').forEach(function (el) {
          setGuardElementHidden(el, isSettingStateHidden(pagesMap, 'pageTimeTable'));
        });
      }
      if (currentPage === 'controller' || currentPage === 'hod') {
        document.querySelectorAll('[data-page="timetable"]').forEach(function (el) {
          setGuardElementHidden(el, isSettingStateHidden(pagesMap, 'pageTimeTable'));
        });
      }

      var explicitMap = [
        ['#admin-hub-back-btn', 'pageSelector'],
        ['#rtab-btn-wardens', 'pageHostel'],
        ['#role-sec-wardens', 'pageHostel'],
        ['.stat-card[onclick*="Hostel"]', 'pageHostel'],
        ['#dpriv-bulk-wrap', 'pageBulk'],
        ['#cd-room-board-btn', 'pageRooms'],
        ['#st-trust-chip', 'pageTrust'],
        ['#st-trust-lock-banner', 'pageTrust'],
        ['#sn-device-verify', 'pageTrust'],
        ['#appr-tab-devices', 'pageTrust'],
        ['#sn-tt', 'pageTimeTable'],
        ['#sn-tt-verify', 'pageTimeTable'],
        ['#btn-coord-edit-tt', 'pageTimeTable'],
        ['#appr-tab-timetable', 'pageTimeTable'],
        ['#sn-controller', 'pageController'],
        ['#role-tab-controller', 'pageController'],
        ['#controller-btn', 'pageController']
      ];
      explicitMap.forEach(function (pair) {
        document.querySelectorAll(pair[0]).forEach(function (el) {
          if (isSettingStateHidden(pagesMap, pair[1])) {
            setGuardElementHidden(el, true);
          } else if (el.hasAttribute('data-guard-hidden')) {
            setGuardElementHidden(el, false);
          }
        });
      });

      document.querySelectorAll('.subadmin-module-chk').forEach(function (chk) {
        var sKey = SUBADMIN_MODULE_SETTING_MAP[chk.value];
        if (!sKey) return;
        var hidden = isSettingStateHidden(pagesMap, sKey);
        var lbl = chk.closest('label');
        if (hidden) {
          chk.checked = false;
          chk.disabled = true;
          setGuardElementHidden(lbl, true);
        } else if (lbl && lbl.hasAttribute('data-guard-hidden')) {
          chk.disabled = false;
          setGuardElementHidden(lbl, false);
        }
      });

      if (window.MusterSidebar && typeof window.MusterSidebar.sync === 'function') {
        window.MusterSidebar.sync();
      }
    },

    onReady: function (cb) {
      if (typeof cb !== 'function') return;
      if (this.isReady) {
        cb(this.access);
      } else {
        this._readyCallbacks.push(cb);
      }
    },

    getAccess: function () {
      return this.access;
    },

    can: function (action, tabKey) {
      if (!this.access) return false;
      if (this.access.flags && this.access.flags.isSudo) return true;

      var pageKey = getCurrentPageKey();
      var pageInfo = this.access.pages && (this.access.pages[pageKey] || this.access.pages[pageKey.replace(/\.html$/, '')]);
      if (!pageInfo) return false;

      // Tab-specific action override
      if (tabKey && pageInfo.tabActions && pageInfo.tabActions[tabKey]) {
        var tabActions = pageInfo.tabActions[tabKey];
        if (Array.isArray(tabActions)) {
          return tabActions.includes('*') || tabActions.includes(action);
        }
      }

      var actions = pageInfo.actions || [];
      return actions.includes('*') || actions.includes(action);
    },

    canTab: function (pageKey, tabKey) {
      if (!this.access) return false;
      if (this.access.flags && this.access.flags.isSudo) return true;

      var targetPage = pageKey || getCurrentPageKey();
      var pageInfo = this.access.pages && (this.access.pages[targetPage] || this.access.pages[targetPage.replace(/\.html$/, '')]);
      if (!pageInfo) return false;

      if (!tabKey) return true;
      var allowed = pageInfo.allowedTabs;
      if (Array.isArray(allowed)) {
        if (allowed.includes('*')) return true;
        return allowed.includes(tabKey);
      }
      return true;
    },

    applyActionRestrictions: function (scope) {
      var root = scope || document;
      var requiredEls = root.querySelectorAll('[data-requires]');
      var self = this;

      requiredEls.forEach(function (el) {
        var action = el.getAttribute('data-requires');
        if (!action) return;

        // Optional tab context on element
        var tabContext = el.getAttribute('data-tab-context') || null;
        if (!self.can(action, tabContext)) {
          el.style.display = 'none';
          el.setAttribute('data-guard-hidden', 'true');
          if (el.tagName === 'BUTTON' || el.tagName === 'INPUT' || el.tagName === 'SELECT') {
            el.disabled = true;
          }
        } else {
          if (el.getAttribute('data-guard-hidden') === 'true') {
            el.style.display = '';
            el.removeAttribute('data-guard-hidden');
            if (el.tagName === 'BUTTON' || el.tagName === 'INPUT' || el.tagName === 'SELECT') {
              el.disabled = false;
            }
          }
        }
      });
    },

    applyTabRestrictions: function () {
      var self = this;
      var pageKey = getCurrentPageKey();
      var pageInfo = this.access && this.access.pages && (this.access.pages[pageKey] || this.access.pages[pageKey.replace(/\.html$/, '')]);
      if (!pageInfo) return;

      var allowedTabs = pageInfo.allowedTabs;
      if (!allowedTabs || allowedTabs.includes('*')) return;

      // Remove unauthorized tabs from sidebar and navigation bars
      var tabEls = document.querySelectorAll('.sb-item[data-page], .sb-item[data-view], [data-tab], .tab-btn[data-target]');
      tabEls.forEach(function (el) {
        var tabKey = el.getAttribute('data-page') || el.getAttribute('data-view') || el.getAttribute('data-tab') || el.getAttribute('data-target');
        if (tabKey && !self.canTab(pageKey, tabKey)) {
          el.remove();
        }
      });

      // Prune inter-page links in sidebar for pages the user doesn't have access to
      if (this.access && this.access.pages && !(this.access.flags && this.access.flags.isSudo)) {
        var pageButtons = document.querySelectorAll('.sb-item:not([data-page])');
        pageButtons.forEach(function (btn) {
          var onclickStr = btn.getAttribute('onclick') || '';
          // old form 'manage.html' or new form '/manage', '/timetable/dashboard' (URL plan Task 4)
          var hrefMatch = onclickStr.match(/(?:window\.location(?:\.href)?|location\.href)\s*=\s*['"]([a-zA-Z0-9_\-]+)\.html['"]/) ||
            onclickStr.match(/(?:window\.location(?:\.href)?|location\.href)\s*=\s*['"](\/[a-zA-Z0-9_\-\/]+)(?:\?[^'"]*)?['"]/);
          if (hrefMatch && hrefMatch[1]) {
            var targetPageKey = hrefMatch[1].charAt(0) === '/'
              ? window.MusterRoute.pageKeyOf(hrefMatch[1])
              : hrefMatch[1].toLowerCase();
            if (!self.access.pages[targetPageKey]) {
              btn.remove();
            }
          }
        });
      }

      // Handle deep-linked tab in URL (?tab=...)
      var params = new URLSearchParams(window.location.search);
      // New-form address (/admin/trust): the tab is the page's own id from the route registry (URL plan)
      var routed = window.MusterRoute && window.MusterRoute.parse(window.location.pathname, window.location.search);
      var currentTab = params.get('tab') || params.get('page') ||
        (routed && window.location.pathname.split('/').filter(Boolean).length > 1 ? routed.legacyTab : null);
      // 'profile' is the user's own account view (its data comes from /api/profile/me), not a permissioned tab
        if (currentTab && currentTab !== 'profile' && currentTab !== 'notifications' && currentTab !== 'authorize' && !self.canTab(pageKey, currentTab)) {
        var fallbackTab = (allowedTabs && allowedTabs.length && allowedTabs[0] !== '*')
          ? allowedTabs[0]
          : 'overview';

        if (!routed) {
          params.set('tab', fallbackTab);
          var newSearch = params.toString() ? ('?' + params.toString()) : '';
          window.history.replaceState(null, '', window.location.pathname + newSearch);
        }

        if (typeof window.nav === 'function') {
          try { window.nav(fallbackTab); } catch (e) {}
        }
      }
    },

    revealPage: function () {
      this.isReady = true;

      var pageKey = getCurrentPageKey();

      if (!CUSTOM_LOADER_PAGES.includes(pageKey)) {
        // Dismiss loader overlay if present
        var loader = document.getElementById('page-loader') || document.querySelector('.page-loader-overlay');
        if (window.MusterLoader) window.MusterLoader.done();
        else if (loader) loader.style.display = 'none';

        // Show app shell
        var shell = document.getElementById('app-shell') || document.querySelector('.app-shell');
        if (shell) {
          shell.classList.add('vis');
          shell.style.display = '';
        }
      }

      // Check flash toast
      try {
        var flash = sessionStorage.getItem('eams_flash_toast');
        if (flash) {
          sessionStorage.removeItem('eams_flash_toast');
          var parsed = JSON.parse(flash);
          setTimeout(function () {
            showNotificationToast(parsed.msg, parsed.type || 'info');
          }, 350);
        }
      } catch (e) {}

      // Fire ready callbacks
      while (this._readyCallbacks.length > 0) {
        var cb = this._readyCallbacks.shift();
        try { cb(this.access); } catch (err) { console.error('[Guard Callback Error]:', err); }
      }

      // Dispatch DOM Event
      try {
        window.dispatchEvent(new CustomEvent('eams:guard:ready', { detail: this.access }));
      } catch (e) {}
    },

    refreshAccess: function () {
      var self = this;
      var token = sessionStorage.getItem('eams_token');
      if (!token) {
        handleAuthFailure('timeout');
        return Promise.reject(new Error('No token'));
      }

      var accessPromise = fetch('/api/auth/access', {
        method: 'GET',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Accept': 'application/json'
        }
      })
      .then(function (res) {
        if (res.status === 401) {
          return res.clone().json().catch(function () { return null; }).then(function (d401) {
            handleAuthFailure(resolve401Reason(d401));
            throw new Error('Unauthorized');
          });
        }
        if (res.status === 403) {
          return res.json().then(function (data) {
            if (data && (data.code === 'PASSWORD_CHANGE_REQUIRED' || data.mustChangePassword)) {
              if (redirectToPasswordChange(data)) {
                throw new Error('PASSWORD_CHANGE_REQUIRED');
              }
            }
            throw new Error('Failed to fetch access rights: HTTP 403');
          });
        }
        if (res.status === 503) {
          return res.json().then(function (data) {
            if (data && data.maintenance) {
              try { sessionStorage.setItem('maint_data', JSON.stringify(data)); } catch (_) {}
              window.location.replace('/maintenance');
              throw new Error('MAINTENANCE');
            }
            throw new Error('Failed to fetch access rights');
          });
        }
        if (!res.ok) {
          throw new Error('Failed to fetch access rights');
        }
        return res.json().then(function (data) {
          if (data && (data.code === 'PASSWORD_CHANGE_REQUIRED' || data.mustChangePassword || (data.user && data.user.mustChangePassword))) {
            if (redirectToPasswordChange(data)) {
              throw new Error('PASSWORD_CHANGE_REQUIRED');
            }
          }
          return data;
        });
      });

      return Promise.all([accessPromise, self.fetchPublicSettings()])
      .then(function (results) {
        var data = results[0];
        var pub = results[1] || self.publicSettings;
        self.access = data;
        self.currentAccessVersion = data.accessVersion;
        try {
          sessionStorage.setItem('eams_access', JSON.stringify(data));
        } catch (e) {}

        if (data && (data.code === 'PASSWORD_CHANGE_REQUIRED' || data.mustChangePassword || (data.user && data.user.mustChangePassword))) {
          if (redirectToPasswordChange(data)) {
            return;
          }
        } else {
          try { sessionStorage.removeItem('eams_mustChangePw'); } catch (_) {}
        }

        var pageKey = getCurrentPageKey();

        if (data.bootstrapPending) {
          try { sessionStorage.setItem('eams_bootstrapPending', '1'); } catch (e) {}
          if (pageKey !== 'index') {
            window.location.replace('/index.html');
            return;
          }
        } else {
          try { sessionStorage.removeItem('eams_bootstrapPending'); } catch (e) {}
        }

        if (pub) self.applyHiddenPagePolicies(pub);
        if (self.enforceCurrentPageNotHidden(data, pub)) return;

        var isStudentRole = data && (data.accessRole === 'student' || data.kind === 'student' || (data.access && data.access.kind === 'student') || (data.user && data.user.role === 'student'));
        if (isStudentRole && pageKey !== 'student' && pageKey !== 'attendance' && pageKey !== 'index') {
          sessionStorage.setItem('eams_flash_toast', JSON.stringify({
            msg: "You don't have access to " + pageKey,
            type: 'error'
          }));
          window.location.replace('/student');
          return;
        }

        var isAllowed = data.pages && (Boolean(data.pages[pageKey]) || Boolean(data.pages[pageKey.replace(/\.html$/, '')]));
        var isExportAuthorizeGate = !isStudentRole && pageKey === 'export' && /^\/export\/authorize(?:\/|$)/i.test(window.location.pathname || '');

        if (!isAllowed && !isExportAuthorizeGate && pageKey !== 'index' && pageKey !== 'selector' && pageKey !== 'timetable-share') {
          sessionStorage.setItem('eams_flash_toast', JSON.stringify({
            msg: "You don't have access to " + pageKey,
            type: 'error'
          }));
          var safeFallback = self.resolveSafeRedirectUrl(data.landing, data, pub);
          window.location.replace(safeFallback);
          return;
        }

        self.applyTabRestrictions();
        self.applyActionRestrictions();
        if (pub) self.applyHiddenPagePolicies(pub);
        return data;
      });
    },

    pingServer: function (force) {
      var self = this;
      var token = sessionStorage.getItem('eams_token');
      if (!token) return;

      var now = Date.now();
      // Throttle pings to at most once per 15 seconds
      if (now - self._lastPingAt < 15000) return;

      // Inactivity check: only send periodic heartbeat if user had interaction recently (< 2 mins)
      // or if force is true (e.g. window focus / tab visibility change)
      var sAct = parseInt(sessionStorage.getItem('eams_last_activity') || '0', 10);
      var lAct = 0;
      try { lAct = parseInt(localStorage.getItem('eams_last_activity') || '0', 10); } catch (e) {}
      var latestUserAct = Math.max(sAct, lAct);
      var isRecentlyActive = latestUserAct > 0 && (now - latestUserAct < 2 * 60 * 1000);

      if (!isRecentlyActive && !force) {
        // User has been idle for > 2 minutes; avoid sending background heartbeats that falsely extend server session
        return;
      }

      self._lastPingAt = now;

      fetch('/api/auth/ping', {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ active: isRecentlyActive })
      })
      .then(function (res) {
        if (res.status === 401) {
          return res.clone().json().catch(function () { return null; }).then(function (d401) {
            handleAuthFailure(resolve401Reason(d401));
            return null;
          });
        }
        return res.json().then(function (data) {
          if (data && (data.code === 'PASSWORD_CHANGE_REQUIRED' || data.mustChangePassword || (data.user && data.user.mustChangePassword))) {
            if (redirectToPasswordChange(data)) {
              throw new Error('PASSWORD_CHANGE_REQUIRED');
            }
          }
          return data;
        });
      })
      .then(function (data) {
        if (!data || !data.success) return;

        // Check if accessVersion changed (grant edited, revoked, or expired)
        if (data.accessVersion !== undefined && self.currentAccessVersion !== null) {
          if (data.accessVersion !== self.currentAccessVersion) {
            console.log('[Muster Guard]: Access version changed (' + self.currentAccessVersion + ' -> ' + data.accessVersion + '). Refreshing access...');
            self.refreshAccess().catch(function (err) {
              console.error('[Muster Guard Refresh Error]:', err);
            });
          }
        }
        // Check if settingsVersion changed
        if (data.settingsVersion !== undefined && self.currentSettingsVersion !== null) {
          if (data.settingsVersion !== self.currentSettingsVersion) {
            self.refreshSettings({ source: 'ping', version: data.settingsVersion });
          }
        }
      })
      .catch(function (err) {
        // Network blips during ping are non-fatal
      });
    },

    startContinuousPing: function () {
      var self = this;
      // D6 invariant: students and student-device sessions are not pinged
      if (self.access && (self.access.accessRole === 'student' || self.access.kind === 'student' || self.access.role === 'student')) {
        return;
      }
      if (sessionStorage.getItem('eams_session_class') === 'student-device') {
        return;
      }

      if (self._pingTimer) clearInterval(self._pingTimer);

      // Heartbeat ping every 60s
      self._pingTimer = setInterval(function () {
        self.pingServer(false);
      }, 60 * 1000);

      // Ping on visibilitychange (when tab becomes active)
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
          self.pingServer(true);
        }
      });

      // Ping on window focus
      window.addEventListener('focus', function () {
        self.pingServer(true);
      });
    },

    init: function () {
      var self = this;
      var pageKey = getCurrentPageKey();

      // Skip guard on login index page
      if (pageKey === 'index' || window.location.pathname.endsWith('index.html')) {
        return;
      }

      var token = sessionStorage.getItem('eams_token');

      // ── Token Check ──
      if (!token) {
        var performRedirect = function () {
          // Attendance deep link preservation
          if (pageKey === 'attendance') {
            var sp = new URLSearchParams(window.location.search);
            var sid = sp.get('sid');
            var qid = sp.get('qid');
            var t = sp.get('t');
            if (sid || qid) {
              window.location.replace('/index.html?method=att&sid=' + encodeURIComponent(sid || '') + '&qid=' + encodeURIComponent(qid || '') + '&t=' + encodeURIComponent(t || ''));
              return;
            }
          }

          // A typed or shared new-form address (/admin/department/q7m4x2k?pop=sttzg5) is kept through sign-in on every
          // portal: the token lives per browser tab, so without this a link opened in a new tab never works.
          // The page still checks access after sign-in (URL plan Task 3).
          var routed = window.MusterRoute && window.MusterRoute.parse(window.location.pathname, window.location.search);
          if (routed && window.location.pathname.split('/').filter(Boolean).length > 1) {
            var routedNext = sanitizeNextPath(window.location.pathname + (window.location.search || ''));
            window.location.replace(routedNext ? '/index.html?next=' + encodeURIComponent(routedNext) : '/index.html');
            return;
          }

          // admin.html and teacher.html do not keep next (rule)
          if (pageKey === 'admin' || pageKey === 'teacher') {
            window.location.replace('/index.html');
            return;
          }

          // All other staff pages keep next parameter with sanitized relative path
          var relativeUrl = pageKey + '.html' + (window.location.search || '');
          var cleanNext = sanitizeNextPath(relativeUrl);
          if (cleanNext) {
            window.location.replace('/index.html?next=' + encodeURIComponent(cleanNext));
          } else {
            window.location.replace('/index.html');
          }
        };

        // On student and attendance pages, attempt seamless 15-day device session refresh
        if ((pageKey === 'student' || pageKey === 'attendance') && typeof window.DeviceKey === 'object' && typeof window.DeviceKey.trySessionRefresh === 'function') {
          window.DeviceKey.trySessionRefresh().then(function (res) {
            if (res && res.maintenance) {
              try { sessionStorage.setItem('maint_data', JSON.stringify(res)); } catch (_) {}
              window.location.replace('/maintenance');
              return;
            }
            if (res && (res.requiresPasswordChange || res.code === 'PASSWORD_CHANGE_REQUIRED')) {
              if (redirectToPasswordChange(res)) return;
            }
            if (res && res.token) {
              self.init();
            } else {
              performRedirect();
            }
          }).catch(function () {
            performRedirect();
          });
          return;
        }

        performRedirect();
        return;
      }

      if (sessionStorage.getItem('eams_bootstrapPending') === '1' && pageKey !== 'index') {
        window.location.replace('/index.html');
        return;
      }

      // ── Access Check ──
      var initAccessPromise = fetch('/api/auth/access', {
        method: 'GET',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Accept': 'application/json'
        }
      })
      .then(function (res) {
        if (res.status === 401) {
          return res.clone().json().catch(function () { return null; }).then(function (d401) {
            handleAuthFailure(resolve401Reason(d401));
            throw new Error('Unauthorized');
          });
        }
        if (res.status === 403) {
          return res.json().then(function (data) {
            if (data && (data.code === 'PASSWORD_CHANGE_REQUIRED' || data.mustChangePassword)) {
              if (redirectToPasswordChange(data)) {
                throw new Error('PASSWORD_CHANGE_REQUIRED');
              }
            }
            throw new Error('Access check failed: HTTP ' + res.status);
          });
        }
        if (res.status === 503) {
          return res.json().then(function (data) {
            if (data && data.maintenance) {
              try { sessionStorage.setItem('maint_data', JSON.stringify(data)); } catch (_) {}
              window.location.replace('/maintenance');
              throw new Error('MAINTENANCE');
            }
            throw new Error('Access check failed: HTTP ' + res.status);
          });
        }
        if (!res.ok) {
          throw new Error('Access check failed: HTTP ' + res.status);
        }
        return res.json().then(function (data) {
          if (data && (data.code === 'PASSWORD_CHANGE_REQUIRED' || data.mustChangePassword || (data.user && data.user.mustChangePassword))) {
            if (redirectToPasswordChange(data)) {
              throw new Error('PASSWORD_CHANGE_REQUIRED');
            }
          }
          return data;
        });
      });

      Promise.all([initAccessPromise, self.fetchPublicSettings()])
      .then(function (results) {
        var data = results[0];
        var pub = results[1] || self.publicSettings;
        self.access = data;
        self.currentAccessVersion = data.accessVersion;

        try {
          sessionStorage.setItem('eams_access', JSON.stringify(data));
        } catch (e) {}

        if (data && (data.code === 'PASSWORD_CHANGE_REQUIRED' || data.mustChangePassword || (data.user && data.user.mustChangePassword))) {
          if (redirectToPasswordChange(data)) {
            return;
          }
        } else {
          try { sessionStorage.removeItem('eams_mustChangePw'); } catch (_) {}
        }

        if (data.bootstrapPending) {
          try { sessionStorage.setItem('eams_bootstrapPending', '1'); } catch (e) {}
          if (pageKey !== 'index') {
            window.location.replace('/index.html');
            return;
          }
        } else {
          try { sessionStorage.removeItem('eams_bootstrapPending'); } catch (e) {}
        }

        if (pub) self.applyHiddenPagePolicies(pub);
        if (self.enforceCurrentPageNotHidden(data, pub)) return;

        // ── Authorization Gate ──
        var isStudentRole = data && (data.accessRole === 'student' || data.kind === 'student' || (data.access && data.access.kind === 'student') || (data.user && data.user.role === 'student'));
        if (isStudentRole && pageKey !== 'student' && pageKey !== 'attendance' && pageKey !== 'index') {
          sessionStorage.setItem('eams_flash_toast', JSON.stringify({
            msg: "You don't have access to " + pageKey,
            type: 'error'
          }));
          window.location.replace('/student');
          return;
        }

        var isAllowed = data.pages && (Boolean(data.pages[pageKey]) || Boolean(data.pages[pageKey.replace(/\.html$/, '')]));
        var isExportAuthorizeGate = !isStudentRole && pageKey === 'export' && /^\/export\/authorize(?:\/|$)/i.test(window.location.pathname || '');

        if (!isAllowed && !isExportAuthorizeGate) {
          sessionStorage.setItem('eams_flash_toast', JSON.stringify({
            msg: "You don't have access to " + pageKey,
            type: 'error'
          }));
          var safeFallback = self.resolveSafeRedirectUrl(data.landing, data, pub);
          window.location.replace(safeFallback);
          return;
        }

        // ── Tab & Action Checks ──
        self.applyTabRestrictions();
        self.applyActionRestrictions();
        if (pub) {
          self.applyHiddenPagePolicies(pub);
          self.renderSystemBroadcastBanner(pub);
        }

        // ── Reveal Page ──
        self.revealPage();

        // ── Continuous Checks (Staff) + Live Settings Sync (All Roles) ──
        self.fetchLiveBroadcasts();
        self.startContinuousPing();
        self.startSettingsSync();
      })
      .catch(function (err) {
        if (err && (err.message === 'PASSWORD_CHANGE_REQUIRED' || err.message === 'MAINTENANCE')) {
          return;
        }
        if (err.message !== 'Unauthorized') {
          console.error('[Muster Guard Init Error]:', err);
          // Allow existing fallback if DB offline
          showNotificationToast('Connection issue while verifying access permissions. Retrying...', 'warn');
          if (window.MusterLoader && !CUSTOM_LOADER_PAGES.includes(getCurrentPageKey())) window.MusterLoader.done();
          setTimeout(function () {
            self.init();
          }, 4000);
        }
      });
    }
  };

  window.Guard = Guard;

  // Auto-initialize when DOM is interactive
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      Guard.init();
    });
  } else {
    Guard.init();
  }

})(window, document);
