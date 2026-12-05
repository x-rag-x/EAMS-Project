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

  var Guard = {
    access: null,
    currentAccessVersion: null,
    isReady: false,
    _readyCallbacks: [],
    _lastPingAt: 0,
    _pingTimer: null,
    publicSettings: null,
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
          }
          return pub || null;
        })
        .catch(function () {
          return self.publicSettings || window._pubSettings || null;
        });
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

      var accessPromise = fetch('/api/auth/access', {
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
              if (redirectToPasswordChange(data)) {
                throw new Error('PASSWORD_CHANGE_REQUIRED');
              }
            }
            throw new Error('Failed to fetch access rights: HTTP 403');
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

        if (!isAllowed && pageKey !== 'index' && pageKey !== 'selector') {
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
          handleAuthFailure('timeout');
          return null;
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
          handleAuthFailure('timeout');
          throw new Error('Unauthorized');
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

        if (!isAllowed) {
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
        if (pub) self.applyHiddenPagePolicies(pub);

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
