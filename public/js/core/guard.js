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

  var PAGE_ALIASES = {
    'maintenance-admin': 'maintenance',
    'maintenance': 'maintenance'
  };

  var ALLOWED_PAGES_LIST = [
    'admin',
    'manage',
    'control',
    'bulk',
    'export',
    'logs',
    'maintenance',
    'maintenance-admin',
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
    if (pub.isDev || (pub.security && pub.security.isDev)) return false;
    if (pub.security && pub.security.forcePasswordChange === false) return false;
    if (data && data.security && data.security.forcePasswordChange === false) return false;
    return true;
  }

  function showNotificationToast(msg, type) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, type || 'info');
      return;
    }
    if (typeof window.dbToast === 'function') {
      window.dbToast(msg, type || 'info');
      return;
    }
    // Fallback inline banner
    var toast = document.getElementById('toast') || document.getElementById('db-toast');
    if (toast) {
      toast.textContent = msg;
      toast.className = 'toast show ' + (type || 'info');
      setTimeout(function () {
        toast.className = toast.className.replace('show', '').trim();
      }, 4500);
    } else {
      console.warn('[Muster Guard]:', msg);
    }
  }

  function handleAuthFailure(reason) {
    if (typeof window.doLogout === 'function') {
      window.doLogout(reason || 'timeout');
      return;
    }
    try { sessionStorage.clear(); } catch (e) {}
    window.location.replace('/index.html?logout=' + encodeURIComponent(reason || 'timeout'));
  }

  var Guard = {
    access: null,
    currentAccessVersion: null,
    isReady: false,
    _readyCallbacks: [],
    _lastPingAt: 0,
    _pingTimer: null,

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
      var tabEls = document.querySelectorAll('.sb-item[data-page], [data-tab], .tab-btn[data-target]');
      tabEls.forEach(function (el) {
        var tabKey = el.getAttribute('data-page') || el.getAttribute('data-tab') || el.getAttribute('data-target');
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
        if (currentTab && currentTab !== 'profile' && currentTab !== 'notifications' && !self.canTab(pageKey, currentTab)) {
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

      // Pages that manage their own multi-step data loading & loader lifecycle
      // (e.g. selector, admin, manage, timetable, controller, control, rooms, hostel)
      // must control their own loader dismissal and app-shell reveal to prevent
      // premature flash of blank/unhydrated content.
      var customLoaderPages = [
        'selector',
        'admin',
        'manage',
        'timetable',
        'controller',
        'control',
        'rooms',
        'hostel'
      ];
      var hasCustomLoader = customLoaderPages.includes(pageKey);

      if (!hasCustomLoader) {
        // Dismiss loader overlay if present
        var loader = document.getElementById('page-loader') || document.querySelector('.page-loader-overlay');
        if (loader) {
          loader.style.display = 'none';
        }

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

      return fetch('/api/auth/access', {
        method: 'GET',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Accept': 'application/json'
        }
      })
      .then(function (res) {
        if (res.status === 401) {
          handleAuthFailure('timeout');
          throw new Error('Unauthorized');
        }
        if (res.status === 403) {
          return res.json().then(function (data) {
            if (data && (data.code === 'PASSWORD_CHANGE_REQUIRED' || data.mustChangePassword)) {
              if (isForcedPasswordChangeEnabled(data)) {
                try { sessionStorage.setItem('eams_mustChangePw', '1'); } catch (e) {}
                if (typeof window.showForcePwModal === 'function') {
                  window.showForcePwModal();
                } else if (typeof window.openForceChangePwModal === 'function') {
                  window.openForceChangePwModal();
                }
                throw new Error('PASSWORD_CHANGE_REQUIRED');
              } else {
                try { sessionStorage.removeItem('eams_mustChangePw'); } catch (_) {}
              }
            }
            throw new Error('Failed to fetch access rights: HTTP 403');
          });
        }
        if (!res.ok) {
          throw new Error('Failed to fetch access rights');
        }
        return res.json();
      })
      .then(function (data) {
        self.access = data;
        self.currentAccessVersion = data.accessVersion;
        try {
          sessionStorage.setItem('eams_access', JSON.stringify(data));
        } catch (e) {}

        if (data && (data.mustChangePassword || (data.user && data.user.mustChangePassword)) && isForcedPasswordChangeEnabled(data)) {
          try { sessionStorage.setItem('eams_mustChangePw', '1'); } catch (e) {}
          if (typeof window.showForcePwModal === 'function') {
            window.showForcePwModal();
          } else if (typeof window.openForceChangePwModal === 'function') {
            window.openForceChangePwModal();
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

        if (!isAllowed && pageKey !== 'index' && pageKey !== 'selector') {
          sessionStorage.setItem('eams_flash_toast', JSON.stringify({
            msg: "You don't have access to " + pageKey,
            type: 'error'
          }));
          var fallback = isStudentRole ? '/student' : '/teacher';
          window.location.replace(window.MusterRoute.toAddress(data.landing || fallback));
          return;
        }

        self.applyTabRestrictions();
        self.applyActionRestrictions();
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
          handleAuthFailure('timeout');
          return null;
        }
        return res.json();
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
      fetch('/api/auth/access', {
        method: 'GET',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Accept': 'application/json'
        }
      })
      .then(function (res) {
        if (res.status === 401) {
          handleAuthFailure('timeout');
          throw new Error('Unauthorized');
        }
        if (res.status === 403) {
          return res.json().then(function (data) {
            if (data && (data.code === 'PASSWORD_CHANGE_REQUIRED' || data.mustChangePassword)) {
              if (isForcedPasswordChangeEnabled(data)) {
                try { sessionStorage.setItem('eams_mustChangePw', '1'); } catch (e) {}
                if (typeof window.showForcePwModal === 'function') {
                  window.showForcePwModal();
                } else if (typeof window.openForceChangePwModal === 'function') {
                  window.openForceChangePwModal();
                }
                self.revealPage();
                throw new Error('PASSWORD_CHANGE_REQUIRED');
              } else {
                try { sessionStorage.removeItem('eams_mustChangePw'); } catch (_) {}
              }
            }
            throw new Error('Access check failed: HTTP ' + res.status);
          });
        }
        if (!res.ok) {
          throw new Error('Access check failed: HTTP ' + res.status);
        }
        return res.json();
      })
      .then(function (data) {
        self.access = data;
        self.currentAccessVersion = data.accessVersion;

        try {
          sessionStorage.setItem('eams_access', JSON.stringify(data));
        } catch (e) {}

        if (data && (data.mustChangePassword || (data.user && data.user.mustChangePassword)) && isForcedPasswordChangeEnabled(data)) {
          try { sessionStorage.setItem('eams_mustChangePw', '1'); } catch (e) {}
          if (typeof window.showForcePwModal === 'function') {
            window.showForcePwModal();
          } else if (typeof window.openForceChangePwModal === 'function') {
            window.openForceChangePwModal();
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

        if (!isAllowed) {
          sessionStorage.setItem('eams_flash_toast', JSON.stringify({
            msg: "You don't have access to " + pageKey,
            type: 'error'
          }));
          var fallback = isStudentRole ? '/student' : '/teacher';
          window.location.replace(window.MusterRoute.toAddress(data.landing || fallback));
          return;
        }

        // ── Tab & Action Checks ──
        self.applyTabRestrictions();
        self.applyActionRestrictions();

        // ── Reveal Page ──
        self.revealPage();

        // ── Continuous Checks (Staff) ──
        self.startContinuousPing();
      })
      .catch(function (err) {
        if (err && err.message === 'PASSWORD_CHANGE_REQUIRED') {
          return;
        }
        if (err.message !== 'Unauthorized') {
          console.error('[Muster Guard Init Error]:', err);
          // Allow existing fallback if DB offline
          showNotificationToast('Connection issue while verifying access permissions. Retrying...', 'warn');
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
