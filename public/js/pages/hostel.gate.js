/**
 * public/js/pages/hostel.gate.js
 * Guards hostel.html before rendering (extracted from inline script so CSP allows it) and preserves
 * the requested deep address (/hostel/leaves, etc.) through sign-in.
 */
(function () {
  'use strict';
  try {
    var token = sessionStorage.getItem('token') || sessionStorage.getItem('eams_token');
    var user = null;
    try { user = JSON.parse(sessionStorage.getItem('user') || sessionStorage.getItem('eams_user')); } catch (e) {}
    var isWarden = user && (
      user.isSudoAdmin === true ||
      ['admin', 'sudo'].indexOf(user.role) !== -1 ||
      (user.access && (user.access.level === 'sudo' || (Array.isArray(user.access.pages) && user.access.pages.indexOf('hostel') !== -1))) ||
      user.isAdmin === true ||
      (Array.isArray(user.specials) && user.specials.some(function (s) { return s && (s.option === 'isWarden' || s.option === 'isAdmin'); })) ||
      (typeof user.designation === 'string' && /warden/i.test(user.designation))
    );
    if (!token || !isWarden) {
      var here = window.MusterRoute
        ? window.MusterRoute.toAddress(window.location.pathname + window.location.search)
        : '/hostel';
      window.location.replace('/index.html?returnUrl=' + encodeURIComponent(here));
      return;
    }

    fetch('/api/settings/public?_t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (pub) {
        if (pub) window._pubSettings = pub;
        var isSudo = user && (user.isSudoAdmin === true || user.role === 'sudo' || (user.access && user.access.level === 'sudo'));
        var isAnyAdmin = Boolean(user && (isSudo || user.isAdmin || user.isSuperAdmin || user.isSubAdmin || user.role === 'admin' || user.role === 'sudo'));
        if (pub && pub.pages) {
          var pState = pub.pages.pageHostel || 'enabled';
          var selectorHidden = pub.pages.pageSelector === 'hidden' || pub.pages.pageSelector === false;
          var fallbackHref = isAnyAdmin ? (selectorHidden ? '/admin' : '/home') : (selectorHidden ? '/teacher' : '/home');
          if (pState === 'hidden' || pState === false) {
            window.location.replace(fallbackHref);
            return;
          }
          if (!isSudo && pState === 'disabled') {
            var showLockout = function () {
              var loader = document.getElementById('page-loader');
              if (loader) loader.style.display = 'none';
              document.body.innerHTML = '<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;background:#06101e;color:#e2e8f0;font-family:sans-serif;text-align:center;padding:24px;">'
                + '<div style="width:64px;height:64px;border-radius:50%;background:rgba(239,68,68,0.15);color:#ef4444;display:flex;align-items:center;justify-content:center;font-size:30px;margin-bottom:20px;"><re-icon icon="lock" size="32"></re-icon></div>'
                + '<h1 style="font-size:24px;font-weight:700;margin-bottom:8px;">Hostel Portal Disabled</h1>'
                + '<p style="color:#94a3b8;max-width:480px;line-height:1.6;font-size:14px;margin-bottom:24px;">The Hostel Management Portal is currently locked by system administrator for scheduled maintenance or administrative review.</p>'
                + '<a href="' + fallbackHref + '" style="background:#0d9488;color:#fff;padding:10px 22px;border-radius:10px;text-decoration:none;font-weight:600;font-size:13.5px;box-shadow:0 4px 14px rgba(13,148,136,0.3);">' + (selectorHidden ? 'Back to Portal' : 'Back to Workspace Selector') + '</a>'
                + '</div>';
              if (typeof window.reIconReplace === 'function') window.reIconReplace();
            };
            if (document.readyState === 'loading') {
              document.addEventListener('DOMContentLoaded', showLockout);
            } else {
              showLockout();
            }
          }
        }
      })
      .catch(function (e) { console.warn('[Hostel Public Settings Check]:', e); });
  } catch (e) {}
})();
