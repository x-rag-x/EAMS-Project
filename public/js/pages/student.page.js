/* Global escapeHtml is provided by js/core/session.js (loaded before student.page.js). */

// ══ AUTH ══════════════════════════════════════════════════════════════

var USER = getUser();

var TOKEN = getToken();

// Init topbar from cached user

if (USER) {

  var _initials = (USER.name || 'S').split(' ').map(function(w){return w[0];}).join('').slice(0,2).toUpperCase();

  document.getElementById('sb-av').textContent = _initials;

  document.getElementById('sb-name').textContent = USER.name || 'Student';

}

function toast(msg, type) {
  if (typeof window.dbToast === 'function') {
    window.dbToast(msg, type || 'info');
  }
}

// ══ API HELPER ════════════════════════════════════════════════════════

function redirectStudentToPasswordChange(d) {
  if (window.Guard && typeof window.Guard.redirectToPasswordChange === 'function') {
    return window.Guard.redirectToPasswordChange(d);
  }
  var pubSec = (window._pubSettings && window._pubSettings.security) || (window._publicSettings && window._publicSettings.security) || {};
  if (pubSec.forcePasswordChange === false) {
    try { sessionStorage.removeItem('eams_mustChangePw'); } catch (_) {}
    return false;
  }
  if (window.__musterPwChangeRedirecting) return true;
  window.__musterPwChangeRedirecting = true;
  var activeToken = '';
  try { activeToken = sessionStorage.getItem('eams_token') || ''; } catch (_) {}
  try {
    if (d && d.pwChangeToken) sessionStorage.setItem('eams_pw_change_token', d.pwChangeToken);
    if (d && d.user) sessionStorage.setItem('eams_pw_change_user', JSON.stringify(d.user));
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

function triggerStudentForcePw() {
  if (typeof window.showForcePwModal === 'function') {
    window.showForcePwModal();
    return;
  }
  if (!window.__musterForcePwPromise) {
    window.__musterForcePwPromise = new Promise(function(resolve) {
      var s = document.createElement('script');
      s.src = '/js/core/forceChangePw.js';
      s.async = true;
      s.onload = function() { resolve(true); };
      s.onerror = function() {
        window.__musterForcePwPromise = null;
        resolve(false);
      };
      (document.head || document.documentElement).appendChild(s);
    });
  }
  window.__musterForcePwPromise.then(function() {
    if (typeof window.showForcePwModal === 'function') {
      window.showForcePwModal();
    } else if (typeof openChangePw === 'function') {
      openChangePw();
    }
  });
}

function api(url, opts, skipLogout) {

  opts = opts || {};

  opts.headers = Object.assign({ 'Authorization': 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, opts.headers || {});

  return fetch(url, opts).then(function(r) {

    if (r.status === 401 && !skipLogout) {
      if (window.__musterPwChangeRedirecting) {
        return new Promise(function() {});
      }
      // URL plan: never signed in on this tab (a typed or shared link): sign in, then come back to this address
      if (!sessionStorage.getItem('eams_token') && window.MusterRoute) {
        var back = window.MusterRoute.safeReturn(window.location.pathname + window.location.search);
        window.location.replace('/signin' + (back ? '?next=' + encodeURIComponent(back) : ''));
        throw new Error('Not signed in');
      }
      return r.clone().json().catch(function () { return null; }).then(function (d401) {
        var reason = typeof window.resolveAuthLogoutReason === 'function' ? window.resolveAuthLogoutReason(d401) : 'timeout';
        doLogout(reason);
        throw new Error((d401 && d401.error) || 'Session expired');
      });
    }
    if (r.status === 403) {
      return r.text().then(function(txt) {
        var d; try { d = JSON.parse(txt); } catch(e) { throw new Error('Access forbidden (403)'); }
        if (d.code === 'PASSWORD_CHANGE_REQUIRED' || d.mustChangePassword) {
          if (redirectStudentToPasswordChange(d)) {
            return new Promise(function() {});
          }
          sessionStorage.setItem('eams_mustChangePw', '1');
          triggerStudentForcePw();
        }
        return d;
      });
    }

    if (r.status === 503) {

      return r.text().then(function(txt) {

        var d; try { d = JSON.parse(txt); } catch(e) { throw new Error('Server error (503)'); }

        if (d.maintenance) { sessionStorage.setItem('maint_data', JSON.stringify(d)); window.location.href = '/maintenance'; }

        throw new Error(d.error || 'Service unavailable');

      });

    }

    return r.text().then(function(txt) {

      if (!txt || !txt.trim()) return {};

      if (txt.trim().charAt(0) === '<') throw new Error('Server returned an unexpected response (HTTP ' + r.status + '). Check that the API server is running.');

      try { return JSON.parse(txt); } catch(e) { throw new Error('Invalid response from server.'); }

    });

  });

}

// ══ TOGGLE PW ════════════════════════════════════════════════════════

function togglePw(id, btn) {

  var inp = document.getElementById(id);

  inp.type = inp.type === 'password' ? 'text' : 'password';

  btn.innerHTML = inp.type === 'password' ? '<re-icon icon="eye"></re-icon>' : '<re-icon icon="eye-off"></re-icon>';

}

// ══ PASSWORD STRENGTH ════════════════════════════════════════════════

function updateStrength(val, barId) {

  var bar = document.getElementById(barId);

  if (!bar) return;

  var score = 0;

  if (val.length >= 6) score++;

  if (val.length >= 10) score++;

  if (/[A-Z]/.test(val)) score++;

  if (/[0-9]/.test(val)) score++;

  if (/[^A-Za-z0-9]/.test(val)) score++;

  var pct = (score / 5) * 100;

  var color = score <= 1 ? '#ef4444' : score <= 3 ? '#f59e0b' : '#22c55e';

  bar.style.width = pct + '%';

  bar.style.background = color;

}

// ══ CHANGE PASSWORD ═══════════════════════════════════════════════════

function doChangePw() {

  var oldPw = document.getElementById('chpw-old').value;

  var newPw = document.getElementById('chpw-new').value;

  var cfm   = document.getElementById('chpw-confirm').value;

  var errEl = document.getElementById('chpw-err');

  errEl.style.display = 'none';

  if (!oldPw || !newPw || !cfm) { errEl.textContent = 'All fields required.'; errEl.style.display = 'block'; return; }

  if (newPw.length < 6) { errEl.textContent = 'Password must be at least 6 characters.'; errEl.style.display = 'block'; return; }

  if (newPw !== cfm) { errEl.textContent = 'Passwords do not match.'; errEl.style.display = 'block'; return; }

  if(oldPw === newPw) {errEl.textContent = 'Old and new password must not be same'; errEl.style.display = 'block'; return; }

  if(newPw.toUpperCase().includes('STUDENT')) {errEl.textContent = 'Password must not contain STUDENT'; errEl.style.display = 'block'; return; }

  var chpwBtn = document.querySelector('[data-action="change-password"]');
  withBtn(chpwBtn, {
    busy: 'Updating Password…',
    done: 'Updated Password',
    doneMs: 700,
    onDone: function() { closeModal('m-chpw'); }
  }, function() {
    return api('/api/auth/change-password', { method:'POST', body:JSON.stringify({ currentPassword:oldPw, newPassword:newPw }) }, true)
      .then(function(d) {
        if (d.error) throw new Error(d.error);
        sessionStorage.removeItem('eams_mustChangePw');
        document.getElementById('chpw-old').value = '';
        document.getElementById('chpw-new').value = '';
        document.getElementById('chpw-confirm').value = '';
        var banner = document.querySelector('.must-change-banner');
        if (banner) banner.style.display = 'none';
        return d;
      });
  }).catch(function(e) {
    errEl.textContent = e.message; errEl.style.display = 'block';
    if (typeof dbToast === 'function') dbToast('Your password wasn’t updated. Check your current password and', 'error', e);
  });

}

// Same for inline profile change password

function doChangePwInline(btn) {

  var oldPw = document.getElementById('prof-pw-old').value;

  var newPw = document.getElementById('prof-pw-new').value;

  var cfm   = document.getElementById('prof-pw-confirm').value;

  var errEl = document.getElementById('prof-pw-err');

  errEl.style.display = 'none';

  if (!oldPw || !newPw || !cfm) { errEl.textContent = 'All fields required.'; errEl.style.display = 'block'; return; }

  if (newPw.length < 6) { errEl.textContent = 'Password must be at least 6 characters.'; errEl.style.display = 'block'; return; }

  if (newPw !== cfm) { errEl.textContent = 'Passwords do not match.'; errEl.style.display = 'block'; return; }

  if(oldPw === newPw) {errEl.textContent = 'Old and new password must not be same'; errEl.style.display = 'block'; return; }

  if(newPw.toUpperCase().includes('STUDENT')) {errEl.textContent = 'Password must not contain STUDENT'; errEl.style.display = 'block'; return; }

  withBtn(btn, {
    busy: 'Updating…',
    done: 'Updated'
  }, function() {
    return api('/api/auth/change-password', { method:'POST', body:JSON.stringify({ currentPassword:oldPw, newPassword:newPw }) }, true)
      .then(function(d) {
        if (d.error) throw new Error(d.error);
        sessionStorage.removeItem('eams_mustChangePw');
        document.getElementById('prof-pw-old').value = '';
        document.getElementById('prof-pw-new').value = '';
        document.getElementById('prof-pw-confirm').value = '';
        var str = document.getElementById('prof-pw-strength');
        if (str) { str.style.width = '0%'; }
        return d;
      });
  }).catch(function(e) {
    errEl.textContent = e && e.message ? e.message : 'Unable to update password.';
    errEl.style.display = 'block';
    if (typeof dbToast === 'function') dbToast('Your password wasn’t updated. Check your current password and', 'error', e);
  });

}

function openChangePw() { openModal('m-chpw'); }

// ══ SIDEBAR ══════════════════════════════════════════════════════════

function toggleSidebar() {

  if (window.MusterSidebar) window.MusterSidebar.toggle();

}

function closeSidebar() {
  if (window.MusterSidebar) window.MusterSidebar.closeDrawer();
}

// ── Settings & Policy Loader ─
var _portalSettings = null;
function isPersonalIcsEnabled(pubOverride) {
  return Boolean(
    (pubOverride && pubOverride.models && pubOverride.models.modelPersonalIcsExport === true) ||
    (window._portalSettings && window._portalSettings.models && window._portalSettings.models.modelPersonalIcsExport === true) ||
    (window._pubSettings && window._pubSettings.models && window._pubSettings.models.modelPersonalIcsExport === true) ||
    (window._portalPolicy && window._portalPolicy.models && window._portalPolicy.models.modelPersonalIcsExport === true)
  );
}

function syncStudentPersonalIcsButton(pubOverride) {
  var enabled = isPersonalIcsEnabled(pubOverride);
  var existing = document.querySelector('#timetable-main-content [data-action="export-timetable-ics"]');
  if (enabled) {
    if (existing) return;
    var refreshBtn = document.querySelector('#timetable-main-content [data-action="refresh-student-timetable"]');
    if (!refreshBtn || !refreshBtn.parentNode) return;
    var btn = document.createElement('button');
    btn.className = 'btn-out';
    btn.setAttribute('data-action', 'export-timetable-ics');
    btn.style.cssText = 'background:rgba(255,255,255,0.14);border-color:rgba(255,255,255,0.5);color:#fff;font-size:12px;padding:8px 14px;';
    btn.innerHTML = '<re-icon icon="calendar" size="13"></re-icon> Export Calendar (.ics)';
    refreshBtn.parentNode.insertBefore(btn, refreshBtn);
  } else if (existing) {
    existing.remove();
  }
}

function applyPublicModelLocks(pub) {
  if (!pub) return;
  syncStudentPersonalIcsButton(pub);
  var mods = pub.models || {};
  var disabledLeave = window.MusterFeatureLock
    ? window.MusterFeatureLock.resolveDisabledLeaveSettings(pub, 'student')
    : ((mods.modelLeave === false || mods.modelStudentLeave === false) ? [{ key: 'models.modelLeave', label: 'Master Leave / OD System' }] : []);
  var leaveLocked = disabledLeave.length > 0;
  var navReq = document.getElementById('nav-requests') || document.getElementById('nav-leave');
  if (window.MusterFeatureLock) {
    window.MusterFeatureLock.setTabLocked(navReq, leaveLocked, leaveLocked ? ('Disabled in Settings: ' + disabledLeave.map(function(d){ return d.label; }).join(', ')) : '');
  }

  var notifLocked = mods.modelNotifications === false;
  var notifBtn = document.getElementById('st-notif-btn');
  if (notifBtn) {
    if (window.MusterFeatureLock) window.MusterFeatureLock.setTabLocked(notifBtn, notifLocked, 'Notifications switched off in Settings (models.modelNotifications)');
    notifBtn.disabled = notifLocked;
  }

  var exportLocked = mods.modelExportSheet === false;
  document.querySelectorAll('.btn-export').forEach(function(b) {
    if (window.MusterFeatureLock) window.MusterFeatureLock.setTabLocked(b, exportLocked, 'Export Sheet switched off in Settings (models.modelExportSheet)');
    b.disabled = exportLocked;
  });
}

function loadPortalSettings() {
  return api('/api/settings/student-portal')
    .then(function(res) {
      if (res && res.ok) {
        _portalSettings = res;
        window._portalSettings = res;
        applyPortalSettings(res);
        applyPublicModelLocks(res);
      }
    })
    .catch(function(err) {
      console.warn('[Student Portal Settings Warn]:', err.message);
    });
}

function applyPortalSettings(cfg) {
  if (!cfg) return;
  window._portalSettings = cfg;

  var trustEl = document.getElementById('st-trust-chip');
  if (trustEl && cfg.trust && cfg.trust.enabled === false) {
    trustEl.style.display = 'none';
  }

  var repNav = document.getElementById('nav-rep-att');
  if (repNav && window.MusterFeatureLock && cfg.attendance && cfg.attendance.canMark === false) {
    window.MusterFeatureLock.setTabLocked(repNav, true, 'Attendance marking is locked in Settings');
  } else if (repNav && window.MusterFeatureLock) {
    window.MusterFeatureLock.setTabLocked(repNav, false);
  }

  // Leave limits & hints
  var leaveCfg = cfg.leave || {};
  var backdateDays = leaveCfg.backdateDays !== undefined ? leaveCfg.backdateDays : 3;
  var maxDays = leaveCfg.maxDays !== undefined ? leaveCfg.maxDays : 3;
  var certDueDays = leaveCfg.certificateDueDays !== undefined ? leaveCfg.certificateDueDays : 3;

  var hintTextEl = document.getElementById('leave-policy-text');
  if (hintTextEl) {
    hintTextEl.textContent = 'Policy: Max ' + maxDays + ' days per application · Max ' + backdateDays + ' days backdating';
  }

  var certFollowEl = document.getElementById('lbl-cert-follow');
  if (certFollowEl) {
    certFollowEl.textContent = 'Certificate to follow later (due within ' + certDueDays + ' days)';
  }

  // Min date constraints on date inputs
  var today = new Date();
  var minDate = new Date(today);
  minDate.setDate(today.getDate() - backdateDays);
  var minDateStr = new Date(minDate.getTime() - minDate.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

  var fromInp = document.getElementById('input-from-date');
  var toInp = document.getElementById('input-to-date');
  if (fromInp) fromInp.min = minDateStr;
  if (toInp) toInp.min = minDateStr;

  // Evidence limits
  var eviCfg = cfg.evidence || {};
  var maxMB = eviCfg.maxMB || 5;
  var types = (eviCfg.types || ['pdf', 'jpg', 'png']).join(', ').toUpperCase();
  var certNoteEl = document.getElementById('leave-cert-policy-note');
  if (certNoteEl) {
    certNoteEl.textContent = 'Accepted formats: ' + types + ' (Max ' + maxMB + ' MB)';
  }
}

// ══ VIEW SWITCHING ════════════════════════════════════════════════════

var _currentView = 'dashboard';

function showView(name, skipHash) {
  _currentView = name;
  var SX = window.StudentSx;
  var redesigned = !!(SX && SX.handles(name)); // dashboard, attendance, leave, od
  if (!skipHash && window.MusterRouter && window.MusterRouter.now()) {
    // URL plan 7d: /student/attendance, /student/requests/od (no #hash written to the address bar)
    window.MusterRouter.go({ legacyTab: name });
  }
  document.querySelectorAll('.pg').forEach(function(v) { v.classList.remove('act'); });
  document.querySelectorAll('.sb-item').forEach(function(b) { b.classList.remove('active'); });
  var viewEl = document.getElementById('view-' + (redesigned ? SX.viewFor(name) : name));
  if (viewEl) viewEl.classList.add('act');
  if (window.MusterNotifications) {
    if (name === 'notifications') window.MusterNotifications.mount({ el: viewEl, portal: 'student' });
    else window.MusterNotifications.unmount();
  }
  var navEl = document.getElementById('nav-' + name);
  if (navEl) navEl.classList.add('active');
  if (SX) SX.setNav(name);
  // Update topbar label
  var labels = { dashboard: 'Dashboard', profile: 'My Profile', attendance: 'Attendance', leave: 'Leave & OD', od: 'Leave & OD', 'rep-att': 'Class Rep Attendance', timetable: 'Timetable', notifications: 'Notifications' };
  var tbLabel = document.getElementById('tb-page-label');
  if (tbLabel) tbLabel.textContent = labels[name] || name;
  if (redesigned) {
    SX.show(name);
  } else {
    if (SX && SX.dashboard) SX.dashboard.hide();
    // If data is ready, render the appropriate view
    if (_data) {
      if (name === 'profile') renderProfilePage(_data);
      else if (name === 'rep-att') loadRepPendingSession();
      else if (name === 'timetable') {
        if (_stTimetableData) {
          renderTimetablePage(_stTimetableData);
          loadStudentTimetable(true);
        } else {
          loadStudentTimetable(false);
        }
      }
    } else if (name === 'rep-att') {
      loadRepPendingSession();
    } else if (name === 'timetable') {
      if (_stTimetableData) {
        renderTimetablePage(_stTimetableData);
        loadStudentTimetable(true);
      } else {
        loadStudentTimetable(false);
      }
    }
  }
  closeSidebar();
  window.scrollTo(0, 0);
}

// ── Hash routing ──
function handleHashRoute() {
  var hash = (window.location.hash || '').replace(/^#\/?/, '').trim();
  if (!hash) {
    showView('dashboard', true);
    return;
  }
  var parts = hash.split('/');
  var primary = parts[0];
  var sub = parts[1];

  // #requests/leave, #requests/od, #requests/od/<request id> (deep link from the attendance graph)
  if (primary === 'requests') {
    if (window.StudentSx) window.StudentSx.setFocusId(parts[2] ? decodeURIComponent(parts[2]) : '');
    showView(sub === 'od' ? 'od' : 'leave', true);
    routeHash(sub === 'od' ? 'od' : 'leave');
    return;
  }

  var validViews = ['dashboard', 'profile', 'attendance', 'leave', 'od', 'rep-att', 'timetable', 'notifications'];
  var view = validViews.includes(primary) ? primary : 'dashboard';
  showView(view, true);
  routeHash(view);
}

// URL plan 7d: once the router runs, an in-page #link (href="#attendance") becomes the new address
// (/student/attendance), replacing the #entry the click made rather than adding a second one.
function routeHash(view) {
  if (window.MusterRouter && window.MusterRouter.now() && window.location.hash) {
    window.MusterRouter.go({ legacyTab: view }, { replace: true });
  }
}
window.addEventListener('hashchange', handleHashRoute);

// Intercept clean in-portal links (e.g. href="/student/attendance") so navigation stays instant and hash-free.
document.addEventListener('click', function (e) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  var a = e.target && e.target.closest ? e.target.closest('a[href^="/student/"]') : null;
  if (!a || (a.target && a.target !== '_self')) return;
  var path = (a.getAttribute('href') || '').split('?')[0].split('#')[0];
  var segs = path.replace(/^\/student\/?/, '').split('/').filter(Boolean);
  if (!segs.length) return;
  var view = segs[0] === 'requests' ? (segs[1] === 'od' ? 'od' : 'leave') : segs[0];
  var validViews = ['dashboard', 'profile', 'attendance', 'leave', 'od', 'rep-att', 'timetable', 'notifications'];
  if (!validViews.includes(view)) return;
  e.preventDefault();
  showView(view);
});

// ══ UTILS ════════════════════════════════════════════════════════════

function pad2(n) { return String(n).padStart(2,'0'); }

function fmtDate(str) {

  if (!str) return '—';

  if (typeof str === 'string') {

    var s = str.trim();

    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);

    if (m) return m[3] + '-' + m[2] + '-' + m[1];

    if (/^\d{2}-\d{2}-\d{4}$/.test(s)) return s;

  }

  var d = new Date(str);

  if (isNaN(d.getTime())) return String(str);

  return pad2(d.getDate()) + '-' + pad2(d.getMonth() + 1) + '-' + d.getFullYear();

}

function fmtDateTime(str) {

  if (!str) return '—';

  var d = new Date(str);

  var days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

  var months = ['January','February','March','April','May','June','July','August','September','October','November','December'];

  var h = d.getHours(), m = d.getMinutes();

  var ampm = h >= 12 ? 'PM' : 'AM';

  h = h % 12 || 12;

  return days[d.getDay()] + ', ' + d.getDate() + ' ' + months[d.getMonth()] + ' ' + d.getFullYear() + ', ' + h + ':' + pad2(m) + ' ' + ampm;

}

function daysSince(str) {

  if (!str) return '—';

  var ms = Date.now() - new Date(str).getTime();

  var days = Math.floor(ms / 86400000);

  if (days === 0) return 'now';

  return days + ' day' + (days !== 1 ? 's' : '') + ' ago';

}

var _GLOBAL_ACAD = { minAttendance: null, lowAttendanceThreshold: null, academicYear: '' };

var _ACTIVE_YEAR = '';

// Load academic parameters strictly from settings

var _settingsPromise = fetch('/api/settings/public?_t=' + Date.now(), { cache: 'no-store' })

  .then(function(r){ return r.json(); })

  .then(function(pub){

    window._pubSettings = pub;
    if (window.Guard && typeof window.Guard.applyHiddenPagePolicies === 'function') {
      window.Guard.applyHiddenPagePolicies(pub);
    }

    if (pub && pub.academic) {

      if (typeof pub.academic.minAttendance === 'number') _GLOBAL_ACAD.minAttendance = pub.academic.minAttendance;

      else if (pub.academic.minAttendance) _GLOBAL_ACAD.minAttendance = Number(pub.academic.minAttendance);

      if (typeof pub.academic.lowAttendanceThreshold === 'number') _GLOBAL_ACAD.lowAttendanceThreshold = pub.academic.lowAttendanceThreshold;

      else if (pub.academic.lowAttendanceThreshold) _GLOBAL_ACAD.lowAttendanceThreshold = Number(pub.academic.lowAttendanceThreshold);

      if (pub.academic.academicYear) _GLOBAL_ACAD.academicYear = pub.academic.academicYear;

    }

    if (pub && pub.institution) {

      var shortN = pub.institution.institutionShort || '';

      document.title = shortN ? ('Muster – Student | ' + shortN) : 'Muster – Student';

    }

    if (pub && pub.models) {
      applyPublicModelLocks(pub);
    }

    return pub;

  }).catch(function(e){ console.warn(e); });

if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('muster:settings-updated', function(e) {
    if (e && e.detail && e.detail.pub) applyPublicModelLocks(e.detail.pub);
    loadPortalSettings();
  });
}

// Fetch active year from yearconfig

var _yearPromise = fetch('/api/year/current', { headers: { 'Authorization': 'Bearer ' + TOKEN } })

  .then(function(r){ return r.ok ? r.json() : null; })

  .then(function(yr){ if (yr) _ACTIVE_YEAR = yr; return yr; })

  .catch(function(){});

/** One semester of the student: the running one, one that can still be corrected, or a closed one with its final number. */
function semesterCardHtml(s) {
  var hasPct = s.pct !== null && s.pct !== undefined;
  var live = s.status === 'active';
  var state = live ? 'This semester' : s.status === 'correcting' ? 'Can still be corrected' : hasPct && s.below ? 'Final · Low' : 'Final';
  var days = _semDay(s.startDate) + (s.endDate ? ' to ' + _semDay(s.endDate) : ' until now');
  return '<div class="stu-year-card ' + (hasPct ? (s.below ? 'is-low' : 'is-eligible') : 'is-muted') + (live ? ' is-current' : '') + '" data-term="' + escapeHtml(s.termId) + '">'
    + '<div class="stu-yr-top"><div class="stu-yr-title">' + escapeHtml(s.label) + '</div><span class="stu-yr-badge">' + escapeHtml(state) + '</span></div>'
    + '<div class="stu-yr-sub">' + escapeHtml(days) + '</div>'
    + '<div class="stu-yr-pct"' + (hasPct ? '' : ' style="font-size:18px;"') + '>' + (hasPct ? escapeHtml(String(s.pct)) + '%' : 'No classes yet') + '</div>'
    + '<div class="stu-yr-bar"><div class="stu-yr-fill" style="width:' + (hasPct ? Math.min(100, Math.max(0, Number(s.pct))) : 0) + '%;"></div></div>'
    + '<div class="stu-yr-foot">' + (hasPct ? escapeHtml(String(s.present)) + ' / ' + escapeHtml(String(s.held)) + ' periods, ' + escapeHtml(String(s.minimum)) + '% needed' : 'Shows after the first class is marked')
    + (s.correction ? ' <span class="stu-yr-adj">(' + (s.correction > 0 ? '+' : '') + escapeHtml(String(s.correction)) + '% adj)</span>' : '')
    + '</div></div>';
}
function _semDay(ymd) {
  return new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function getClass(pct, minReq) {

  var minA = (typeof minReq === 'number')

    ? minReq

    : (_GLOBAL_ACAD.minAttendance !== null && _GLOBAL_ACAD.minAttendance !== undefined ? _GLOBAL_ACAD.minAttendance : 75);

  var lowA = (_GLOBAL_ACAD.lowAttendanceThreshold !== null && _GLOBAL_ACAD.lowAttendanceThreshold !== undefined)

    ? _GLOBAL_ACAD.lowAttendanceThreshold

    : (minA - 10);

  if (pct >= minA) return 'ok';

  if (pct >= lowA) return 'warn';

  return 'danger';

}

function calcShortage(present, total, minReq) {

  if (total === 0) return 0;

  var minA = (typeof minReq === 'number')

    ? minReq

    : (_GLOBAL_ACAD.minAttendance !== null && _GLOBAL_ACAD.minAttendance !== undefined ? _GLOBAL_ACAD.minAttendance : 75);

  var pct = present / total;

  if (pct * 100 >= minA) return 0;

  return Math.max(0, Math.ceil((minA * total - 100 * present) / (100 - minA)));

}

function calcSafeToMiss(present, total, minReq) {

  if (total === 0) return 0;

  var minA = (typeof minReq === 'number')

    ? minReq

    : (_GLOBAL_ACAD.minAttendance !== null && _GLOBAL_ACAD.minAttendance !== undefined ? _GLOBAL_ACAD.minAttendance : 75);

  if (!minA || minA <= 0) return 0;

  if (present * 100 < minA * total) return 0;

  return Math.max(0, Math.floor((present * 100) / minA - total + 1e-9));

}

function buildGaugeSVG(pct, cls) {

  var r = 52, cx = 65, cy = 65;

  var circ = 2 * Math.PI * r;

  var fillColor = cls === 'ok' ? '#4caf50' : cls === 'warn' ? '#f59e0b' : '#ef4444';

  var dashLen = (pct / 100) * circ;

  return '<svg class="gauge-svg" width="130" height="130" viewBox="0 0 130 130">'

    + '<circle cx="'+cx+'" cy="'+cy+'" r="'+r+'" fill="none" stroke="#e5e7eb" stroke-width="10"/>'

    + '<circle cx="'+cx+'" cy="'+cy+'" r="'+r+'" fill="none" stroke="'+fillColor+'" stroke-width="10"'

    + ' stroke-dasharray="'+dashLen+' '+circ+'" stroke-linecap="round"'

    + ' style="transition:stroke-dasharray .8s ease;"/></svg>';

}

// ══ DASHBOARD RENDER ═════════════════════════════════════════════════

var _data = null;

function renderPortal(d) {

  _data = d;

  var stu  = d.student || {};

  var att  = d.attendance || { subjects: [], totalPresent: 0, totalAbsent: 0, totalClasses: 0, overall: 0, minRequired: 75 };

  var usr  = d.user || {};

  var minR = (att && typeof att.minRequired === 'number')

    ? att.minRequired

    : (_GLOBAL_ACAD.minAttendance !== null && _GLOBAL_ACAD.minAttendance !== undefined ? _GLOBAL_ACAD.minAttendance : 75);

  var oPct = att.overall || 0;

  var oCls = getClass(oPct, minR);

  // Update sidebar and topbar

  var displayName = stu.name || usr.name || 'Student';

  var initials = displayName.split(' ').map(function(w){return w[0];}).join('').slice(0,2).toUpperCase();

  var avTop = document.getElementById('av-initials'); if (avTop) avTop.textContent = initials;

  var avSb  = document.getElementById('sb-av'); if (avSb) avSb.textContent = initials;
  loadStudentTimetable(true);

  var nameTop = document.getElementById('tb-name'); if (nameTop) nameTop.textContent = displayName;

  var nameSb  = document.getElementById('sb-name'); if (nameSb) nameSb.textContent = displayName;

  var regSb   = document.getElementById('sb-reg'); if (regSb) regSb.textContent = stu.regNo || '—';

  if (stu.isRep || (USER && USER.isRep)) {

    var navRep = document.getElementById('nav-rep-att');

    if (navRep) navRep.style.display = 'flex';

  }

  var mustChange = sessionStorage.getItem('eams_mustChangePw') === '1';

  var html = '';

  if (mustChange) {

    html += '<div class="must-change-banner" style="background:#fff3cd;border:1.5px solid #f59e0b;border-radius:14px;padding:14px 18px;margin-bottom:18px;display:flex;align-items:center;gap:12px;">'

      + '<span style="font-size:20px;"><re-icon icon="shield-lock"></re-icon></span>'

      + '<div style="flex:1;"><div style="font-size:13px;font-weight:700;color:#92400e;">Password Change Required</div><div style="font-size:11.5px;color:#b45309;margin-top:2px;">Your default password must be changed before proceeding.</div></div>'

      + '<button' + studentCall('triggerStudentForcePw') + ' style="padding:8px 16px;border-radius:10px;background:#f59e0b;border:none;color:#fff;font-size:12px;font-weight:700;cursor:pointer;font-family:Poppins,sans-serif;">Change Now <re-icon icon="arrow-right"></re-icon></button>'

      + '</div>';

  }

  html += '<div id="live-session-container"></div>';

  // Hero

  var badgeClass = oCls === 'ok' ? 'badge-ok' : oCls === 'warn' ? 'badge-warn' : 'badge-danger';

  var badgeText  = oCls === 'ok' ? '<re-icon icon="check-circle"></re-icon> On Track' : oCls === 'warn' ? '<re-icon icon="alert-triangle"></re-icon> Below Threshold' : '<re-icon icon="siren"></re-icon> Critical';

  var yearToDisplay = _ACTIVE_YEAR || _GLOBAL_ACAD.academicYear || stu.academicYear || '—';

  html += '<div class="hero">'

    + '<div class="hero-av">'+escapeHtml(initials)+'</div>'

    + '<div class="hero-info">'

    + '<div class="hero-greeting">Welcome back,</div>'

    + '<div class="hero-name">'+escapeHtml(displayName)+'</div>'

    + '<div style="font-size:11.5px;color:rgba(255,255,255,.7);margin-top:2px;">'+escapeHtml(stu.regNo||'—')+' &nbsp;·&nbsp; '+escapeHtml(stu.deptName||'—')+'</div>'

    + '<div class="hero-pills">'

    + '<span class="hero-pill"><re-icon icon="chalkboard"></re-icon> '+escapeHtml(stu.className||'—')+'</span>'

    + '<span class="hero-pill"><re-icon icon="calendar"></re-icon> '+escapeHtml(yearToDisplay)+'</span>'

    + (stu.isClassRep?'<span class="hero-pill"><re-icon icon="sparkles"></re-icon> Class Rep</span>':'')

    + '</div></div>'

    + '<div class="hero-right"><div class="hero-pct-wrap">'

    + '<div class="hero-pct"'+(att.totalClasses > 0 ? '>'+oPct+'%' : ' style="font-size:20px;">No classes yet')+'</div>'

    + '<div class="hero-pct-label">Overall Attendance</div>'

    + '<span class="hero-pct-badge '+badgeClass+'">'+badgeText+'</span>'

    + '</div></div></div>';

  // Stats

  var shortage = (typeof att.need === 'number' && att.need >= 0) ? att.need : calcShortage(att.totalPresent, att.totalClasses, minR);

  var canMiss = (typeof att.canMiss === 'number' && att.canMiss >= 0) ? att.canMiss : calcSafeToMiss(att.totalPresent, att.totalClasses, minR);

  var canMissDays = (typeof att.canMissDays === 'number' && att.canMissDays > 0) ? att.canMissDays : 0;

  var needDays = (typeof att.needDays === 'number' && att.needDays > 0) ? att.needDays : 0;

  var marginSub = shortage > 0

    ? ('To reach ' + minR + '%' + (needDays ? ' (~' + needDays + 'd)' : ''))

    : (att.totalClasses > 0 ? ('Safe buffer above ' + minR + '%' + (canMissDays ? ' (~' + canMissDays + 'd)' : '')) : ('Minimum ' + minR + '% required'));

  html += '<div class="stats-row">'

    + '<div class="stat-card"><div class="sc-icon"><re-icon icon="book-open"></re-icon></div><div class="sc-val">'+att.totalClasses+'</div><div class="sc-label">Total Classes</div><div class="sc-sub">Across all subjects</div></div>'

    + '<div class="stat-card"><div class="sc-icon"><re-icon icon="check-circle"></re-icon></div><div class="sc-val" style="color:var(--gK);">'+att.totalPresent+'</div><div class="sc-label">Present</div><div class="sc-sub">Classes attended</div></div>'

    + '<div class="stat-card"><div class="sc-icon"><re-icon icon="x-circle"></re-icon></div><div class="sc-val" style="color:#ef4444;">'+att.totalAbsent+'</div><div class="sc-label">Absent</div><div class="sc-sub">Classes missed</div></div>'

    + '<div class="stat-card"><div class="sc-icon">'+(shortage>0?'<re-icon icon="alert-triangle"></re-icon>':'<re-icon icon="flag"></re-icon>')+'</div><div class="sc-val" style="color:'+(shortage>0?'#f59e0b':'var(--gK)')+';">'+(shortage>0?shortage:(att.totalClasses>0?canMiss:'—'))+'</div><div class="sc-label">'+(shortage>0?'Classes Needed':(att.totalClasses>0?'Safe to Miss':'Requirement Met'))+'</div><div class="sc-sub">'+marginSub+'</div></div>'

    + '</div>';

  // Two-col: gauge + profile quick view

  var gaugeColor = oCls==='ok'?'var(--gK)':oCls==='warn'?'#b45309':'#dc2626';

  html += '<div class="two-col">';

  html += '<div class="card">'

    + '<div class="card-hd"><div class="card-title"><re-icon icon="grid"></re-icon> Attendance Overview</div></div>'

    + '<div class="card-body" style="display:flex;flex-direction:column;align-items:center;padding:20px;">'

    + '<div class="gauge-outer">'+buildGaugeSVG(oPct,oCls)

    + '<div class="gauge-center"><div class="gauge-pct-txt" style="color:'+gaugeColor+';">'+(att.totalClasses > 0 ? oPct+'%' : '—')+'</div><div class="gauge-lbl-txt">'+(att.totalClasses > 0 ? 'Overall' : 'No classes yet')+'</div></div></div>'

    + '<div style="margin-top:18px;width:100%;display:flex;flex-direction:column;gap:8px;">'

    + gaugeRow('Present',att.totalPresent,att.totalClasses,'var(--gK)')

    + gaugeRow('Absent',att.totalAbsent,att.totalClasses,'#ef4444')

    + '<div style="padding:10px 0 0;border-top:1px solid var(--brl);text-align:center;font-size:11.5px;color:var(--tmu);">Minimum required: <b style="color:'+gaugeColor+';">'+minR+'%</b>'

    + (shortage>0?' &nbsp;·&nbsp; Need <b style="color:#dc2626;">'+shortage+'</b> more classes':(att.totalClasses>0?' &nbsp;·&nbsp; Safe to miss <b style="color:var(--gK);">'+canMiss+'</b> '+(canMiss===1?'class':'classes'):' &nbsp;·&nbsp; <b style="color:var(--gK);">You are on track <re-icon icon="confetti"></re-icon></b>'))

    + '</div></div></div></div>';

  html += '<div class="card">'

    + '<div class="card-hd"><div class="card-title"><re-icon icon="user"></re-icon> Student Profile</div>'

    + '<button' + studentCall('showView', ['profile']) + ' style="font-size:11px;padding:4px 12px;border-radius:12px;border:1.5px solid var(--br);background:var(--gP);color:var(--tmu);cursor:pointer;font-family:Poppins,sans-serif;">View Full Profile <re-icon icon="arrow-right"></re-icon></button>'

    + '</div>'

    + '<div class="card-body"><div class="profile-grid">'

    + pRow('Register No.', stu.regNo || '—')

    + pRow('Department', stu.deptName||'—')

    + pRow('Class', stu.className||'—')

    + pRow('Year', stu.year||'—')

    + pRow('Course', stu.courseType||'—')

    + pRow('Branch', stu.branch||'—')

    + pRow('Academic Year', stu.academicYear||'—')

    + pRow('Email', stu.email||usr.email||'—')

    + pRow('Blood Group', stu.bloodGroup||'—')

    + pRow('Last Login', usr.lastLogin ? fmtDate(usr.lastLogin) : 'First login')

    + pRow('Class Rep', stu.isClassRep?'Yes <re-icon icon="sparkles"></re-icon>':'No')

    + '</div></div></div>';

  html += '</div>';

  // Subject table

  html += '<div class="card" style="margin-bottom:18px;">'

    + '<div class="card-hd"><div class="card-title"><re-icon icon="book-open"></re-icon> Subject-wise Attendance</div>'

    + '<span style="font-size:11px;color:var(--tdi);">Click a subject row to see details</span>'

    + '</div>'

    + '<div style="overflow-x:auto;">'

    + '<table class="tbl"><thead><tr>'

    + '<th>Subject</th><th>Teacher</th><th>Present</th><th>Absent</th><th>Total</th><th style="min-width:140px;">Attendance</th><th>Status</th>'

    + '</tr></thead><tbody id="sub-tbody"></tbody></table></div></div>';

  html += '<div class="card">'

    + '<div class="card-hd"><div class="card-title"><re-icon icon="calendar"></re-icon> Recent Attendance Log</div></div>'

    + '<div class="card-body">'

    + '<div class="tabs-row" id="sub-tabs"></div>'

    + '<div id="sub-cal"></div>'

    + '</div></div>';

  var mainEl = document.getElementById('main-content');

  if (mainEl) mainEl.innerHTML = html;

  renderSubjectTableInto('sub-tbody', 'sub-detail-', att.subjects, minR);

  renderSubjectTabsInto('sub-tabs', 'sub-cal', att.subjects);

}

function gaugeRow(label, val, total, color) {

  var pct = total > 0 ? Math.round(val/total*100) : 0;

  return '<div style="display:flex;align-items:center;gap:8px;font-size:12px;">'

    + '<span style="width:10px;height:10px;border-radius:50%;background:'+color+';flex-shrink:0;display:inline-block;"></span>'

    + '<span style="color:var(--tmu);flex:1;">'+label+'</span>'

    + '<span style="font-weight:700;color:'+color+';">'+val+'</span>'

    + '<span style="color:var(--tdi);font-size:10px;">('+pct+'%)</span>'

    + '</div>';

}

function pRow(label, val) {

  return '<div class="prow"><div class="plabel">'+label+'</div><div class="pval">'+val+'</div></div>';

}

function renderSubjectTableInto(tbodyId, detailPrefix, subjects, minR) {

  var tbody = document.getElementById(tbodyId);

  if (!tbody) return;

  if (!subjects || !subjects.length) {

    tbody.innerHTML = '<tr><td colspan="7"><div class="empty-state"><span class="ei"><re-icon icon="inbox"></re-icon></span><p>No attendance data found yet.</p></div></td></tr>';

    return;

  }

  var html = '';

  subjects.forEach(function(s, idx) {

    var cls = getClass(s.percentage, minR);

    var shortage = calcShortage(s.present, s.total, minR);

    var subCanMiss = calcSafeToMiss(s.present, s.total, minR);

    var statusHtml = shortage > 0

      ? '<span class="shortage-badge">Need '+shortage+' more</span>'

      : (s.total > 0 && subCanMiss > 0

          ? '<span class="ok-badge" title="Can safely miss up to '+subCanMiss+' '+(subCanMiss===1?'class':'classes')+' and stay at or above '+minR+'%"><re-icon icon="check-circle"></re-icon> On Track · Safe '+subCanMiss+'</span>'

          : '<span class="ok-badge"><re-icon icon="check-circle"></re-icon> On Track</span>');

    var detailId = detailPrefix + idx;

    html += '<tr style="cursor:pointer;"' + studentCall('toggleNamedDetail', [detailId]) + '>'

      + '<td class="b"><re-icon icon="book-open"></re-icon> '+(s.subjectName||'—')+'</td>'

      + '<td>'+(s.teacherName||'—')+'</td>'

      + '<td style="color:var(--gK);font-weight:600;">'+s.present+'</td>'

      + '<td style="color:#ef4444;font-weight:600;">'+s.absent+'</td>'

      + '<td>'+s.total+'</td>'

      + '<td><div class="prog-wrap prog-'+cls+'"><div class="prog-bar"><div class="prog-fill" style="width:'+s.percentage+'%;"></div></div><div class="prog-pct">'+s.percentage+'%</div></div></td>'

      + '<td>'+statusHtml+'</td>'

      + '</tr>'

      + '<tr><td colspan="7" style="padding:0;"><div class="sub-detail-row" id="' + detailId + '">'

      + renderDateChips(s.dates)

      + '</div></td></tr>';

  });

  tbody.innerHTML = html;

}

function renderDateChips(dates) {

  if (!dates || !dates.length) return '<div style="font-size:12px;color:var(--tdi);padding:4px;">No records yet.</div>';

  var chips = dates.slice().reverse().map(function(d) {

    var safeCls = String(d.status || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return '<span class="att-chip '+safeCls+'">'+escapeHtml(d.date)+' '+(d.status==='present'?'<re-icon icon="check-circle"></re-icon>':'<re-icon icon="x-circle"></re-icon>')+'</span>';

  }).join('');

  return '<div style="display:flex;flex-wrap:wrap;gap:2px;">'+chips+'</div>';

}

function toggleNamedDetail(detailId) {

  var el = document.getElementById(detailId);

  if (!el) return;

  if (el.classList.contains('open')) {

    el.classList.remove('open');

  } else {

    document.querySelectorAll('.sub-detail-row.open').forEach(function(e){ e.classList.remove('open'); });

    el.classList.add('open');

  }

}

function renderSubjectTabsInto(tabsId, calId, subjects) {

  var tabsEl = document.getElementById(tabsId);

  var calEl  = document.getElementById(calId);

  if (!tabsEl || !calEl) return;

  if (!subjects || !subjects.length) {

    tabsEl.innerHTML = '';

    calEl.innerHTML = '<div class="empty-state"><span class="ei"><re-icon icon="inbox"></re-icon></span><p>No subjects found.</p></div>';

    return;

  }

  var tabsHtml = subjects.map(function(s, idx) {

    return '<button class="tab-btn' + (idx===0 ? ' act' : '') + '"' + studentCall('switchSubjectCal', [calId, idx]) + '>' + (s.subjectName||'Subject '+(idx+1)) + '</button>';

  }).join('');

  tabsEl.innerHTML = tabsHtml;

  renderCalendarInto(calId, subjects[0]);

}

function switchSubjectCalInTarget(calId, idx, btn) {

  if (btn && btn.parentNode) {

    btn.parentNode.querySelectorAll('.tab-btn').forEach(function(b){ b.classList.remove('act'); });

    btn.classList.add('act');

  }

  if (_data && _data.attendance && _data.attendance.subjects) {

    renderCalendarInto(calId, _data.attendance.subjects[idx]);

  }

}

function renderCalendarInto(calId, subject) {

  var calEl = document.getElementById(calId);

  if (!calEl) return;

  var dates = subject ? subject.dates : [];

  if (!dates || !dates.length) {

    calEl.innerHTML = '<div class="empty-state"><span class="ei"><re-icon icon="calendar"></re-icon></span><p>No attendance records for this subject yet.</p></div>';

    return;

  }

  var map = {};

  dates.forEach(function(d) { map[d.date] = d.status; });

  var _tParts = todayIST().split('-').map(Number);

  var today = new Date(_tParts[0], _tParts[1] - 1, _tParts[2]);

  var calStart = new Date(today);

  calStart.setDate(today.getDate() - today.getDay() - 28);

  var html = '<div style="font-size:12px;font-weight:600;color:var(--tmu);margin-bottom:10px;">Last 5 weeks — ' + (subject ? subject.subjectName : '') + '</div>';

  html += '<div class="cal-grid">';

  ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].forEach(function(d) { html += '<div class="cal-day-hdr">'+d+'</div>'; });

  for (var i = 0; i < 35; i++) {

    var d = new Date(calStart); d.setDate(calStart.getDate()+i);

    var iso = todayIST(d);

    var status = map[iso];

    var cls = 'empty';

    if (status === 'present') cls = 'present';

    else if (status === 'absent') cls = 'absent';

    var isToday = iso === todayIST();

    html += '<div class="cal-day '+cls+(isToday?' today':'')+'" title="'+iso+(status?' — '+status:'')+'">'

      + (status?(status==='present'?'<re-icon icon="check-circle"></re-icon>':'<re-icon icon="x-circle"></re-icon>'):'<span style="opacity:.4;">'+d.getDate()+'</span>')

      + '</div>';

  }

  html += '</div>';

  html += '<div style="display:flex;gap:14px;margin-top:10px;flex-wrap:wrap;">'

    + '<div style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--tmu);"><div style="width:14px;height:14px;border-radius:4px;background:rgba(76,175,80,.15);"></div>Present</div>'

    + '<div style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--tmu);"><div style="width:14px;height:14px;border-radius:4px;background:rgba(239,68,68,.1);"></div>Absent</div>'

    + '<div style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--tmu);"><div style="width:14px;height:14px;border-radius:4px;background:#e5e7eb;"></div>No class</div>'

    + '</div>';

  calEl.innerHTML = html;

}

// ══════════════════════════════════════════════════════════════════════

// DEDICATED ATTENDANCE PAGE

// ══════════════════════════════════════════════════════════════════════

function renderAttendancePage(d) {

  var cont = document.getElementById('attendance-content');

  if (!cont) return;

  if (!d) {

    cont.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.page(3, 4) : '<div class="loading-screen"><div class="spinner"></div><div style="font-size:13px;color:var(--tmu);">Loading attendance details…</div></div>';

    return;

  }

  var stu = d.student || {};

  var att = d.attendance || { subjects: [], totalPresent: 0, totalAbsent: 0, totalClasses: 0, overall: 0, minRequired: 75 };

  var minR = att.minRequired || 75;

  var oPct = att.overall || 0;

  var oCls = getClass(oPct, minR);

  var shortage = calcShortage(att.totalPresent, att.totalClasses, minR);

  var html = '';

  // Hero

  html += '<div class="att-hero">'

    + '<div>'

    + '<div class="att-hero-title"><re-icon icon="grid"></re-icon> Attendance Analytics</div>'

    + '<div class="att-hero-sub">' + escapeHtml(stu.name || 'Student') + ' &nbsp;·&nbsp; ' + escapeHtml(stu.regNo || '—') + ' &nbsp;·&nbsp; ' + escapeHtml(stu.deptName || '—') + '</div>'

    + '</div>'

    + '<div style="display:flex;align-items:center;gap:14px;">'

    + '<div style="text-align:right;"><div style="font-size:10.5px;opacity:.8;text-transform:uppercase;letter-spacing:.5px;">Overall Attendance</div><div style="font-size:32px;font-weight:800;line-height:1.1;">' + (att.totalClasses > 0 ? oPct + '%' : 'No classes yet') + '</div></div>'

    + '<div class="att-hero-badge">' + (oPct >= minR ? '<re-icon icon="flag"></re-icon>' : '<re-icon icon="alert-triangle"></re-icon>') + '</div>'

    + '</div>'

    + '</div>';

  // Stats Row

  html += '<div class="stats-row" style="margin-bottom:20px;">'

    + '<div class="stat-card"><div class="sc-icon"><re-icon icon="book-open"></re-icon></div><div class="sc-val">' + att.totalClasses + '</div><div class="sc-label">Total Classes</div><div class="sc-sub">Across all enrolled subjects</div></div>'

    + '<div class="stat-card"><div class="sc-icon"><re-icon icon="check-circle"></re-icon></div><div class="sc-val" style="color:var(--gK);">' + att.totalPresent + '</div><div class="sc-label">Present</div><div class="sc-sub">Classes attended</div></div>'

    + '<div class="stat-card"><div class="sc-icon"><re-icon icon="x-circle"></re-icon></div><div class="sc-val" style="color:#ef4444;">' + att.totalAbsent + '</div><div class="sc-label">Absent</div><div class="sc-sub">Classes missed</div></div>'

    + '<div class="stat-card"><div class="sc-icon">' + (shortage > 0 ? '<re-icon icon="alert-triangle"></re-icon>' : '<re-icon icon="confetti"></re-icon>') + '</div><div class="sc-val" style="color:' + (shortage > 0 ? '#dc2626' : 'var(--gK)') + ';">' + (shortage > 0 ? shortage : '—') + '</div><div class="sc-label">' + (shortage > 0 ? 'Classes Needed' : 'Requirement Met') + '</div><div class="sc-sub">Minimum threshold: ' + minR + '%</div></div>'

    + '</div>';

  // Subject Cards Grid

  html += '<div style="font-size:14px;font-weight:700;color:var(--td);margin-bottom:12px;display:flex;align-items:center;justify-content:space-between;">'

    + '<span><re-icon icon="book-open"></re-icon> Subject-wise Performance</span>'

    + '<span style="font-size:11px;color:var(--tmu);font-weight:500;">' + (att.subjects ? att.subjects.length : 0) + ' subjects</span>'

    + '</div>';

  if (!att.subjects || !att.subjects.length) {

    html += '<div class="card" style="margin-bottom:20px;"><div class="empty-state"><span class="ei"><re-icon icon="inbox"></re-icon></span><p>No subjects or attendance data found yet.</p></div></div>';

  } else {

    html += '<div class="att-cards-grid">';

    att.subjects.forEach(function(s, idx) {

      var cls = getClass(s.percentage, minR);

      var subShortage = calcShortage(s.present, s.total, minR);

      var pillCls = cls === 'ok' ? 'ok' : cls === 'warn' ? 'warn' : 'danger';

      html += '<div class="att-card">'

        + '<div class="att-card-hd">'

        + '<div><div class="att-sub-name"><re-icon icon="book-open"></re-icon> ' + (s.subjectName || '—') + '</div><div class="att-teacher-name"><re-icon icon="teacher"></re-icon> ' + (s.teacherName || 'Faculty') + '</div></div>'

        + '<div class="att-pct-pill ' + pillCls + '">' + s.percentage + '%</div>'

        + '</div>'

        + '<div class="prog-wrap prog-' + cls + '" style="margin:10px 0;"><div class="prog-bar"><div class="prog-fill" style="width:' + s.percentage + '%;"></div></div></div>'

        + '<div class="att-stats-mini">'

        + '<span>Attended: <b style="color:var(--gK);">' + s.present + '</b> / ' + s.total + '</span>'

        + '<span style="margin-left:auto;">' + (subShortage > 0 ? '<b style="color:#dc2626;">Need ' + subShortage + ' more</b>' : '<b style="color:var(--gK);">Eligible <re-icon icon="check-circle"></re-icon></b>') + '</span>'

        + '</div>'

        + '</div>';

    });

    html += '</div>';

  }

  // Detailed Table

  html += '<div class="card" style="margin-bottom:20px;">'

    + '<div class="card-hd"><div class="card-title"><re-icon icon="clipboard-list"></re-icon> Subject Attendance Table</div><span style="font-size:11px;color:var(--tdi);">Click a subject row to view session dates</span></div>'

    + '<div style="overflow-x:auto;">'

    + '<table class="tbl"><thead><tr>'

    + '<th>Subject</th><th>Teacher</th><th>Present</th><th>Absent</th><th>Total</th><th style="min-width:140px;">Attendance</th><th>Status</th>'

    + '</tr></thead><tbody id="att-tbl-tbody"></tbody></table></div></div>';

  // Calendar

  html += '<div class="card">'

    + '<div class="card-hd"><div class="card-title"><re-icon icon="calendar"></re-icon> Recent Attendance Log</div></div>'

    + '<div class="card-body">'

    + '<div class="tabs-row" id="att-cal-tabs"></div>'

    + '<div id="att-cal-grid"></div>'

    + '</div></div>';

  cont.innerHTML = html;

  renderSubjectTableInto('att-tbl-tbody', 'att-sub-detail-', att.subjects, minR);

  renderSubjectTabsInto('att-cal-tabs', 'att-cal-grid', att.subjects);

}

// ══════════════════════════════════════════════════════════════════════

// MY PROFILE PAGE

// ══════════════════════════════════════════════════════════════════════

var _profileRendered = false;

function renderProfilePage(d) {

  // Prevent double-rendering with same data (still allow re-render after edits)

  var stu = d.student;

  var usr = d.user;

  var att = d.attendance;

  var cleanName = (stu.name || '').trim();

  var initials = cleanName.split(' ').map(function(w){return w[0];}).join('').slice(0,2).toUpperCase();

  // Split name into parts cleanly

  var firstName  = stu.firstName || '';

  var lastName   = stu.lastName  || '';

  if (!firstName && cleanName) {

    var parts = cleanName.split(/\s+/).filter(Boolean);

    if (parts.length === 1) { firstName = parts[0]; lastName = ''; }

    else if (parts.length === 2) {

      if (/^[A-Za-z]{1,2}$/.test(parts[0]) && !/^[A-Za-z]{1,2}$/.test(parts[1])) {

        firstName = parts[1]; lastName = parts[0];

      } else {

        firstName = parts[0]; lastName = parts[1];

      }

    } else {

      var lastPart = parts[parts.length - 1];

      var secondLastPart = parts[parts.length - 2];

      if (/^[A-Za-z]{1,2}$/.test(lastPart) && /^[A-Za-z]{1,2}$/.test(secondLastPart)) {

        firstName = parts.slice(0, -2).join(' ');

        lastName = parts.slice(-2).join(' ');

      } else if (/^[A-Za-z]{1,2}$/.test(lastPart)) {

        firstName = parts.slice(0, -1).join(' ');

        lastName = lastPart;

      } else if (/^[A-Za-z]{1,2}$/.test(parts[0])) {

        firstName = parts.slice(1).join(' ');

        lastName = parts[0];

      } else {

        firstName = parts.slice(0, -1).join(' ');

        lastName = lastPart;

      }

    }

  }

  var attObj = att || {};
  // One card per semester once the batch has terms, the running one first; the four year cards until then
  var semesters = Array.isArray(attObj.semesters) ? attObj.semesters : [];
  var academicYears = semesters.length ? [] : Array.isArray(attObj.academicYears) ? attObj.academicYears : [];
  var minReq = typeof attObj.minRequired === 'number' ? attObj.minRequired : (_GLOBAL_ACAD.minAttendance || 75);
  var recordedYears = academicYears.filter(function(y) { return y && y.finalPct !== null && y.finalPct !== undefined; });
  var cumulativePct = recordedYears.length > 0
    ? Math.round((recordedYears.reduce(function(sum, y) { return sum + Number(y.finalPct || 0); }, 0) / recordedYears.length) * 10) / 10
    : (attObj.totalClasses > 0 ? attObj.overall : null);

  var html = '';

  // ── PROFILE HERO
  var heroOverallText = attObj.totalClasses > 0 ? (String(attObj.overall) + '%') : (cumulativePct !== null ? (String(cumulativePct) + '%') : 'No classes yet');
  var heroEligible = attObj.totalClasses > 0 ? (attObj.overall >= minReq) : (cumulativePct !== null ? (cumulativePct >= minReq) : null);

  html += '<div class="prof-hero">'
    + '<div class="prof-hero-main">'
    + '<div class="prof-hero-av">'+escapeHtml(initials)+'</div>'
    + '<div class="prof-hero-info">'
    + '<div class="prof-hero-name">'+escapeHtml(cleanName)+'</div>'
    + '<div class="prof-hero-reg">'+escapeHtml(stu.regNo)+' &nbsp;·&nbsp; '+escapeHtml(stu.deptName||'—')+'</div>'
    + '<div class="prof-hero-tags">'
    + '<span class="prof-hero-tag"><re-icon icon="chalkboard"></re-icon> '+escapeHtml(stu.className||'—')+'</span>'
    + '<span class="prof-hero-tag"><re-icon icon="calendar"></re-icon> '+escapeHtml(stu.batch || stu.academicYear || '—')+'</span>'
    + '<span class="prof-hero-tag"><re-icon icon="book-open"></re-icon> '+escapeHtml(stu.courseType||'—')+'</span>'
    + (stu.isClassRep?'<span class="prof-hero-tag rep"><re-icon icon="sparkles"></re-icon> Class Representative</span>':'')
    + '</div></div></div>'
    + '<div class="prof-hero-stats">'
    + '<div class="prof-hstat"><span class="prof-hstat-lbl">Current Overall</span><b class="prof-hstat-val">'+escapeHtml(heroOverallText)+'</b></div>'
    + '<div class="prof-hstat"><span class="prof-hstat-lbl">Standing</span><b class="prof-hstat-val">'+(heroEligible === null ? 'No Classes' : (heroEligible ? 'Eligible (≥ '+escapeHtml(String(minReq))+'%)' : 'Below '+escapeHtml(String(minReq))+'%'))+'</b></div>'
    + '<div class="prof-hstat"><span class="prof-hstat-lbl">Total Logins</span><b class="prof-hstat-val">'+escapeHtml(String((usr && usr.loginCount) || 0))+'</b></div>'
    + '</div>'
    + '</div>';

  // ── FOUR ACADEMIC YEARS OVERALL FINAL ATTENDANCE
  if (academicYears.length === 0 && !semesters.length) {
    academicYears = [1, 2, 3, 4].map(function(idx) {
      var romans = ['I', 'II', 'III', 'IV'];
      var sems = ['Sem I & II', 'Sem III & IV', 'Sem V & VI', 'Sem VII & VIII'];
      return { yearIndex: idx, roman: romans[idx - 1], label: 'Year ' + romans[idx - 1], academicYear: '', semLabel: sems[idx - 1], held: 0, present: 0, finalPct: null, eligible: null, status: idx === 1 ? 'in_progress' : 'upcoming', isCurrent: idx === 1 };
    });
  }

  html += '<div class="prof-section stu-years-section">'
    + '<div class="prof-section-hd">'
    + '<div class="prof-section-title"><span class="prof-sec-ico"><re-icon icon="graduation-cap" size="16"></re-icon></span><span>'+(semesters.length ? 'Attendance by semester' : 'Academic Years · Overall Final Attendance')+'</span></div>'
    + '<div class="stu-years-meta">'
    + '<span class="stu-meta-pill">Min Required: '+escapeHtml(String(minReq))+'%</span>'
    + (cumulativePct !== null ? '<span class="stu-meta-pill is-accent">Cumulative Avg: '+escapeHtml(String(cumulativePct))+'%</span>' : '')
    + '</div></div>'
    + '<div class="prof-section-body">'
    + '<div class="stu-years-grid">';

  semesters.forEach(function(s) { html += semesterCardHtml(s); });
  academicYears.forEach(function(yr) {
    var hasPct = yr.finalPct !== null && yr.finalPct !== undefined;
    var pctNum = hasPct ? Number(yr.finalPct) : 0;
    var barWidth = hasPct ? Math.min(100, Math.max(0, pctNum)) : 0;
    var toneClass = 'is-muted';
    if (hasPct) {
      toneClass = pctNum >= minReq ? 'is-eligible' : 'is-low';
    } else if (yr.status === 'upcoming') {
      toneClass = 'is-upcoming';
    }
    var cardClass = 'stu-year-card ' + toneClass + (yr.isCurrent ? ' is-current' : '');

    var statusLabel = 'No Records';
    if (yr.status === 'lateral_exempt') statusLabel = 'Lateral Entry';
    else if (yr.status === 'upcoming') statusLabel = 'Upcoming';
    else if (yr.status === 'in_progress') statusLabel = yr.isCurrent ? 'Current Year' : 'In Progress';
    else if (yr.status === 'eligible') statusLabel = 'Final · Eligible';
    else if (yr.status === 'below_threshold') statusLabel = 'Final · Low';

    var subLine = yr.held > 0
      ? (escapeHtml(String(yr.present)) + ' / ' + escapeHtml(String(yr.held)) + ' periods attended')
      : (yr.status === 'upcoming' ? 'Starts in upcoming academic year' : (yr.status === 'lateral_exempt' ? 'Joined in Year II' : 'No classes recorded yet'));

    html += '<div class="'+cardClass+'">'
      + '<div class="stu-yr-top">'
      + '<div class="stu-yr-title">'+escapeHtml(yr.label || ('Year ' + yr.roman))+'</div>'
      + '<span class="stu-yr-badge">'+escapeHtml(statusLabel)+'</span>'
      + '</div>'
      + '<div class="stu-yr-sub">'+escapeHtml(yr.semLabel || '')+(yr.academicYear ? (' · ' + escapeHtml(yr.academicYear)) : '')+'</div>'
      + '<div class="stu-yr-pct">'+(hasPct ? (escapeHtml(String(yr.finalPct)) + '%') : '—')+'</div>'
      + '<div class="stu-yr-bar"><div class="stu-yr-fill" style="width:'+barWidth+'%;"></div></div>'
      + '<div class="stu-yr-foot">'+subLine
      + (yr.adjustmentDelta ? (' <span class="stu-yr-adj">('+(yr.adjustmentDelta > 0 ? '+' : '')+escapeHtml(String(yr.adjustmentDelta))+'% adj)</span>') : '')
      + '</div>'
      + '</div>';
  });

  html += '</div></div></div>';

  // ── SECTION 1: PROFILE INFO
  html += '<div class="prof-section" id="prof-info-section">'
    + '<div class="prof-section-hd">'
    + '<div class="prof-section-title"><span class="prof-sec-ico"><re-icon icon="personalcard" size="16"></re-icon></span><span>Profile Information</span></div>'
    + '</div>'
    + '<div class="prof-section-body">'
    + '<div class="prof-subhead">Identity</div>'
    + '<div class="fields-grid" style="margin-bottom:18px;">'
    + profFieldReadonly('Full Name', cleanName || '—')
    + profFieldReadonly('First Name', firstName || '—')
    + profFieldReadonly('Last Name', lastName || '—')
    + '</div>'
    + '<div class="prof-subhead">Academic Details</div>'
    + '<div class="fields-grid" style="margin-bottom:18px;">'
    + profFieldReadonly('Register No.', stu.regNo || '—')
    + profFieldReadonly('Class', stu.className || '—')
    + profFieldReadonly('Branch', stu.branch || '—')
    + profFieldReadonly('Course', stu.courseType || '—')
    + profFieldReadonly('Department', stu.deptName || '—')
    + profFieldReadonly('Current Year', stu.year || '—')
    + profFieldReadonly('Batch / Academic Year', stu.batch || stu.academicYear || '—')
    + profFieldReadonly('Admission Type', stu.admissionType || 'Regular')
    + '</div>'
    + '<div class="prof-subhead">Contact &amp; Account</div>'
    + '<div class="fields-grid" style="margin-bottom:18px;">'
    + profFieldReadonly('Email', stu.email || usr.email || '—')
    + profFieldReadonly('Username', usr.username || '—')
    + profFieldReadonly('Password', '••••••••')
    + '</div>'
    + '<div class="prof-subhead">Status &amp; Roles</div>'
    + '<div class="fields-grid">'
    + profFieldBadge('Class Representative', stu.isClassRep ? 'Yes' : 'No', stu.isClassRep ? 'fb-yes' : 'fb-no', '<re-icon icon="sparkles"></re-icon>')
    + profFieldReadonly('Residency', stu.residency === 'hostel' ? 'Hostel Resident' : 'Day Scholar')
    + '</div>'
    + '</div></div>';

  // ── SECTION 2 & 3: LOGIN ACTIVITY + SESSION INFO (2-COLUMN BENTO)
  var firstAccess = getFirstAccessTime(usr);
  var firstDays   = daysSince(firstAccess);
  var currentTime = new Date().toISOString();
  var currentSub  = 'Session started: ' + fmtDateTime(sessionStorage.getItem('eams_session_start') || currentTime);
  var sessionStart = sessionStorage.getItem('eams_session_start') || new Date().toISOString();
  if (!sessionStorage.getItem('eams_session_start')) {
    sessionStorage.setItem('eams_session_start', sessionStart);
  }

  html += '<div class="prof-bento">'
    + '<div class="prof-section">'
    + '<div class="prof-section-hd">'
    + '<div class="prof-section-title"><span class="prof-sec-ico"><re-icon icon="lock" size="16"></re-icon></span><span>Login Activity</span></div>'
    + '</div>'
    + '<div class="prof-section-body">'
    + '<div class="activity-header">'
    + '<div class="act-stat"><div class="act-stat-label">First Access to Site</div>'
    + '<div class="act-stat-val">'+fmtDateTime(firstAccess)+'</div>'
    + '<div class="act-stat-sub">('+escapeHtml(String(firstDays))+')</div></div>'
    + '<div class="act-stat"><div class="act-stat-label">Current Time</div>'
    + '<div class="act-stat-val">'+fmtDateTime(currentTime)+'</div>'
    + '<div class="act-stat-sub">'+escapeHtml(currentSub)+'</div></div>'
    + '</div>'
    + '<div class="act-btns">'
    + '<button class="btn-out"' + studentCall('openLoginActivity') + ' style="font-size:12px;padding:8px 14px;"><re-icon icon="clipboard-list"></re-icon> Recent sign-ins</button>'
    + '<button class="btn-danger"' + studentCall('logoutAllDevices') + ' style="font-size:12px;padding:8px 14px;"><re-icon icon="log-out" size="13"></re-icon> Logout All Devices</button>'
    + '</div>'
    + '</div></div>'

    + '<div class="prof-section">'
    + '<div class="prof-section-hd">'
    + '<div class="prof-section-title"><span class="prof-sec-ico"><re-icon icon="radio" size="16"></re-icon></span><span>Current Session Info</span></div>'
    + '<span id="session-live-badge" style="display:inline-flex;align-items:center;gap:5px;font-size:10.5px;font-weight:700;padding:3px 10px;border-radius:10px;background:rgba(76,175,80,.12);color:var(--gK);">'
    + '<span class="act-dot"></span> Active</span>'
    + '</div>'
    + '<div class="prof-section-body">'
    + '<div class="session-grid">'
    + '<div class="sess-item"><div class="sess-label">Session Duration</div><div class="sess-val live" id="session-timer">Calculating…</div><div class="sess-sub">Time since login</div></div>'
    + '<div class="sess-item"><div class="sess-label">Session Started</div><div class="sess-val">'+fmtDateTime(sessionStart)+'</div><div class="sess-sub">This session began at this time</div></div>'
    + '<div class="sess-item"><div class="sess-label">Device Type</div><div class="sess-val">'+getDeviceType()+'</div><div class="sess-sub">Browser: '+escapeHtml(getBrowserName())+'</div></div>'
    + '<div class="sess-item"><div class="sess-label">Token Expiry</div><div class="sess-val" id="token-expiry">—</div><div class="sess-sub">Automatic session timeout</div></div>'
    + '</div>'
    + '</div></div>'
    + '</div>';

  // ── SECTION 4: CHANGE PASSWORD
  html += '<div class="prof-section">'
    + '<div class="prof-section-hd">'
    + '<div class="prof-section-title"><span class="prof-sec-ico"><re-icon icon="shield-lock" size="16"></re-icon></span><span>Security &amp; Change Password</span></div>'
    + '</div>'
    + '<div class="prof-section-body">'
    + '<div id="prof-pw-err" class="err-msg"></div>'
    + '<div class="chpw-grid">'
    + '<div class="fg" style="margin-bottom:0;">'
    + '<label class="fl">Current Password</label>'
    + '<div class="pw-wrap"><input type="password" class="fc2" id="prof-pw-old" placeholder="Current password"><button type="button" class="pw-eye" aria-label="Show current password"' + studentCall('togglePw', ['prof-pw-old']) + '><re-icon icon="eye"></re-icon></button></div>'
    + '</div>'
    + '<div class="fg" style="margin-bottom:0;">'
    + '<label class="fl">New Password</label>'
    + '<div class="pw-wrap"><input type="password" class="fc2" id="prof-pw-new" placeholder="Min. 6 characters"' + studentCall('updateStrength', ['prof-pw-strength'], 'input') + '><button type="button" class="pw-eye" aria-label="Show new password"' + studentCall('togglePw', ['prof-pw-new']) + '><re-icon icon="eye"></re-icon></button></div>'
    + '<div class="strength-bar"><div class="strength-fill" id="prof-pw-strength" style="width:0%;"></div></div>'
    + '</div>'
    + '<div class="fg" style="margin-bottom:0;">'
    + '<label class="fl">Confirm New Password</label>'
    + '<div class="pw-wrap"><input type="password" class="fc2" id="prof-pw-confirm" placeholder="Repeat new password"><button type="button" class="pw-eye" aria-label="Show confirm password"' + studentCall('togglePw', ['prof-pw-confirm']) + '><re-icon icon="eye"></re-icon></button></div>'
    + '</div>'
    + '</div>'
    + '<div style="margin-top:16px;">'
    + '<button class="btn-pri"' + studentCall('doChangePwInline') + ' style="padding:10px 28px;">Update Password</button>'
    + '<button type="button" class="fp-link"' + studentCall('openForgotPw') + ' style="margin-left:16px;">Forgot your current password?</button>'
    + '</div>'
    + '</div></div>';

  function isStudentTrustHidden() {
    if (window.Guard && typeof window.Guard.isPageHidden === 'function' && window.Guard.isPageHidden('pageTrust')) return true;
    var pages = window._pubSettings && window._pubSettings.pages;
    return Boolean(pages && (pages.pageTrust === false || String(pages.pageTrust || '').toLowerCase() === 'hidden'));
  }

  // ── SECTION 5: TRUST & DEVICES

  if (!isStudentTrustHidden()) {

  var tData = window._studentTrustData || null;

  var tScore = tData ? tData.score : 100;

  var tBand = tData ? (tData.band || 'normal').toUpperCase() : 'NORMAL';

  var tLocked = tData ? tData.isLocked : false;

  var tUntil = tData && tData.lockedUntil ? new Date(tData.lockedUntil).toLocaleDateString() : '';

  var tLockReason = tData ? (tData.lockReason || '') : '';

  var tDev = tData && tData.deviceInfo ? tData.deviceInfo : null;

  var bandBadgeColor = tBand === 'NORMAL' ? '#166534' : (tBand === 'MONITOR' ? '#92400e' : '#991b1b');

  var bandBadgeBg = tBand === 'NORMAL' ? '#dcfce7' : (tBand === 'MONITOR' ? '#fef3c7' : '#fee2e2');

  html += '<div class="prof-section">'

    + '<div class="prof-section-hd">'

    + '<div class="prof-section-title"><span class="prof-sec-ico"><re-icon icon="shield" size="16"></re-icon></span><span>Trust Score &amp; Registered Device</span></div>'

    + '</div>'

    + '<div class="prof-section-body">'

    + '<div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:18px;">'

    + '<div style="flex:1;min-width:200px;background:#f8fafc;border:1px solid var(--br);border-radius:12px;padding:14px;">'

    + '<div style="font-size:11.5px;color:var(--tmu);font-weight:600;text-transform:uppercase;">Trust Score</div>'

    + '<div style="font-size:26px;font-weight:800;color:var(--td);margin:4px 0;">' + tScore + ' <span style="font-size:12px;font-weight:700;background:' + bandBadgeBg + ';color:' + bandBadgeColor + ';padding:2px 8px;border-radius:6px;">' + tBand + '</span></div>'

    + '<div style="font-size:11.5px;color:var(--tdi);">' + (tLocked ? ('<span style="color:#ef4444;font-weight:700;">Locked until ' + tUntil + '</span> · ' + escapeHtml(tLockReason)) : 'Self-attendance active') + '</div>'

    + '</div>'

    + '<div style="flex:1;min-width:200px;background:#f8fafc;border:1px solid var(--br);border-radius:12px;padding:14px;">'

    + '<div style="font-size:11.5px;color:var(--tmu);font-weight:600;text-transform:uppercase;">Registered Phone</div>'

    + (tDev ? ('<div style="font-size:14px;font-weight:700;color:var(--td);margin:6px 0;">' + escapeHtml(tDev.model || tDev.os || 'Verified Device') + ' <span style="font-size:11px;color:#16a34a;font-weight:700;">✓ Trusted</span></div><div style="font-size:11px;color:var(--tmu);">' + escapeHtml(tDev.browser || 'Browser') + ' · ' + escapeHtml(tDev.os || '') + '</div><div style="margin-top:8px;"><button class="btn-sm btn-out" style="font-size:11px;padding:3px 10px;"' + studentCall('openReplacementModal') + '><re-icon icon="refresh" size="12"></re-icon> Request Replacement</button></div>') : '<div style="font-size:13px;color:#d97706;font-weight:700;margin:6px 0;">⚠ No Phone Registered</div><div style="font-size:11px;color:var(--tmu);">Visit your Class Advisor during a registration window to register your phone.</div><div style="margin-top:8px;"><button class="btn-sm btn-out" style="font-size:11px;padding:3px 10px;"' + studentCall('openReplacementModal') + '><re-icon icon="refresh" size="12"></re-icon> Request Device Replacement</button></div>')

    + '</div>'

    + '</div>';

  if (tData && Array.isArray(tData.history) && tData.history.length > 0) {

    html += '<div style="font-size:13px;font-weight:700;color:var(--td);margin-bottom:8px;">Trust Ledger History</div>'

      + '<div style="overflow-x:auto;"><table class="tbl" style="width:100%;font-size:11.5px;"><thead><tr><th>Date</th><th>Type</th><th>Δ Points</th><th>Score</th><th>Reason</th></tr></thead><tbody>';



    tData.history.forEach(function(h) {

      var dColor = h.delta > 0 ? '#16a34a' : (h.delta < 0 ? '#dc2626' : '#64748b');

      var dTxt = h.delta > 0 ? ('+' + h.delta) : h.delta;




      html += '<tr>'

        + '<td style="color:#64748b;">' + new Date(h.at).toLocaleDateString() + '</td>'

        + '<td style="font-weight:600;">' + escapeHtml(h.type) + '</td>'

        + '<td style="font-weight:800;color:' + dColor + ';">' + dTxt + '</td>'

        + '<td>' + h.before + ' → <b>' + h.after + '</b></td>'

        + '<td style="color:#475569;">' + escapeHtml(h.reason || '—') + '</td>'


        + '</tr>';

    });

    html += '</tbody></table></div>';

    html += '<div style="font-size:11.5px;color:var(--tmu);margin-top:8px;">Think a penalty is wrong? Ask your class advisor to raise a dispute for you.</div>';

  }

  html += '</div></div>';

  }

  document.getElementById('profile-content').innerHTML = html;

  // Start session timer

  startSessionTimer(sessionStart);

  // Parse token for expiry

  updateTokenExpiry();

}

// ── Student Device Replacement Request Handlers ───

function openReplacementModal() {

  var reasonEl = document.getElementById('input-replacement-reason');

  var noteEl = document.getElementById('input-replacement-note');

  if (reasonEl) reasonEl.value = 'new_phone';

  if (noteEl) noteEl.value = '';

  if (typeof openModal === 'function') openModal('modal-replacement-request');

}

function submitDeviceReplacementRequest() {

  var reason = document.getElementById('input-replacement-reason') ? document.getElementById('input-replacement-reason').value : 'new_phone';

  var note = document.getElementById('input-replacement-note') ? document.getElementById('input-replacement-note').value.trim() : '';

  var btn = document.getElementById('btn-submit-replacement');
  withBtn(btn, {
    busy: 'Submitting Request…',
    done: 'Submitted Request',
    doneMs: 700,
    onDone: function() { if (typeof closeModal === 'function') closeModal('modal-replacement-request'); }
  }, function() {
    return fetch('/api/devices/replacement-requests', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (TOKEN || ''),
        'Accept': 'application/json'
      },
      body: JSON.stringify({ reason: reason, note: note })
    })
      .then(function(r) { return r.json(); })
      .then(function(data) {
        if (data.error) {
          throw new Error(data.error);
        }
        return data;
      });
  }).catch(function(_dbErr) {
    if (typeof dbToast === 'function') dbToast('Something went wrong while sending your request', 'error', _dbErr);
  });
}

window.openReplacementModal = openReplacementModal;

window.submitDeviceReplacementRequest = submitDeviceReplacementRequest;

// ── Profile field helpers ──
// ── Profile field helpers ─
function profFieldReadonly(label, val) {
  return '<div class="field-group">'
    + '<div class="field-label">' + escapeHtml(label) + '</div>'
    + '<div class="field-val">' + escapeHtml(String(val || '—')) + '</div>'
    + '</div>';
}
function profField(label, val) {
  return profFieldReadonly(label, val);
}
function profFieldBadge(label, val, cls, icon) {
  return '<div class="field-group">'
    + '<div class="field-label">' + escapeHtml(label) + '</div>'
    + '<div><span class="field-badge ' + escapeHtml(cls) + '">' + (icon || '') + ' ' + escapeHtml(String(val || '—')) + '</span></div>'
    + '</div>';
}
// ── Login activity helpers ─

function openLoginActivity() {
  openModal('m-activity');
  window.MusterRecentLogins.show(document.getElementById('recent-logins'), { onReported: function () { closeModal('m-activity'); } });
}

function openForgotPw() {
  closeModal('m-chpw');
  var stu = (_data && _data.student) || {}, usr = (_data && _data.user) || {};
  window.MusterForgotPw.openDialog({ username: usr.username || stu.username, email: stu.email || usr.email });
}

async function logoutAllDevices(btn) {

  const ok = await showConfirm('This will log you out of all devices including this one. Continue?', 'Logout All Devices', null, null, { danger: true, confirmText: 'Logout All' });

  if (!ok) return;

  var targetBtn = btn || document.querySelector('[data-action="logout-all-devices"]');

  withBtn(targetBtn, {
    busy: 'Logging Out…',
    done: 'Logged Out',
    doneMs: 700,
    onDone: function() {
      setTimeout(doLogout, 1200);
    }
  }, function() {
    return api('/api/auth/logout-all', { method:'POST' }).then(function(d) {
      if (d && d.error) throw new Error(d.error);
      return d;
    });
  }).catch(function(_dbErr) {
    if (typeof dbToast === 'function') dbToast('Couldn’t log out from all devices', 'error', _dbErr);
  });

}

function getFirstAccessTime(usr) {

  if (usr && usr.firstLogin) return usr.firstLogin;

  if (usr && usr.createdAt) return usr.createdAt;

  if (usr && usr.lastLogin) return usr.lastLogin;

  return new Date().toISOString();

}

function shouldForcePasswordChange(userObj) {

  if (!userObj) return false;

  return !!(

    userObj.mustChangePassword ||

    userObj.forcePasswordChange ||

    userObj.requirePasswordChange ||

    userObj.isFirstLogin ||

    userObj.firstLoginRequired

  );

}

// ── Session timer ─

var _sessionTimerInterval = null;

function startSessionTimer(startIso) {

  if (_sessionTimerInterval) clearInterval(_sessionTimerInterval);

  function update() {

    var el = document.getElementById('session-timer');

    if (!el) { clearInterval(_sessionTimerInterval); return; }

    var diff = Math.floor((Date.now() - new Date(startIso).getTime()) / 1000);

    var h = Math.floor(diff / 3600);

    var m = Math.floor((diff % 3600) / 60);

    el.textContent = (h > 0 ? h + 'h ' : '') + pad2(m) + 'm';

  }

  update();

  _sessionTimerInterval = setInterval(update, 60000);

}

function updateTokenExpiry() {

  var el = document.getElementById('token-expiry');

  if (!el) return;

  try {

    var payload = JSON.parse(atob(TOKEN.split('.')[1]));

    if (payload.exp) {

      var expDate = new Date(payload.exp * 1000);

      var mins = Math.round((expDate - Date.now()) / 60000);

      if (mins > 0) {

        el.textContent = mins >= 60 ? Math.round(mins/60) + 'h remaining' : mins + ' min remaining';

        el.style.color = mins < 30 ? '#dc2626' : 'var(--gK)';

      } else {

        el.textContent = 'Expired';

        el.style.color = '#dc2626';

      }

    }

  } catch(e) {

    el.textContent = '1h remaining';

    el.style.color = 'var(--gK)';

  }

}

// ── Device/browser utils ─

function getDeviceType() {

  var ua = navigator.userAgent;

  if (/Mobi|Android/i.test(ua)) return '<re-icon icon="monitor"></re-icon> Mobile';

  if (/Tablet|iPad/i.test(ua)) return '<re-icon icon="monitor"></re-icon> Tablet';

  return '<re-icon icon="laptop"></re-icon> Desktop';

}

function getBrowserName() {

  var ua = navigator.userAgent;

  if (/Edg/.test(ua)) return 'Microsoft Edge';

  if (/Chrome/.test(ua)) return 'Chrome';

  if (/Firefox/.test(ua)) return 'Firefox';

  if (/Safari/.test(ua)) return 'Safari';

  return 'Unknown Browser';

}

// ══ BOOT & DATA FETCH ═════════════════════════════════════════════════

function renderErrorState(msg) {

  var errorHtml = '<div class="loading-screen">'

    + '<span style="font-size:44px;"><re-icon icon="alert-triangle"></re-icon></span>'

    + '<div style="font-size:15px;font-weight:700;color:#dc2626;max-width:420px;text-align:center;">' + escapeHtml(msg || 'Unable to load attendance data') + '</div>'

    + '<div style="display:flex;gap:10px;margin-top:10px;">'

    + '<button class="btn-pri"' + studentCall('loadStudentData') + ' style="padding:8px 20px;font-size:12px;cursor:pointer;"><re-icon icon="refresh"></re-icon> Retry</button>'

    + '<a href="/signin" class="btn-out" style="padding:8px 20px;font-size:12px;text-decoration:none;display:inline-flex;align-items:center;"><re-icon icon="arrow-left"></re-icon> Back to Login</a>'

    + '</div>'

    + '</div>';

  var m = document.getElementById('main-content'); if (m) m.innerHTML = errorHtml;

  var p = document.getElementById('profile-content'); if (p) p.innerHTML = errorHtml;

  var a = document.getElementById('attendance-content'); if (a) a.innerHTML = errorHtml;

}

function loadStudentData() {
  Promise.all([
    _settingsPromise,
    _yearPromise,
    loadPortalSettings(),
    api('/api/student/me')
  ]).then(function(results) {
    var d = results[3];
    if (!d || d.error) {
      renderErrorState(d ? d.error : 'Failed to load student data');
      return;
    }
    _data = d;

    if (d.mustChangePassword || d.code === 'PASSWORD_CHANGE_REQUIRED' || (d.user && shouldForcePasswordChange(d.user))) {
      if (redirectStudentToPasswordChange(d)) {
        return;
      }
      sessionStorage.setItem('eams_mustChangePw', '1');
    }
    renderPortal(d);
    // URL plan 7d: the address picks the view (/student/attendance; old #attendance links are rewritten)
    if (window.StudentRoutes) window.StudentRoutes.start();
    else handleHashRoute();
    if (sessionStorage.getItem('eams_mustChangePw') === '1') {
      setTimeout(triggerStudentForcePw, 300);
    }
    loadStudentTrustProfile();
    runStudentPulse();
    startPulsePoller();
  }).catch(function(e) {
    renderErrorState(e.message);
  });
}

// ══ LEAVE & PERMISSION MANAGEMENT ═════════════════════════════════════

var _leaveCoverage = 'full_day';

var _leaveCategory = 'Leave';

function setLeaveCoverage(cov) {

  _leaveCoverage = cov;

  var tabs = [

    { id: 'tab-leave-full', key: 'full_day' },

    { id: 'tab-leave-fn', key: 'fn' },

    { id: 'tab-leave-an', key: 'an' },

    { id: 'tab-leave-period', key: 'periods' }

  ];

  tabs.forEach(function(t) {

    var btn = document.getElementById(t.id);

    if (!btn) return;

    if (t.key === cov) {

      btn.classList.add('act');

      btn.style.background = 'var(--gD)';

      btn.style.color = '#fff';

    } else {

      btn.classList.remove('act');

      btn.style.background = 'transparent';

      btn.style.color = 'var(--td)';

    }

  });

  var toDateInput = document.getElementById('input-to-date');

  var fromDateInput = document.getElementById('input-from-date');

  var wrapToDate = document.getElementById('wrap-to-date');

  var periodSelect = document.getElementById('group-period-select');

  var datesGrid = document.getElementById('group-leave-dates');

  if (cov === 'full_day') {

    if (datesGrid) datesGrid.style.gridTemplateColumns = '1fr 1fr';

    if (wrapToDate) wrapToDate.style.display = 'block';

    if (toDateInput) {

      toDateInput.required = true;

      if (!toDateInput.value && fromDateInput) toDateInput.value = fromDateInput.value;

    }

    if (periodSelect) periodSelect.style.display = 'none';

  } else if (cov === 'fn' || cov === 'an') {

    if (datesGrid) datesGrid.style.gridTemplateColumns = '1fr';

    if (wrapToDate) wrapToDate.style.display = 'none';

    if (toDateInput && fromDateInput) {

      toDateInput.required = false;

      toDateInput.value = fromDateInput.value;

    }

    if (periodSelect) periodSelect.style.display = 'none';

  } else if (cov === 'periods') {

    if (datesGrid) datesGrid.style.gridTemplateColumns = '1fr';

    if (wrapToDate) wrapToDate.style.display = 'none';

    if (toDateInput && fromDateInput) {

      toDateInput.required = false;

      toDateInput.value = fromDateInput.value;

    }

    if (periodSelect) periodSelect.style.display = 'block';

  }

  calculateLeaveDays();

}

function setLeaveCategory(cat) {

  if (cat === 'Permission') setLeaveCoverage('fn');

  else setLeaveCoverage('full_day');

}

function onLeaveCategoryChange() {

  var catEl = document.getElementById('input-leave-category');

  var cat = catEl ? catEl.value : 'Personal';

  var certSection = document.getElementById('group-cert-section');

  if (certSection) {

    certSection.style.display = cat === 'Medical' ? 'block' : 'none';

  }

}

function isValidDriveLink(url) {
  if (!url || typeof url !== 'string') return false;
  var trimmed = url.trim();
  if (/^(?:javascript|data|vbscript):/i.test(trimmed)) return false;
  try {
    var parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    var host = parsed.hostname.toLowerCase();
    return host === 'drive.google.com' || host === 'docs.google.com' || host.endsWith('.drive.google.com') || host.endsWith('.docs.google.com');
  } catch (e) {
    return false;
  }
}

function toggleCertToFollow(checked) {

  var certInput = document.getElementById('input-cert-link');

  var wrap = document.getElementById('wrap-cert-input');

  if (certInput) {

    certInput.disabled = !!checked;

    if (checked) {

      certInput.value = '';

      if (wrap) wrap.style.opacity = '0.5';

    } else {

      if (wrap) wrap.style.opacity = '1';

    }

  }

}

function onFromDateChange() {

  if (_leaveCoverage !== 'full_day') {

    var fromVal = document.getElementById('input-from-date') ? document.getElementById('input-from-date').value : '';

    var toEl = document.getElementById('input-to-date');

    if (toEl) toEl.value = fromVal;

  }

  calculateLeaveDays();

}

function calculateLeaveDays() {

  var from = document.getElementById('input-from-date') ? document.getElementById('input-from-date').value : '';

  var to = document.getElementById('input-to-date') ? document.getElementById('input-to-date').value : '';

  var calcEl = document.getElementById('leave-days-calc');

  if (!calcEl) return;

  if (_leaveCoverage === 'fn') {

    calcEl.textContent = '0.5 Day (Morning FN)';

    calcEl.style.color = 'var(--gD)';

    return;

  }

  if (_leaveCoverage === 'an') {

    calcEl.textContent = '0.5 Day (Afternoon AN)';

    calcEl.style.color = 'var(--gD)';

    return;

  }

  if (_leaveCoverage === 'periods') {

    var checkedBoxes = Array.from(document.querySelectorAll('input[name="leave-period"]:checked'));

    var count = checkedBoxes.length;

    if (count === 0) {

      calcEl.textContent = '0 Periods selected (Pick at least 1)';

      calcEl.style.color = '#b45309';

    } else {

      var pNames = checkedBoxes.map(function(c) { return 'P' + c.value; }).join(', ');

      calcEl.textContent = count + ' Period' + (count > 1 ? 's' : '') + ' (' + pNames + ')';

      calcEl.style.color = 'var(--gD)';

    }

    return;

  }

  // Full day

  if (!from || !to) {

    calcEl.textContent = '1 Day';

    calcEl.style.color = 'var(--gD)';

    return;

  }

  var d1 = new Date(from);

  var d2 = new Date(to);

  if (d1 > d2) {

    calcEl.textContent = 'Invalid (To Date is before From Date)';

    calcEl.style.color = '#ef4444';

    return;

  }

  var diffTime = Math.abs(d2 - d1);

  var diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;

  if (diffDays > 3) {

    calcEl.textContent = diffDays + ' Days (Exceeds 3-day student limit)';

    calcEl.style.color = '#dc2626';

  } else {

    calcEl.textContent = diffDays + (diffDays > 1 ? ' Days' : ' Day');

    calcEl.style.color = 'var(--gD)';

  }

}

function loadLeaveData() {

  var today = todayIST();

  var fromInp = document.getElementById('input-from-date');

  var toInp = document.getElementById('input-to-date');

  if (fromInp && !fromInp.value) fromInp.value = today;

  if (toInp && !toInp.value) toInp.value = today;

  calculateLeaveDays();

  // Fetch Advisor info

  api('/api/leave/advisor-info').then(function(d) {

    if (d && d.error) throw new Error(d.error);

    var nameEl = document.getElementById('leave-adv-name');

    var clsEl = document.getElementById('leave-adv-cls');

    if (nameEl) {

      if (d && d.advisor) {

        nameEl.innerHTML = '<re-icon icon="sparkles"></re-icon> ' + escapeHtml(d.advisor.name || d.advisor.fullName || 'Class Advisor');

        if (clsEl) clsEl.textContent = (d.className || 'Class') + ' — ' + (d.advisor.designation || 'Class Advisor');

      } else {

        nameEl.textContent = 'No Class Advisor assigned';

        if (clsEl) clsEl.textContent = (d && d.className) || 'Class';

      }

    }

  }).catch(function(_dbErr) {
    if (typeof dbToast === 'function') dbToast('Your class advisor details weren’t loaded', 'error', _dbErr);
  });

  // Fetch My Leave Requests

  api('/api/student-leave/me').then(function(res) {

    var list = (res && Array.isArray(res.requests)) ? res.requests : (Array.isArray(res) ? res : []);

    renderLeaveStatsAndLists(list);

  }).catch(function() {

    api('/api/leave/my-requests').then(function(res) {

      var list = Array.isArray(res) ? res : ((res && res.requests) || []);

      renderLeaveStatsAndLists(list);

    }).catch(function() {

      var tbody = document.getElementById('tbody-leave-history');

      if (tbody) tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--tdi);">Failed to load history.</td></tr>';

    });

  });

}

function renderLeaveStatsAndLists(list) {

  var approvedLeaves = list.filter(function(r) { return r.status === 'Approved'; });

  var totalApprovedDays = approvedLeaves.reduce(function(acc, r) {

    return acc + (Number(r.daysCount) || (r.category === 'Permission' || r.coverage === 'fn' || r.coverage === 'an' ? 0.5 : 1));

  }, 0);

  var pendingReqs = list.filter(function(r) { return r.status === 'Pending'; });

  var statDaysEl = document.getElementById('leave-stat-approved-days');

  if (statDaysEl) statDaysEl.textContent = totalApprovedDays + (totalApprovedDays === 1 ? ' Day' : ' Days');

  var statPendingEl = document.getElementById('leave-stat-pending-count');

  if (statPendingEl) statPendingEl.textContent = pendingReqs.length;

  var badgePendingEl = document.getElementById('badge-pending-count');

  if (badgePendingEl) badgePendingEl.textContent = pendingReqs.length + ' Active';

  // Render Pending Requests Box

  var pendingCont = document.getElementById('container-pending-requests');

  if (pendingCont) {

    if (!pendingReqs.length) {

      pendingCont.innerHTML = '<div style="padding:28px;text-align:center;color:var(--tdi);font-size:12px;">No pending leave requests.</div>';

    } else {

      pendingCont.innerHTML = pendingReqs.map(function(r, idx) {

        var dateDisplay = r.fromDate === r.toDate ? fmtDate(r.fromDate) : (fmtDate(r.fromDate) + ' – ' + fmtDate(r.toDate));

        var covLabel = r.coverage === 'fn' ? 'Morning (FN)' : r.coverage === 'an' ? 'Afternoon (AN)' : r.coverage === 'periods' ? ('Periods ' + (r.periods || []).map(function(p){ return 'P'+p; }).join(',')) : (r.slot || 'Full Day');

        var catName = r.leaveCategory || r.category || 'Leave';

        var daysText = (r.daysCount || 1) + ' day' + (r.daysCount === 1 ? '' : 's');

        var trackerId = 'pending-leave-tracker-' + idx;

        return '<div style="background:#fffbeb;border:1.5px solid #fef3c7;border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:8px;">'

          + '<div style="display:flex;align-items:center;justify-content:space-between;">'

          + '<div style="font-weight:700;font-size:13px;color:#92400e;">'

          + '<re-icon icon="tree"></re-icon> ' + escapeHtml(catName)

          + ' <span style="font-size:11px;font-weight:600;color:#b45309;">[' + escapeHtml(covLabel) + ']</span>'

          + '</div>'

          + '<span style="background:#fef3c7;color:#b45309;font-size:10px;font-weight:800;padding:2px 8px;border-radius:8px;border:1px solid #fde68a;">Pending</span>'

          + '</div>'

          + '<div style="font-size:12px;color:var(--td);font-weight:600;"><re-icon icon="calendar"></re-icon> ' + dateDisplay + ' (' + daysText + ') • <span style="font-family:monospace;font-size:11px;color:var(--tmu);">' + escapeHtml(r.requestId || '') + '</span></div>'

          + '<div style="font-size:11.5px;color:var(--tmu);line-height:1.4;"><re-icon icon="message-square"></re-icon> ' + escapeHtml(r.reason || '—') + '</div>'

          + (r.tracker ? '<div id="' + trackerId + '" style="margin-top:8px;padding-top:8px;border-top:1px dashed #fde68a;"></div>' : '')

          + '<div style="display:flex;align-items:center;justify-content:space-between;margin-top:4px;padding-top:6px;border-top:1px dashed #fde68a;">'

          + '<span style="font-size:10.5px;color:var(--tdi);">Applied ' + daysSince(r.createdAt) + '</span>'

          + '<button class="btn-warn bsm"' + studentCall('cancelLeaveRequest', [r.requestId || r._id]) + ' style="padding:4px 10px;font-size:11px;">Cancel</button>'

          + '</div>'

          + '</div>';

      }).join('');

      // Render trackers after HTML is inserted

      pendingReqs.forEach(function(r, idx) {

        if (r.tracker && window.EamsTracker) {

          window.EamsTracker.mini(r.tracker, 'pending-leave-tracker-' + idx);

        }

      });

    }

  }

  // Render History Table (10 columns matching thead)

  var tbody = document.getElementById('tbody-leave-history');

  if (tbody) {

    if (!list.length) {

      tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--tdi);">No leave applications found.</td></tr>';

    } else {

      tbody.innerHTML = list.map(function(r) {

        var dateDisplay = r.fromDate === r.toDate ? fmtDate(r.fromDate) : (fmtDate(r.fromDate) + ' – ' + fmtDate(r.toDate));

        var covLabel = r.coverage === 'fn' ? 'Morning (FN)' : r.coverage === 'an' ? 'Afternoon (AN)' : r.coverage === 'periods' ? ('Periods: ' + (r.periods || []).map(function(p){ return 'P'+p; }).join(', ')) : (r.slot || 'Full Day');

        var catName = r.leaveCategory || r.category || 'Personal';

        var statusBg = r.status === 'Approved' ? '#dcfce7' : r.status === 'Rejected' ? '#fee2e2' : r.status === 'Cancelled' ? '#f3f4f6' : '#fef3c7';

        var statusColor = r.status === 'Approved' ? '#166534' : r.status === 'Rejected' ? '#991b1b' : r.status === 'Cancelled' ? '#4b5563' : '#92400e';

        var statusBadge = '<span style="background:' + statusBg + ';color:' + statusColor + ';font-size:10.5px;font-weight:800;padding:2px 8px;border-radius:8px;">' + escapeHtml(r.status) + '</span>';

        var canCancel = r.status === 'Pending';

        var certHtml = '—';

        if (r.certificate) {

          if (r.certificate.status === 'uploaded' && (r.certificate.webViewLink || r.certificate.driveFileId)) {

            var href = typeof safeHref === 'function' ? safeHref(r.certificate.webViewLink || ('/api/files/' + r.certificate.driveFileId)) : (r.certificate.webViewLink || ('/api/files/' + r.certificate.driveFileId));

            certHtml = '<a href="' + escapeHtml(href) + '" target="_blank" rel="noopener noreferrer" style="color:var(--gD);font-size:11px;font-weight:700;display:inline-flex;align-items:center;gap:3px;"><re-icon icon="external-link" size="11"></re-icon> View Doc</a>';

          } else if (r.certificate.status === 'to_follow') {

            certHtml = '<span style="color:#b45309;font-size:10.5px;font-weight:600;"><re-icon icon="clock" size="11"></re-icon> To Follow</span>';

          } else if (r.certificate.status === 'overdue') {

            certHtml = '<span style="color:#dc2626;font-size:10.5px;font-weight:700;"><re-icon icon="alert-circle" size="11"></re-icon> Overdue</span>';

          }

        }

        var remarks = r.advisorRemarks || r.reviewRemarks || (r.reviewedBy ? ('By ' + r.reviewedBy) : '—');

        return '<tr>'

          + '<td style="font-family:monospace;font-weight:700;font-size:11.5px;color:var(--td);">' + escapeHtml(r.requestId || '—') + '</td>'

          + '<td style="font-size:11.5px;color:var(--tdi);">' + fmtDate(r.createdAt) + '</td>'

          + '<td><strong>' + escapeHtml(catName) + '</strong></td>'

          + '<td>' + dateDisplay + '<br><span style="font-size:10.5px;color:var(--tmu);background:var(--gP);padding:1px 6px;border-radius:4px;">' + escapeHtml(covLabel) + '</span></td>'

          + '<td><span style="font-weight:700;">' + (r.daysCount || 1) + '</span></td>'

          + '<td style="max-width:180px;white-space:normal;font-size:11.5px;color:var(--td);">' + escapeHtml(r.reason || '—') + '</td>'

          + '<td>' + certHtml + '</td>'

          + '<td>' + statusBadge + '</td>'

          + '<td style="font-size:11.5px;color:var(--tmu);max-width:140px;white-space:normal;">' + escapeHtml(remarks) + '</td>'

          + '<td>' + (canCancel ? '<button class="btn-out bsm"' + studentCall('cancelLeaveRequest', [r.requestId || r._id]) + ' style="padding:3px 8px;font-size:10.5px;color:#dc2626;border-color:#fca5a5;">Cancel</button>' : '—') + '</td>'

          + '</tr>';

      }).join('');

    }

  }

}

async function handleLeaveSubmit(e) {

  e.preventDefault();

  var submitBtn = document.getElementById('btn-submit-leave');

  var origHtml = submitBtn ? submitBtn.innerHTML : '';

  var category = document.getElementById('input-leave-category') ? document.getElementById('input-leave-category').value : 'Personal';

  var fromDate = document.getElementById('input-from-date') ? document.getElementById('input-from-date').value : '';

  var toDate = _leaveCoverage === 'full_day' && document.getElementById('input-to-date') ? document.getElementById('input-to-date').value : fromDate;

  var reason = document.getElementById('input-leave-reason') ? document.getElementById('input-leave-reason').value.trim() : '';

  if (!fromDate) {

    toast('Please select a From Date', 'warning');

    return;

  }

  if (_leaveCoverage === 'full_day' && !toDate) {

    toast('Please select a To Date', 'warning');

    return;

  }

  if (_leaveCoverage === 'full_day' && toDate < fromDate) {

    toast('To Date cannot be before From Date', 'warning');

    return;

  }

  if (!reason) {

    toast('Please provide a reason for your leave request', 'warning');

    return;

  }

  var selectedPeriods = [];

  if (_leaveCoverage === 'periods') {

    selectedPeriods = Array.from(document.querySelectorAll('input[name="leave-period"]:checked')).map(function(el) {

      return Number(el.value);

    });

    if (!selectedPeriods.length) {

      toast('Please select at least one period', 'warning');

      return;

    }

  }

  var certLink = document.getElementById('input-cert-link') ? document.getElementById('input-cert-link').value.trim() : '';
  if (category === 'Medical' && certLink && !certToFollow && !isValidDriveLink(certLink)) {
    toast('Invalid certificate link. Only Google Drive or Google Docs https links are accepted.', 'warning');
    return;
  }

  var certToFollow = document.getElementById('input-cert-to-follow') ? document.getElementById('input-cert-to-follow').checked : false;

  var payload = {

    category: category,

    coverage: _leaveCoverage,

    fromDate: fromDate,

    toDate: toDate,

    periods: selectedPeriods,

    reason: reason,

    certificateLink: certLink,

    certificateToFollow: certToFollow

  };

  try {
    await withBtn(submitBtn, { busy: 'Submitting…', done: 'Submitted' }, async function() {
      var res = await api('/api/student-leave', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      if (res && res.error) throw new Error(res.error);

      if (document.getElementById('input-leave-reason')) document.getElementById('input-leave-reason').value = '';
      if (document.getElementById('input-cert-link')) document.getElementById('input-cert-link').value = '';
      if (document.getElementById('input-cert-to-follow')) {
        document.getElementById('input-cert-to-follow').checked = false;
        toggleCertToFollow(false);
      }
      document.querySelectorAll('input[name="leave-period"]:checked').forEach(function(cb) { cb.checked = false; });
      setLeaveCoverage('full_day');
      loadLeaveData();
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t submit your leave request', 'error', err);
  }

}

async function cancelLeaveRequest(id, btn) {

  const ok = await showConfirm('Are you sure you want to cancel this leave request?', 'Cancel Leave Request', null, null, { danger: true, confirmText: 'Cancel Request' });

  if (!ok) return;

  withBtn(btn, {
    busy: 'Cancelling…',
    done: 'Cancelled',
    doneMs: 700,
    onDone: function() { loadLeaveData(); }
  }, function() {
    return api('/api/student-leave/' + id + '/cancel', {
      method: 'POST',
      body: JSON.stringify({ reason: 'Cancelled by student' })
    }).then(function(res) {
      if (res && res.error) {
        return api('/api/leave/cancel/' + id, { method: 'PUT' });
      }
      return res;
    }).then(function(res) {
      if (res && res.error) throw new Error(res.error);
      return res;
    });
  }).catch(function(_dbErr) {
    if (typeof dbToast === 'function') dbToast('Unable to cancel your leave request right now', 'error', _dbErr);
  });

}

// ══ ON-DUTY (OD) MANAGEMENT (L3 & L4) ═════════════════════════════════

var _odCoverage = 'full_day';

var _odEventsList = [];

var _odMentorsList = [];

function setODCoverage(cov) {

  _odCoverage = cov;

  var tabs = [

    { id: 'tab-od-full', key: 'full_day' },

    { id: 'tab-od-fn', key: 'fn' },

    { id: 'tab-od-an', key: 'an' },

    { id: 'tab-od-periods', key: 'periods' },

    { id: 'tab-od-none', key: 'none' }

  ];

  tabs.forEach(function(t) {

    var btn = document.getElementById(t.id);

    if (!btn) return;

    if (t.key === cov) {

      btn.classList.add('act');

      btn.style.background = 'var(--gD)';

      btn.style.color = '#fff';

    } else {

      btn.classList.remove('act');

      btn.style.background = 'transparent';

      btn.style.color = 'var(--td)';

    }

  });

  var hintNone = document.getElementById('od-none-hint');

  if (hintNone) hintNone.style.display = cov === 'none' ? 'block' : 'none';

  var periodSelect = document.getElementById('group-od-period-select');

  if (periodSelect) periodSelect.style.display = cov === 'periods' ? 'block' : 'none';

  var toDateInput = document.getElementById('input-od-to-date');

  var fromDateInput = document.getElementById('input-od-from-date');

  var wrapToDate = document.getElementById('wrap-od-to-date');

  var datesGrid = document.getElementById('group-od-dates');

  if (cov === 'fn' || cov === 'an') {

    if (datesGrid) datesGrid.style.gridTemplateColumns = '1fr';

    if (wrapToDate) wrapToDate.style.display = 'none';

    if (toDateInput && fromDateInput) {

      toDateInput.required = false;

      toDateInput.value = fromDateInput.value;

    }

  } else {

    if (datesGrid) datesGrid.style.gridTemplateColumns = '1fr 1fr';

    if (wrapToDate) wrapToDate.style.display = 'block';

    if (toDateInput) {

      toDateInput.required = true;

      if (!toDateInput.value && fromDateInput) toDateInput.value = fromDateInput.value;

    }

  }

  calculateODDays();

  loadStudentGroupODInvites();

}

function onODFromDateChange() {

  if (_odCoverage === 'fn' || _odCoverage === 'an') {

    var fromVal = document.getElementById('input-od-from-date') ? document.getElementById('input-od-from-date').value : '';

    var toEl = document.getElementById('input-od-to-date');

    if (toEl) toEl.value = fromVal;

  }

  calculateODDays();

}

var OD_SUBTYPES = {

  Academic: [

    'Symposium / Conference',

    'Paper / Project Presentation',

    'Hackathon / Coding Contest',

    'Workshop / Hands-on Training',

    'Seminar / Guest Lecture',

    'Technical Competition / Quiz',

    'Industrial Visit / Field Study',

    'Research / Internship Work',

    'Other Academic Event'

  ],

  Sports: [

    'Inter-College Tournament',

    'Zonal / University Meet',

    'State / National Level Championship',

    'Athletics / Track & Field',

    'Indoor Sports (Badminton, TT, Chess, etc.)',

    'Outdoor Sports (Cricket, Football, Volleyball, etc.)',

    'Practice / Coaching Camp',

    'Other Sports Event'

  ],

  Cultural: [

    'Cultural Fest / Culturals',

    'Dance (Solo / Group)',

    'Music / Singing / Band',

    'Drama / Skit / Mime',

    'Fine Arts / Painting / Photography',

    'Debate / Elocution / Literary',

    'Other Cultural Event'

  ],

  Institutional: [

    'College Function / Official Duty',

    'NSS / NCC / YRC Activity',

    'Placement / Campus Drive',

    'Student Council / Club Activity',

    'Admission / Accreditation Duty',

    'Other Institutional Duty'

  ]

};

function onODTypeChange() {

  var typeEl = document.getElementById('input-od-type');

  var val = typeEl ? typeEl.value : 'Academic';

  var opts = OD_SUBTYPES[val] || OD_SUBTYPES.Academic;

  var subSelect = document.getElementById('input-od-subtype');

  if (subSelect) {

    var prevVal = subSelect.value;

    subSelect.innerHTML = opts.map(function(s) {

      return '<option value="' + escapeHtml(s) + '">' + escapeHtml(s) + '</option>';

    }).join('');

    if (opts.includes(prevVal)) {

      subSelect.value = prevVal;

    }

  }

}

function onODLevelChange() {

  var lvlEl = document.getElementById('input-od-level');

  var lvl = lvlEl ? lvlEl.value.toLowerCase() : 'department';

  var wrap = document.getElementById('wrap-host-college');

  var hostCollege = document.getElementById('input-od-host-college');

  var hostCity = document.getElementById('input-od-host-city');

  var requiresHost = ['inter-collegiate', 'university', 'state', 'national', 'international'].includes(lvl);

  if (wrap) wrap.style.display = requiresHost ? 'block' : 'none';

  if (hostCollege) hostCollege.required = requiresHost;

  if (hostCity) hostCity.required = requiresHost;

}

function onODEventSelectChange() {

  var sel = document.getElementById('input-od-event-select');

  if (!sel) return;

  var evId = sel.value;

  var titleInp = document.getElementById('input-od-event-title');

  if (!evId) {

    if (titleInp) {

      titleInp.value = '';

      titleInp.readOnly = false;

    }

    return;

  }

  var ev = _odEventsList.find(function(e) { return String(e._id) === String(evId) || e.eventId === evId; });

  if (ev) {

    if (titleInp) {

      titleInp.value = ev.name || '';

      titleInp.readOnly = true;

    }

    var typeEl = document.getElementById('input-od-type');

    if (typeEl && ev.type) {

      typeEl.value = ev.type;

      onODTypeChange();

    }

    var subEl = document.getElementById('input-od-subtype');

    if (subEl && ev.subType) subEl.value = ev.subType;

    var lvlEl = document.getElementById('input-od-level');

    if (lvlEl && ev.level) {

      lvlEl.value = ev.level.toLowerCase();

      onODLevelChange();

    }

    if (ev.hostCollege && document.getElementById('input-od-host-college')) {

      document.getElementById('input-od-host-college').value = ev.hostCollege;

    }

    if (ev.city && document.getElementById('input-od-host-city')) {

      document.getElementById('input-od-host-city').value = ev.city;

    }

    if (ev.startDate && document.getElementById('input-od-from-date')) {

      document.getElementById('input-od-from-date').value = ev.startDate;

    }

    if (ev.endDate && document.getElementById('input-od-to-date')) {

      document.getElementById('input-od-to-date').value = ev.endDate;

    }

    calculateODDays();

  }

}

function calculateODDays() {

  var calcEl = document.getElementById('od-days-calc');

  if (!calcEl) return;

  if (_odCoverage === 'none') {

    calcEl.textContent = '0 Days (No-OD Participation Log)';

    calcEl.style.color = '#0284c7';

    return;

  }

  if (_odCoverage === 'fn') {

    calcEl.textContent = '0.5 Day (Morning FN)';

    calcEl.style.color = 'var(--gD)';

    return;

  }

  if (_odCoverage === 'an') {

    calcEl.textContent = '0.5 Day (Afternoon AN)';

    calcEl.style.color = 'var(--gD)';

    return;

  }

  if (_odCoverage === 'periods') {

    var checked = Array.from(document.querySelectorAll('input[name="od-period"]:checked')).map(function(el) { return 'P' + el.value; });

    if (!checked.length) {

      calcEl.textContent = '0 Periods selected (Pick at least 1)';

      calcEl.style.color = '#b45309';

    } else {

      calcEl.textContent = checked.length + ' Period' + (checked.length > 1 ? 's' : '') + ' (' + checked.join(', ') + ')';

      calcEl.style.color = 'var(--gD)';

    }

    return;

  }

  var from = document.getElementById('input-od-from-date') ? document.getElementById('input-od-from-date').value : '';

  var to = document.getElementById('input-od-to-date') ? document.getElementById('input-od-to-date').value : '';

  if (!from || !to) {

    calcEl.textContent = '1 Day';

    calcEl.style.color = 'var(--gD)';

    return;

  }

  var d1 = new Date(from);

  var d2 = new Date(to);

  if (d1 > d2) {

    calcEl.textContent = 'Invalid (To Date is before From Date)';

    calcEl.style.color = '#ef4444';

    return;

  }

  var diffTime = Math.abs(d2 - d1);

  var diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;

  calcEl.textContent = diffDays + (diffDays > 1 ? ' Days' : ' Day');

  calcEl.style.color = 'var(--gD)';

}

async function handleODSubmit(e) {

  e.preventDefault();

  var submitBtn = document.getElementById('btn-submit-od');

  var origHtml = submitBtn ? submitBtn.innerHTML : '';

  var eventName = document.getElementById('input-od-event-title') ? document.getElementById('input-od-event-title').value.trim() : '';

  var category = document.getElementById('input-od-type') ? document.getElementById('input-od-type').value : 'Academic';

  var subType = document.getElementById('input-od-subtype') ? document.getElementById('input-od-subtype').value : 'Hackathon';

  var level = document.getElementById('input-od-level') ? document.getElementById('input-od-level').value : 'department';

  var eventId = document.getElementById('input-od-event-select') ? document.getElementById('input-od-event-select').value : '';

  var hostCollege = document.getElementById('input-od-host-college') ? document.getElementById('input-od-host-college').value.trim() : '';

  var city = document.getElementById('input-od-host-city') ? document.getElementById('input-od-host-city').value.trim() : '';

  var fromDate = document.getElementById('input-od-from-date') ? document.getElementById('input-od-from-date').value : '';

  var toDate = (_odCoverage === 'fn' || _odCoverage === 'an') ? fromDate : (document.getElementById('input-od-to-date') ? document.getElementById('input-od-to-date').value : fromDate);

  var mentorTrackId = document.getElementById('input-od-mentor') ? document.getElementById('input-od-mentor').value : '';

  var evidenceLink = document.getElementById('input-od-evidence-link') ? document.getElementById('input-od-evidence-link').value.trim() : '';

  var reason = document.getElementById('input-od-reason') ? document.getElementById('input-od-reason').value.trim() : '';

  if (!eventName) {

    toast('Please enter the Event Title', 'warning');

    return;

  }

  if (!fromDate) {

    toast('Please select a From Date', 'warning');

    return;

  }

  if (_odCoverage !== 'fn' && _odCoverage !== 'an' && !toDate) {

    toast('Please select a To Date', 'warning');

    return;

  }

  if (_odCoverage !== 'fn' && _odCoverage !== 'an' && toDate < fromDate) {

    toast('To Date cannot be before From Date', 'warning');

    return;

  }

  var requiresHost = ['inter-collegiate', 'university', 'state', 'national', 'international'].includes(level.toLowerCase());

  if (requiresHost && (!hostCollege || !city)) {

    toast('Host College and City are required for Inter-Collegiate/Higher Level events', 'warning');

    return;

  }

  if (!mentorTrackId) {

    toast('Please select a Faculty Mentor', 'warning');

    return;

  }

  if (!reason) {

    toast('Please describe your role or purpose for On-Duty participation', 'warning');

    return;

  }

  var selectedPeriods = [];

  if (_odCoverage === 'periods') {

    selectedPeriods = Array.from(document.querySelectorAll('input[name="od-period"]:checked')).map(function(el) { return Number(el.value); });

    if (!selectedPeriods.length) {

      toast('Please select at least one period', 'warning');

      return;

    }

  }

  var evidenceArr = [];

  if (evidenceLink) {

    evidenceArr.push({

      type: 'invitation',

      webViewLink: evidenceLink,

      uploadedAt: new Date().toISOString()

    });

  }

  var payload = {

    eventId: eventId || null,

    eventName: eventName,

    organizer: hostCollege || 'Institution / Department',

    type: category,

    subType: subType,

    level: level,

    mode: 'Offline',

    hostCollege: hostCollege,

    city: city,

    venue: city || hostCollege,

    startDate: fromDate,

    endDate: toDate,

    description: reason,

    mentorTrackId: mentorTrackId,

    coverage: _odCoverage,

    periods: selectedPeriods,

    evidence: evidenceArr

  };

  try {
    await withBtn(submitBtn, { busy: 'Submitting…', done: 'Submitted' }, async function() {
      var res = await api('/api/od', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      if (res && res.error) throw new Error(res.error);

      if (document.getElementById('input-od-event-title')) {
        document.getElementById('input-od-event-title').value = '';
        document.getElementById('input-od-event-title').readOnly = false;
      }
      if (document.getElementById('input-od-host-college')) document.getElementById('input-od-host-college').value = '';
      if (document.getElementById('input-od-host-city')) document.getElementById('input-od-host-city').value = '';
      if (document.getElementById('input-od-evidence-link')) document.getElementById('input-od-evidence-link').value = '';
      if (document.getElementById('input-od-reason')) document.getElementById('input-od-reason').value = '';
      if (document.getElementById('input-od-event-select')) document.getElementById('input-od-event-select').value = '';
      document.querySelectorAll('input[name="od-period"]:checked').forEach(function(cb) { cb.checked = false; });
      setODCoverage('full_day');
      loadODData();
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Your OD request wasn’t submitted', 'error', err);
  }

}

async function cancelODRequest(id, btn) {

  const ok = await showConfirm('Are you sure you want to cancel this On-Duty request?', 'Cancel OD Request', null, null, { danger: true, confirmText: 'Cancel Request' });

  if (!ok) return;

  withBtn(btn, {
    busy: 'Cancelling…',
    done: 'Cancelled',
    doneMs: 700,
    onDone: function() { loadODData(); }
  }, function() {
    return api('/api/od/' + id + '/cancel', {
      method: 'POST',
      body: JSON.stringify({ reason: 'Cancelled by student' })
    }).then(function(res) {
      if (res && res.error) throw new Error(res.error);
      return res;
    });
  }).catch(function(_dbErr) {
    if (typeof dbToast === 'function') dbToast('Unable to cancel your OD request right now', 'error', _dbErr);
  });

}

function loadODData() {

  var today = todayIST();

  var fromInp = document.getElementById('input-od-from-date');

  var toInp = document.getElementById('input-od-to-date');

  if (fromInp && !fromInp.value) fromInp.value = today;

  if (toInp && !toInp.value) toInp.value = today;

  onODTypeChange();

  onODLevelChange();

  calculateODDays();

  // Fetch Faculty Mentors

  api('/api/od/mentors').then(function(res) {

    if (res && res.error) throw new Error(res.error);

    var list = (res && Array.isArray(res.teachers)) ? res.teachers : [];

    _odMentorsList = list;

    var mentorSel = document.getElementById('input-od-mentor');

    if (mentorSel) {

      var currentVal = mentorSel.value;

      mentorSel.innerHTML = '<option value="">Select Mentor Teacher…</option>' + list.map(function(t) {

        var deptInfo = t.deptName || t.deptCode || t.department || 'Faculty';

        return '<option value="' + escapeHtml(t.trackId) + '">' + escapeHtml(t.fullName || t.name) + ' (' + escapeHtml(deptInfo) + ')</option>';

      }).join('');

      if (currentVal) mentorSel.value = currentVal;

    }

  }).catch(function(_dbErr) {
    if (typeof dbToast === 'function') dbToast('Something went wrong while loading the mentor list', 'error', _dbErr);
  });

  // Fetch Events Registry

  api('/api/od/events').then(function(res) {

    var events = (res && Array.isArray(res.events)) ? res.events : [];

    _odEventsList = events;

    var evSel = document.getElementById('input-od-event-select');

    if (evSel) {

      evSel.innerHTML = '<option value="">+ Enter New Event Details</option>' + events.map(function(e) {

        return '<option value="' + escapeHtml(e.eventId || e._id) + '">' + escapeHtml(e.name) + ' (' + escapeHtml(e.level || 'Event') + ')</option>';

      }).join('');

    }

  }).catch(function() {});

  // Fetch Student's OD Requests

  api('/api/od/me').then(function(res) {

    var list = (res && Array.isArray(res.requests)) ? res.requests : (Array.isArray(res) ? res : []);

    renderODStatsAndLists(list);

  }).catch(function() {

    var tbody = document.getElementById('tbody-od-history');

    if (tbody) tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--tdi);">Failed to load OD history.</td></tr>';

  });

  // Fetch Participation Profile Summary

  api('/api/participation/me').then(function(res) {

    if (res && res.summary) {

      var s = res.summary;

      var elTotal = document.getElementById('st-part-total');

      var elCerts = document.getElementById('st-part-certs');

      var elVer = document.getElementById('st-part-verified');

      var elScore = document.getElementById('st-part-record-score');

      if (elTotal) elTotal.textContent = s.total || 0;

      if (elCerts) elCerts.textContent = s.certificates || 0;

      if (elVer) elVer.textContent = s.verified || 0;

      if (elScore) {

        var recScore = (s.participationRecord && typeof s.participationRecord === 'object') ? s.participationRecord.score : s.participationRecord;

        elScore.textContent = (recScore !== undefined && recScore !== null ? recScore : '—') + ' / 100';

      }

    }

    var attPctEl = document.getElementById('st-part-attendance-pct');

    if (attPctEl && _data && _data.attendance) {

      attPctEl.textContent = _data.attendance.totalClasses ? _data.attendance.overall + ' %' : '— %';

    }

  }).catch(function() {});

}

function renderODStatsAndLists(list) {

  var approvedODs = list.filter(function(r) { return r.status === 'approved'; });

  var totalApprovedDays = approvedODs.reduce(function(acc, r) {

    return acc + (Number(r.daysCount) || (r.coverage === 'fn' || r.coverage === 'an' ? 0.5 : 1));

  }, 0);

  var pendingReqs = list.filter(function(r) { return r.status === 'pending'; });

  var awaitingOutcome = approvedODs.filter(function(r) {

    return !r.outcome || !r.outcome.submittedAt;

  });

  var statApprovedEl = document.getElementById('od-stat-approved-days');

  if (statApprovedEl) statApprovedEl.textContent = totalApprovedDays + (totalApprovedDays === 1 ? ' Day' : ' Days');

  var statPendingEl = document.getElementById('od-stat-pending-count');

  if (statPendingEl) statPendingEl.textContent = pendingReqs.length;

  var statOutcomeEl = document.getElementById('od-stat-awaiting-outcome');

  if (statOutcomeEl) statOutcomeEl.textContent = awaitingOutcome.length;

  var badgePendingEl = document.getElementById('badge-od-pending-count');

  if (badgePendingEl) badgePendingEl.textContent = pendingReqs.length + ' Active';

  var navBadge = document.getElementById('st-od-badge');

  if (navBadge) {

    navBadge.textContent = pendingReqs.length;

    navBadge.style.display = pendingReqs.length > 0 ? 'inline-block' : 'none';

  }

  // Render Active Workflows (Right Card)

  var activeCont = document.getElementById('container-active-od-requests');

  if (activeCont) {

    if (!pendingReqs.length) {

      activeCont.innerHTML = '<div style="padding:28px;text-align:center;color:var(--tdi);font-size:12px;">No active OD applications.</div>';

    } else {

      activeCont.innerHTML = pendingReqs.map(function(r, idx) {

        var evName = (r.eventDetails && r.eventDetails.name) || 'Academic Event';

        var datesStr = r.dates && r.dates.length > 1 ? (fmtDate(r.dates[0]) + ' – ' + fmtDate(r.dates[r.dates.length - 1])) : (fmtDate(r.dates ? r.dates[0] : r.createdAt));

        var stageText = r.currentStage ? ('Stage: ' + r.currentStage.toUpperCase()) : 'Awaiting Approval';

        var trackerId = 'active-od-tracker-' + idx;

        return '<div style="background:#f0f9ff;border:1.5px solid #bae6fd;border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:8px;">'

          + '<div style="display:flex;align-items:center;justify-content:space-between;">'

          + '<div style="font-weight:700;font-size:13px;color:#0369a1;">'

          + '<re-icon icon="trophy"></re-icon> ' + escapeHtml(evName)

          + '</div>'

          + '<span style="background:#e0f2fe;color:#0369a1;font-size:10px;font-weight:800;padding:2px 8px;border-radius:8px;">' + escapeHtml(stageText) + '</span>'

          + '</div>'

          + '<div style="font-size:12px;color:var(--td);font-weight:600;"><re-icon icon="calendar"></re-icon> ' + datesStr + ' • <span style="font-family:monospace;font-size:11px;color:var(--tmu);">' + escapeHtml(r.requestId || '') + '</span></div>'

          + '<div style="font-size:11.5px;color:var(--tmu);line-height:1.4;"><re-icon icon="user"></re-icon> Mentor: ' + escapeHtml(r.mentorName || 'Faculty') + '</div>'

          + (r.tracker ? '<div id="' + trackerId + '" style="margin-top:8px;padding-top:8px;border-top:1px dashed #bae6fd;"></div>' : '')

          + '<div style="display:flex;align-items:center;justify-content:space-between;margin-top:4px;padding-top:6px;border-top:1px dashed #bae6fd;">'

          + '<span style="font-size:10.5px;color:var(--tdi);">Applied ' + daysSince(r.createdAt) + '</span>'

          + '<button class="btn-warn bsm"' + studentCall('cancelODRequest', [r.requestId || r._id]) + ' style="padding:4px 10px;font-size:11px;">Cancel</button>'

          + '</div>'

          + '</div>';

      }).join('');

      // Render trackers after HTML is inserted

      pendingReqs.forEach(function(r, idx) {

        if (r.tracker && window.EamsTracker) {

          window.EamsTracker.mini(r.tracker, 'active-od-tracker-' + idx);

        }

      });

    }

  }

  // Render OD History Table (8 columns matching thead)

  var tbody = document.getElementById('tbody-od-history');

  if (tbody) {

    if (!list.length) {

      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--tdi);">No On-Duty applications found.</td></tr>';

    } else {

      tbody.innerHTML = list.map(function(r) {

        var evName = (r.eventDetails && r.eventDetails.name) || 'Event';

        var evCategory = (r.eventDetails && r.eventDetails.type) || 'Academic';

        var datesStr = r.dates && r.dates.length > 1 ? (fmtDate(r.dates[0]) + ' – ' + fmtDate(r.dates[r.dates.length - 1])) : (fmtDate(r.dates ? r.dates[0] : r.createdAt));

        var covLabel = r.coverage === 'fn' ? 'FN' : r.coverage === 'an' ? 'AN' : r.coverage === 'periods' ? ('Periods: ' + (r.periods || []).map(function(p){ return 'P'+p; }).join(',')) : (r.coverage === 'none' ? 'No-OD (Log)' : 'Full Day');

        var statusBg = r.status === 'approved' ? '#dcfce7' : r.status === 'rejected' ? '#fee2e2' : r.status === 'cancelled' ? '#f3f4f6' : '#fef3c7';

        var statusColor = r.status === 'approved' ? '#166534' : r.status === 'rejected' ? '#991b1b' : r.status === 'cancelled' ? '#4b5563' : '#92400e';

        var statusBadge = '<span style="background:' + statusBg + ';color:' + statusColor + ';font-size:10.5px;font-weight:800;padding:2px 8px;border-radius:8px;">' + escapeHtml(r.status.toUpperCase()) + '</span>';

        var outcomeStatus = '—';

        if (r.status === 'approved') {

          if (r.outcome && r.outcome.submittedAt) {

            var hasEvLink = Boolean(r.outcome.evidence && r.outcome.evidence.webViewLink);
            var safeLink = hasEvLink ? (typeof safeHref === 'function' ? safeHref(r.outcome.evidence.webViewLink) : '#') : '#';
            var certLink = hasEvLink ? (' <a href="' + escapeHtml(safeLink) + '" target="_blank" rel="noopener noreferrer" style="color:var(--gD);margin-left:4px;" title="View Submitted Certificate"><re-icon icon="external-link" size="11"></re-icon></a>') : '';

            outcomeStatus = '<span style="color:#166534;font-size:11px;font-weight:700;"><re-icon icon="check-circle" size="12"></re-icon> Submitted (' + escapeHtml(r.outcome.primaryOutcome || 'Done') + ')' + certLink + '</span>';

          } else {

            outcomeStatus = '<span style="color:#b45309;font-size:10.5px;font-weight:600;"><re-icon icon="hourglass" size="12"></re-icon> Awaiting Evidence</span>';

          }

        }

        var actionsHtml = '—';

        if (r.status === 'pending') {

          actionsHtml = '<button class="btn-out bsm"' + studentCall('cancelODRequest', [r.requestId || r._id]) + ' style="padding:3px 8px;font-size:10.5px;color:#dc2626;border-color:#fca5a5;">Cancel</button>';

        } else if (r.status === 'approved' && (!r.outcome || !r.outcome.submittedAt)) {

          actionsHtml = '<button class="btn-pri bsm"' + studentCall('openODOutcomeModal', [r.requestId || r._id, (r.eventDetails && r.eventDetails.name) || 'Event']) + ' style="padding:3px 8px;font-size:10.5px;background:#16a34a;"><re-icon icon="trophy" size="11"></re-icon> Submit Outcome</button>';

        }

        return '<tr>'

          + '<td style="font-family:monospace;font-weight:700;font-size:11.5px;color:var(--td);">' + escapeHtml(r.requestId || '—') + '</td>'

          + '<td style="font-size:11.5px;color:var(--tdi);">' + fmtDate(r.createdAt) + '</td>'

          + '<td><strong>' + escapeHtml(evName) + '</strong><br><span style="font-size:10.5px;color:var(--tmu);">' + escapeHtml(evCategory) + '</span></td>'

          + '<td>' + datesStr + '<br><span style="font-size:10px;color:var(--tmu);background:var(--gP);padding:1px 5px;border-radius:4px;">' + escapeHtml(covLabel) + '</span></td>'

          + '<td style="font-size:11.5px;">' + escapeHtml(r.mentorName || '—') + '</td>'

          + '<td>' + statusBadge + '</td>'

          + '<td>' + outcomeStatus + '</td>'

          + '<td>' + actionsHtml + '</td>'

          + '</tr>';

      }).join('');

    }

  }

}

var _currentOutcomeReqId = null;

function openODOutcomeModal(requestId, eventTitle) {

  clearOutcomeFile();

  _currentOutcomeReqId = requestId;

  var reqIdEl = document.getElementById('modal-od-req-id');

  var titleEl = document.getElementById('modal-od-event-title');

  var summaryInp = document.getElementById('input-od-outcome-summary');

  var certCountInp = document.getElementById('input-od-outcome-cert-count');

  var evidenceInp = document.getElementById('input-od-outcome-evidence');

  if (reqIdEl) reqIdEl.textContent = requestId;

  if (titleEl) titleEl.textContent = eventTitle || 'Event';

  if (summaryInp) summaryInp.value = '';

  if (certCountInp) certCountInp.value = '1';

  if (evidenceInp) evidenceInp.value = '';

  if (typeof openModal === 'function') {

    openModal('modal-od-outcome');

  } else {

    var m = document.getElementById('modal-od-outcome');

    if (m) m.classList.add('act');

  }

}

// ── EVIDENCE FILE UPLOAD (IMG/JPG/PDF <= 10MB) ──

var _outcomeSelectedFile = null;

function handleOutcomeFileSelect(input) {

  if (!input || !input.files || !input.files[0]) return;

  var file = input.files[0];

  // Size check: 10MB max

  var maxBytes = 10 * 1024 * 1024;

  if (file.size > maxBytes) {

    toast('File size (' + (file.size / (1024 * 1024)).toFixed(2) + ' MB) exceeds 10MB limit', 'warning');

    input.value = '';

    return;

  }

  // Extension check

  var ext = (file.name.split('.').pop() || '').toLowerCase();

  var allowed = ['jpg', 'jpeg', 'png', 'webp', 'pdf'];

  if (!allowed.includes(ext)) {

    toast('Unsupported format .' + ext + '. Please select an IMG, JPG, PNG, or PDF file.', 'warning');

    input.value = '';

    return;

  }

  _outcomeSelectedFile = file;

  var unselected = document.getElementById('od-file-unselected');

  var selected = document.getElementById('od-file-selected');

  var nameEl = document.getElementById('od-file-name');

  var metaEl = document.getElementById('od-file-meta');

  var statusEl = document.getElementById('od-upload-status');

  if (unselected) unselected.style.display = 'none';

  if (selected) selected.style.display = 'flex';

  if (nameEl) nameEl.textContent = file.name;

  if (metaEl) metaEl.textContent = (file.size / 1024).toFixed(1) + ' KB • ' + (file.type || ext.toUpperCase());

  if (statusEl) {

    statusEl.innerHTML = '<span style="color:#0284c7;"><re-icon icon="hourglass"></re-icon> Uploading to Drive…</span>';

  }

  // Upload file to Google Drive via backend
  var uploadBtn = (input && input.parentElement && input.parentElement.querySelector('button')) || null;

  var formData = new FormData();

  formData.append('file', file);

  formData.append('odTrackId', _currentOutcomeReqId || '');

  withBtn(uploadBtn, {
    busy: 'Uploading…',
    done: 'Uploaded'
  }, function() {
    return fetch('/api/od/upload-evidence', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + (sessionStorage.getItem('eams_token') || '')
      },
      body: formData
    })
    .then(function(r) { return r.json().then(function(res) { return { ok: r.ok, res: res }; }); })
    .then(function(x) {
      var res = x.res;
      if (x.ok && res && res.ok && res.file) {
        var evLink = res.file.webViewLink || res.file.driveUrl || res.file.driveFileId || '';
        var evInp = document.getElementById('input-od-outcome-evidence');
        if (evInp) evInp.value = evLink;
        if (statusEl) {
          statusEl.innerHTML = '<span style="color:#16a34a;"><re-icon icon="check"></re-icon> Synced to Google Drive</span>';
        }
        return res;
      }
      throw new Error((res && res.error) || 'Upload failed');
    });
  }).catch(function() {
    if (statusEl) {
      statusEl.innerHTML = '<span style="color:#ef4444;"><re-icon icon="alert-circle"></re-icon> Upload error</span>';
    }
    if (typeof dbToast === 'function') dbToast('Something went wrong while uploading the file. Check it and try again.', 'error');
  });

}

window.handleOutcomeFileSelect = handleOutcomeFileSelect;

function clearOutcomeFile() {

  _outcomeSelectedFile = null;

  var input = document.getElementById('input-od-outcome-file');

  if (input) input.value = '';

  var unselected = document.getElementById('od-file-unselected');

  var selected = document.getElementById('od-file-selected');

  var statusEl = document.getElementById('od-upload-status');

  if (unselected) unselected.style.display = 'flex';

  if (selected) selected.style.display = 'none';

  if (statusEl) statusEl.innerHTML = '';

}

window.clearOutcomeFile = clearOutcomeFile;

async function submitODOutcome() {

  if (!_currentOutcomeReqId) return;

  var summaryInp = document.getElementById('input-od-outcome-summary');

  var evidenceInp = document.getElementById('input-od-outcome-evidence');

  var btn = document.getElementById('btn-submit-od-outcome');

  var origHtml = btn ? btn.innerHTML : '';

  var summary = summaryInp ? summaryInp.value.trim() : '';

  var evidence = evidenceInp ? evidenceInp.value.trim() : '';

  if (!summary) {

    toast('Please enter outcome summary or achievements', 'warning');

    return;

  }

  if (!evidence && !_outcomeSelectedFile) {
    toast('Please upload an evidence file or provide a certificate drive ID / web link', 'warning');
    return;
  }
  if (evidence && !isValidDriveLink(evidence)) {
    toast('Invalid evidence link. Only Google Drive or Google Docs https links are accepted.', 'warning');
    return;
  }

  try {
    await withBtn(btn, {
      busy: 'Submitting Outcome & Evidence…',
      done: 'Submitted Outcome & Evidence',
      doneMs: 700,
      onDone: function() {
        if (typeof closeModal === 'function') {
          closeModal('modal-od-outcome');
        } else {
          var m = document.getElementById('modal-od-outcome');
          if (m) m.classList.remove('act');
        }
      }
    }, async function() {
      var res = await api('/api/od/' + _currentOutcomeReqId + '/outcome', {
        method: 'POST',
        body: JSON.stringify({
          primaryOutcome: summary,
          webViewLink: evidence,
          fileName: _outcomeSelectedFile ? _outcomeSelectedFile.name : 'Outcome Evidence'
        })
      });
      if (res && res.error) {
        throw new Error(res.error);
      }
      loadODData();
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Something went wrong while submitting your outcome. Check the file and', 'error', err);
  }
}

window.submitODOutcome = submitODOutcome;

// ── STUDENT GROUP OD TEAM HEAD INVITATIONS ──

var _activeStudentGroupInvite = null;

var _stGodAllStudents = [];

var _stGodMembers = [];

function loadStudentGroupODInvites() {

  fetch('/api/od/group-invites/my-invites', {

    headers: {

      'Authorization': 'Bearer ' + (sessionStorage.getItem('eams_token') || '')

    }

  })

  .then(function(r) { return r.json(); })

  .then(function(res) {

    var card = document.getElementById('card-student-group-od-invite');

    var desc = document.getElementById('student-group-invite-desc');

    if (!card) return;

    if (res.ok && Array.isArray(res.invites) && res.invites.length > 0) {

      var pending = res.invites.find(function(i) { return i.status === 'invited'; });

      if (pending) {

        _activeStudentGroupInvite = pending;

        card.style.display = 'block';

        if (desc) {

          desc.innerHTML = '<strong>' + escapeHtml(pending.facultyName) + '</strong> invited you as Team Head for Group OD: <strong>' + escapeHtml(pending.eventDetails ? pending.eventDetails.name : 'Academic Event') + '</strong>. Click below to add team members & details.';

        }

        return;

      }

    }

    card.style.display = 'none';

  })

  .catch(function(e) { console.warn('[Student] Group invite fetch error:', e.message); });

}

window.loadStudentGroupODInvites = loadStudentGroupODInvites;

function openStudentGroupODModal(invite) {

  if (invite) _activeStudentGroupInvite = invite;

  if (!_activeStudentGroupInvite) return;

  var inv = _activeStudentGroupInvite;

  var idInp = document.getElementById('st-god-invite-id');

  var nameInp = document.getElementById('st-god-event-name');

  // Another invitation starts empty; the same one keeps what was typed

  if (idInp && idInp.value !== inv.inviteId) {

    ['st-god-start-date', 'st-god-end-date', 'st-god-venue', 'st-god-desc'].forEach(function(id) { var el = document.getElementById(id); if (el) el.value = ''; });

  }

  if (idInp) idInp.value = inv.inviteId;

  if (nameInp) nameInp.value = inv.eventDetails ? (inv.eventDetails.name || '') : '';

  _stGodMembers = [];

  renderStudentGroupMemberChips();

  var search = document.getElementById('st-god-member-search');

  if (search) search.value = '';

  filterStudentGroupMembers('');



  if (typeof openModal === 'function') {

    openModal('modal-student-group-od');

  } else {

    var m = document.getElementById('modal-student-group-od');

    if (m) { m.style.display = 'flex'; m.classList.add('open'); }

  }

}

window.openStudentGroupODModal = openStudentGroupODModal;

function populateStudentGroupMemberDropdown(list, note) {

  var sel = document.getElementById('st-god-member-select');

  if (!sel) return;

  if (!list || !list.length) {

    sel.innerHTML = '<option value="">' + escapeHtml(note || 'No students found') + '</option>';

    sel.style.display = 'block';

    return;

  }

  sel.innerHTML = '<option value="">-- Click student to add to team --</option>' + list.map(function(s) {

    var label = (s.fullName || s.name) + ' (' + (s.registerNo || s.admissionNo || s.trackId) + ') • ' + (s.class || s.deptCode || 'Class');

    return '<option value="' + escapeHtml(s.trackId) + '">' + escapeHtml(label) + '</option>';

  }).join('');

  sel.style.display = 'block';

}

// Searches as the student types, from the third letter (the server takes no shorter search).

var _stGodSearch = null; // the newest search; the answer of an older one is dropped

function filterStudentGroupMembers(query) {

  query = (query || '').trim();

  clearTimeout(_stGodSearch);

  _stGodSearch = null;

  if (query.length < 3) {

    populateStudentGroupMemberDropdown([], 'Type 3 letters of a name or register number');

    return;

  }

  var mine = _stGodSearch = setTimeout(function() {

    fetch('/api/od/students-search?q=' + encodeURIComponent(query), {

      headers: { 'Authorization': 'Bearer ' + (sessionStorage.getItem('eams_token') || '') }

    })

    .then(function(r) { return r.json(); })

    .then(function(res) {

      if (_stGodSearch !== mine) return;

      _stGodAllStudents = (res.ok && res.students) || [];

      populateStudentGroupMemberDropdown(_stGodAllStudents, res.error);

    })

    .catch(function() {

      if (_stGodSearch === mine) populateStudentGroupMemberDropdown([], 'The search did not work. Please try again.');

    });

  }, 300);

}

window.filterStudentGroupMembers = filterStudentGroupMembers;

function addStudentGroupMember(sel) {

  var trackId = sel ? sel.value : '';

  if (!trackId) return;

  if (_stGodMembers.some(function(m) { return m.trackId === trackId; })) {

    toast('Student already added to team', 'info');

    sel.value = '';

    return;

  }

  var found = _stGodAllStudents.find(function(s) { return s.trackId === trackId; });

  if (found) {

    _stGodMembers.push(found);

    renderStudentGroupMemberChips();

  }

  sel.value = '';

}

window.addStudentGroupMember = addStudentGroupMember;

function removeStudentGroupMember(trackId) {

  _stGodMembers = _stGodMembers.filter(function(m) { return m.trackId !== trackId; });

  renderStudentGroupMemberChips();

}

window.removeStudentGroupMember = removeStudentGroupMember;

function renderStudentGroupMemberChips() {

  var wrap = document.getElementById('st-god-member-chips');

  if (!wrap) return;

  if (!_stGodMembers.length) {

    wrap.innerHTML = '<span style="font-size:11px;color:var(--tdi);padding:2px 4px;">No team members added yet.</span>';

    return;

  }

  wrap.innerHTML = _stGodMembers.map(function(m) {

    return '<span style="display:inline-flex;align-items:center;gap:6px;background:#e2e8f0;border-radius:14px;padding:3px 10px;font-size:11.5px;color:var(--td);font-weight:600;">' +

      escapeHtml(m.fullName || m.name) + ' (' + escapeHtml(m.registerNo || m.class || '') + ')' +

      '<span style="cursor:pointer;color:#ef4444;margin-left:2px;"' + studentCall('removeStudentGroupMember', [m.trackId]) + '><re-icon icon="x" size="12"></re-icon></span>' +

    '</span>';

  }).join(' ');

}

function submitStudentGroupODDetails(btn) {

  if (!_activeStudentGroupInvite) return;

  var eventName = (document.getElementById('st-god-event-name') ? document.getElementById('st-god-event-name').value : '').trim();

  var type = document.getElementById('st-god-type') ? document.getElementById('st-god-type').value : 'Technical';

  var level = document.getElementById('st-god-level') ? document.getElementById('st-god-level').value : 'Inter-Collegiate';

  var startDate = document.getElementById('st-god-start-date') ? document.getElementById('st-god-start-date').value : '';

  var endDate = document.getElementById('st-god-end-date') ? document.getElementById('st-god-end-date').value : '';

  var venue = (document.getElementById('st-god-venue') ? document.getElementById('st-god-venue').value : '').trim();

  var desc = (document.getElementById('st-god-desc') ? document.getElementById('st-god-desc').value : '').trim();

  if (!eventName || !startDate || !endDate) {

    toast('Please fill Event Name, Start Date, and End Date', 'warning');

    return;

  }

  var membersPayload = _stGodMembers.map(function(m) {

    return {

      studentTrackId: m.trackId,

      studentName: m.fullName || m.name,

      studentRegNo: m.registerNo || m.admissionNo || '',

      className: m.class || '',

      deptCode: m.deptCode || ''

    };

  });

  var targetBtn = btn || document.querySelector('[data-action="submit-student-group-od"]');

  withBtn(targetBtn, {
    busy: 'Submitting…',
    done: 'Submitted',
    doneMs: 700,
    onDone: function() {
      if (typeof closeModal === 'function') {
        closeModal('modal-student-group-od');
      } else {
        var m = document.getElementById('modal-student-group-od');
        if (m) m.style.display = 'none';
      }
      loadStudentGroupODInvites();
      if (window.StudentSx && window.StudentSx.requests) window.StudentSx.requests.loadInvites();
    }
  }, function() {
    return fetch('/api/od/group-invites/' + encodeURIComponent(_activeStudentGroupInvite.inviteId) + '/student-submit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (sessionStorage.getItem('eams_token') || '')
      },
      body: JSON.stringify({
        eventDetails: {
          name: eventName,
          type: type,
          level: level,
          startDate: startDate,
          endDate: endDate,
          venue: venue,
          hostCollege: venue,
          description: desc
        },
        members: membersPayload,
        notes: desc
      })
    })
    .then(function(r) { return r.json().then(function(res) { return { ok: r.ok, res: res }; }); })
    .then(function(x) {
      if (!x.ok || !x.res || !x.res.ok) throw new Error((x.res && x.res.error) || 'Failed');
      return x.res;
    });
  }).catch(function(_dbErr) {
    if (typeof dbToast === 'function') dbToast('Unable to submit the details right now', 'error', _dbErr);
  });

}

window.submitStudentGroupODDetails = submitStudentGroupODDetails;

// Initialize OD Subtype options immediately

try {

  onODTypeChange();

  onODLevelChange();

} catch (e) {}

// ══ STUDENT NOTIFICATIONS ═════════════════════════════════════════════

function toggleStudentNotifs() {
  showView('notifications');
}

loadStudentData();

// ══ LIVE SESSION POLLING ══════════════════════════════════════════════

var activeLiveSessionId = null;

function pollLiveSessionActive() {

  fetch('/api/live-session/active', {

    headers: { 'Authorization': 'Bearer ' + sessionStorage.getItem('eams_token') }

  })

  .then(function(res){ return res.json(); })

  .then(function(d) {

    var cont = document.getElementById('live-session-container');

    if (!cont) return;

    if (d.active) {

      activeLiveSessionId = d.sessionId;

      if (d.alreadyMarked) {

        cont.innerHTML = '<div style="background:#f0fdfa;border:1.5px solid #5eead4;border-radius:14px;padding:14px 18px;margin-bottom:18px;display:flex;align-items:center;gap:12px;">'

          + '<span style="font-size:24px;"><re-icon icon="check-circle"></re-icon></span>'

          + '<div style="flex:1;"><div style="font-size:13px;font-weight:700;color:#0f766e;">Attendance Marked</div><div style="font-size:11.5px;color:#115e59;margin-top:2px;">You have successfully marked your attendance for '+escapeHtml(d.subjectName || 'Current Lecture')+'.</div></div>'

          + '</div>';

      } else {

        cont.innerHTML = '<div style="background:#fdf4ff;border:1.5px solid #f0abfc;border-radius:14px;padding:14px 18px;margin-bottom:18px;display:flex;align-items:center;gap:12px;">'

          + '<span style="font-size:24px;"><re-icon icon="radio"></re-icon></span>'

          + '<div style="flex:1;"><div style="font-size:13px;font-weight:700;color:#86198f;">Live Class Active: '+escapeHtml(d.subjectName || 'Current Lecture')+'</div><div style="font-size:11.5px;color:#701a75;margin-top:2px;">Enter the passcode shown by your teacher to mark attendance.</div></div>'

          + '<input type="text" id="live-passcode" placeholder="----" maxlength="4" style="width:70px;text-align:center;font-size:18px;font-weight:bold;letter-spacing:3px;padding:8px;border:1px solid #f0abfc;border-radius:8px;">'

          + '<button' + studentCall('submitLiveSession') + ' style="padding:10px 16px;border-radius:10px;background:#d946ef;border:none;color:#fff;font-size:12px;font-weight:700;cursor:pointer;margin-left:8px;">Mark</button>'

          + '</div>';

      }

    } else {

      activeLiveSessionId = null;

      cont.innerHTML = '';

    }

  })

  .catch(function(e){});

}

window.submitLiveSession = function(btnEl) {

  if (!activeLiveSessionId) return;

  var code = document.getElementById('live-passcode').value;

  if (!code || code.length < 4) { dbToast('Enter 4-digit passcode', 'warn'); return; }

  var btn = btnEl || (typeof event !== 'undefined' && event && event.target) || document.querySelector('[data-call="submitLiveSession"]');

  var studentTrackId = (typeof STUDENT !== 'undefined' && STUDENT && (STUDENT.trackId || STUDENT._id)) || '';

  var devId = window.DeviceKey && typeof window.DeviceKey.getInstallId === 'function'

    ? window.DeviceKey.getInstallId()

    : (localStorage.getItem('eams_device_id') || '');

  function doSend(pos, proof) {

    return withBtn(btn, {
      busy: 'Submitting Passcode…',
      done: 'Attendance Marked'
    }, function() {
      var payload = {

        sessionId: activeLiveSessionId,

        passcode: code,

        deviceId: devId

      };

      if (proof) payload.deviceProof = proof;

      if (pos) {

        payload.latitude = pos.latitude;

        payload.longitude = pos.longitude;

        payload.accuracy = pos.accuracy;

      }

      return fetch('/api/live-session/mark', {

        method: 'POST',

        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + sessionStorage.getItem('eams_token') },

        body: JSON.stringify(payload)

      })

      .then(function(res){ return res.json().then(function(d) { return { ok: res.ok, d: d }; }); })

      .then(function(x) {

        var d = x.d;

        if (!x.ok || !d || d.error) { throw new Error((d && d.error) || 'Failed'); }

        if (d.status === 'pending' || d.requiresTeacherVerification) {

          dbToast('Attendance pending teacher verification', 'warn');

        }

        pollLiveSessionActive();

        return d;

      });
    }).catch(function(_dbErr){
      if (typeof dbToast === 'function') dbToast('Couldn’t mark your attendance', 'error', _dbErr);
    });

  }

  var proofPromise = Promise.resolve(null);

  if (window.DeviceKey && typeof window.DeviceKey.createDeviceProof === 'function') {

    proofPromise = window.DeviceKey.createDeviceProof(

      { sessionId: activeLiveSessionId, passcode: code },

      studentTrackId

    ).catch(function() { return null; });

  }

  proofPromise.then(function(proof) {

    if (navigator.geolocation) {

      navigator.geolocation.getCurrentPosition(

        function(p) {

          doSend({

            latitude: p.coords.latitude,

            longitude: p.coords.longitude,

            accuracy: p.coords.accuracy

          }, proof);

        },

        function() { doSend(null, proof); },

        { enableHighAccuracy: true, timeout: 3500, maximumAge: 60000 }

      );

    } else {

      doSend(null, proof);

    }

  });

};

// : Live session polled via /api/student/pulse

// ══ QUICK PASS & REP SHARE POLLING ════════════════════════════════════

function pollQuickPassActive() {

  var t = TOKEN || sessionStorage.getItem('eams_token');

  if (!t) return;

  fetch('/api/quick-pass/active', {

    headers: { 'Authorization': 'Bearer ' + t }

  })

  .then(function(r) { return r.ok ? r.json() : null; })

  .then(function(d) {

    var banner = document.getElementById('st-active-session-banner');

    if (!banner) return;

    if (d && d.active && d.session) {

      banner.style.display = 'flex';

      var title = document.getElementById('st-banner-title');

      var desc = document.getElementById('st-banner-desc');

      if (title) title.innerHTML = '<re-icon icon="bolt"></re-icon> Quick Pass Attendance Active: ' + escapeHtml(d.session.subjectName || 'Current Lecture');

      if (desc) desc.textContent = 'Rotation ' + (d.session.currentRotation || 1) + ' of ' + (d.session.totalRotations || 2) + ' is running. Click to mark your presence.';

    } else {

      banner.style.display = 'none';

    }

  })

  .catch(function(){});

}

var _repSession = null;

var _repStudents = [];

var _repMarkings = {}; // trackId -> { status: 'Present', remarks: '' }

function checkRepPendingSession() {

  var t = TOKEN || sessionStorage.getItem('eams_token');

  if (!t) return;

  fetch('/api/rep-share/pending', {

    headers: { 'Authorization': 'Bearer ' + t }

  })

  .then(function(r) { return r.ok ? r.json() : null; })

  .then(function(d) {

    var navRep = document.getElementById('nav-rep-att');

    var badge = document.getElementById('rep-badge');

    if (d && d.hasPending && d.session) {

      if (navRep) navRep.style.display = 'flex';

      if (badge) { badge.style.display = 'inline-block'; badge.textContent = '1'; }

      if (_currentView === 'rep-att') {

        renderRepPendingSession(d.session, d.students);

      }

    } else {

      if (badge) badge.style.display = 'none';

      if (_currentView === 'rep-att' && !_repSession) {

        var empty = document.getElementById('rep-empty-state');

        var area = document.getElementById('rep-session-area');

        if (empty) empty.style.display = 'block';

        if (area) area.style.display = 'none';

      }

    }

  })

  .catch(function(){});

}

function loadRepPendingSession(btn) {

  var t = TOKEN || sessionStorage.getItem('eams_token');

  if (!t) return;

  var isEmptyCheck = !!(btn && btn.closest && btn.closest('#rep-empty-state'));

  withBtn(btn, {
    busy: isEmptyCheck ? 'Checking…' : 'Refreshing…',
    done: isEmptyCheck ? 'Checked' : 'Refreshed'
  }, function() {
    return fetch('/api/rep-share/pending', {
      headers: { 'Authorization': 'Bearer ' + t }
    })
    .then(function(r) { return r.json().then(function(d) { return { ok: r.ok, d: d }; }); })
    .then(function(x) {
      var d = x.d;
      if (!x.ok || (d && d.error)) throw new Error((d && d.error) || 'Failed');
      if (d && d.hasPending && d.session) {
        renderRepPendingSession(d.session, d.students);
      } else {
        _repSession = null;
        _repStudents = [];
        var empty = document.getElementById('rep-empty-state');
        var area = document.getElementById('rep-session-area');
        if (empty) empty.style.display = 'block';
        if (area) area.style.display = 'none';
      }
      return d;
    });
  }).catch(function() {
    if (typeof dbToast === 'function') {
      dbToast(isEmptyCheck ? 'Unable to check for attendance requests right now. Give it another try.' : 'Checking for attendance requests didn’t work. Please try again in a moment.', 'error');
    }
  });

}

function renderRepPendingSession(session, students) {

  _repSession = session;

  _repStudents = students || [];

  _repMarkings = {};

  var empty = document.getElementById('rep-empty-state');

  var area = document.getElementById('rep-session-area');

  if (empty) empty.style.display = 'none';

  if (area) area.style.display = 'block';

  // Reset search / status filters for fresh session
  var searchInp = document.getElementById('rep-search-input');
  var searchClr = document.getElementById('rep-search-clear');
  if (searchInp) searchInp.value = '';
  if (searchClr) searchClr.hidden = true;
  window._repStatusFilter = 'All';
  document.querySelectorAll('#rep-filter-pills .rep-fpill').forEach(function(b) {
    b.classList.toggle('act', b.getAttribute('data-rep-filter') === 'All');
  });

  // Fill details

  var elClass = document.getElementById('rep-session-class');

  if (elClass) elClass.textContent = session.className || 'Class';

  var elSub = document.getElementById('rep-session-subject');

  if (elSub) elSub.textContent = session.subjectName || 'Subject';

  var elTea = document.getElementById('rep-session-teacher');

  if (elTea) elTea.textContent = session.teacherName || 'Faculty';

  var elHour = document.getElementById('rep-session-hour');

  var pNums = Array.isArray(session.periodNumbers) && session.periodNumbers.length > 1
    ? ('Periods ' + session.periodNumbers[0] + '–' + session.periodNumbers[session.periodNumbers.length - 1])
    : ('Period ' + (session.periodNumber || 1));

  if (elHour) elHour.textContent = pNums + (session.date ? ' (' + session.date + ')' : '');

  var elTopicRow = document.getElementById('rep-topic-row');
  var elTopic = document.getElementById('rep-session-topic');
  var topicStr = String(session.topic || '').trim();
  if (elTopicRow) elTopicRow.hidden = !topicStr;
  if (elTopic) elTopic.textContent = topicStr;

  var elTime = document.getElementById('rep-session-time');

  if (elTime) elTime.textContent = 'Delegated: ' + (session.notifiedAt ? new Date(session.notifiedAt).toLocaleTimeString() : (session.createdAt ? new Date(session.createdAt).toLocaleTimeString() : 'Just now'));

  // Assigned reps & Substitute Rep attribution (when Main Rep is absent)
  var repsList = Array.isArray(session.reps) && session.reps.length
    ? session.reps
    : (session.repStudentName ? [{ name: session.repStudentName, regNo: session.repRegNo || '', trackId: session.repStudentTrackId || '', isSubstitute: false }] : []);
  var myTid = (USER && USER.trackId) ? String(USER.trackId) : '';
  var myId = (USER && USER._id) ? String(USER._id) : '';
  var subReps = repsList.filter(function(r) { return Boolean(r && r.isSubstitute); });
  var mySub = subReps.find(function(r) {
    return (myTid && String(r.trackId || '') === myTid) || (myId && String(r.studentId || '') === myId);
  });

  var subBadge = document.getElementById('rep-sub-badge');
  if (subBadge) {
    subBadge.hidden = subReps.length === 0;
    subBadge.textContent = mySub ? 'Substitute Rep (You)' : 'Substitute Rep Active';
  }

  var subBanner = document.getElementById('rep-sub-banner');
  var subBannerText = document.getElementById('rep-sub-banner-text');
  if (subBanner && subBannerText) {
    if (mySub) {
      var origName = mySub.substituteForName || 'the main class rep';
      var reasonPart = mySub.reason ? (' (' + escapeHtml(mySub.reason) + ')') : '';
      subBannerText.innerHTML = '<b>You are acting as Substitute Rep</b> — covering for <b>' + escapeHtml(origName) + '</b>' + reasonPart + '. Please verify headcount carefully before submitting.';
      subBanner.hidden = false;
    } else if (subReps.length) {
      var summaryParts = subReps.map(function(sr) {
        var rTxt = sr.reason ? (' (' + escapeHtml(sr.reason) + ')') : '';
        return '<b>' + escapeHtml(sr.name || 'Substitute') + '</b> covering for <b>' + escapeHtml(sr.substituteForName || 'Main Rep') + '</b>' + rTxt;
      });
      subBannerText.innerHTML = '<b>Substituted Rep:</b> ' + summaryParts.join(' · ');
      subBanner.hidden = false;
    } else {
      subBanner.hidden = true;
      subBannerText.innerHTML = '';
    }
  }

  var repsBar = document.getElementById('rep-reps-bar');
  var repsHost = document.getElementById('rep-reps-list');
  if (repsBar && repsHost) {
    if (repsList.length) {
      repsHost.innerHTML = repsList.map(function(r) {
        var isSub = Boolean(r && r.isSubstitute);
        var isMe = (myTid && String(r.trackId || '') === myTid) || (myId && String(r.studentId || '') === myId);
        var roleText = isSub
          ? ('Substituted Rep' + (r.substituteForName ? ' · for ' + escapeHtml(r.substituteForName) : '') + (r.reason ? ' (' + escapeHtml(r.reason) + ')' : ''))
          : 'Main Class Rep';
        return '<span class="rep-person-chip' + (isSub ? ' is-sub' : '') + '">'
          + '<span class="rep-person-dot" aria-hidden="true"></span>'
          + '<b>' + escapeHtml(r.name || 'Rep') + (isMe ? ' (You)' : '') + '</b>'
          + '<small>' + roleText + '</small>'
          + '</span>';
      }).join('');
      repsBar.hidden = false;
    } else {
      repsBar.hidden = true;
      repsHost.innerHTML = '';
    }
  }

  // Initialize markings default to Present

  var tbody = document.getElementById('rep-student-tbody');

  if (!tbody) return;

  var html = '';

  _repStudents.forEach(function(stu, idx) {

    var tid = stu.trackId || stu._id;

    _repMarkings[tid] = {

      studentId: stu._id,

      studentTrackId: tid,

      regNo: stu.registerNo || '',

      studentName: stu.fullName || '',

      status: 'Present',

      remarks: ''

    };

    html += '<tr id="rep-row-' + escapeHtml(String(tid)) + '" data-rep-tid="' + escapeHtml(String(tid)) + '">'

      + '<td class="rep-td-idx">' + (idx + 1) + '</td>'

      + '<td class="rep-td-reg">' + escapeHtml(stu.registerNo || '—') + '</td>'

      + '<td class="rep-td-name">' + escapeHtml(stu.fullName || '—') + '</td>'

      + '<td class="rep-td-att">'

      + '  <div class="rep-seg" role="group" aria-label="Status for ' + escapeHtml(stu.fullName || 'student') + '">'

      + '    <button type="button" id="rep-btn-p-' + escapeHtml(String(tid)) + '"' + studentCall('setRepStatus', [tid, 'Present']) + ' class="btn-rep-status act-present" aria-pressed="true">P</button>'

      + '    <button type="button" id="rep-btn-a-' + escapeHtml(String(tid)) + '"' + studentCall('setRepStatus', [tid, 'Absent']) + ' class="btn-rep-status" aria-pressed="false">A</button>'

      + '    <button type="button" id="rep-btn-od-' + escapeHtml(String(tid)) + '"' + studentCall('setRepStatus', [tid, 'OD']) + ' class="btn-rep-status" aria-pressed="false">OD</button>'

      + '  </div>'

      + '</td>'

      + '<td>'

      + '  <input type="text" class="rep-remark-input" id="rep-remark-' + escapeHtml(String(tid)) + '" data-rep-remark="' + escapeHtml(String(tid)) + '" placeholder="Optional remark" value=""' + studentCall('updateRepRemark', [tid], 'change') + '>'

      + '</td>'

      + '</tr>';

  });

  tbody.innerHTML = html;

  bindRepToolbarEvents();
  updateRepStats();
  repDraftStart();

}

function bindRepToolbarEvents() {
  var inp = document.getElementById('rep-search-input');
  var clr = document.getElementById('rep-search-clear');
  if (inp && !inp.dataset.bound) {
    inp.dataset.bound = '1';
    inp.addEventListener('input', function() {
      if (clr) clr.hidden = !inp.value.length;
      filterRepRows();
    });
  }
  if (clr && !clr.dataset.bound) {
    clr.dataset.bound = '1';
    clr.addEventListener('click', function() {
      if (inp) { inp.value = ''; inp.focus(); }
      clr.hidden = true;
      filterRepRows();
    });
  }
  var pills = document.getElementById('rep-filter-pills');
  if (pills && !pills.dataset.bound) {
    pills.dataset.bound = '1';
    pills.addEventListener('click', function(e) {
      var btn = e.target && e.target.closest ? e.target.closest('.rep-fpill') : null;
      if (!btn) return;
      window._repStatusFilter = btn.getAttribute('data-rep-filter') || 'All';
      pills.querySelectorAll('.rep-fpill').forEach(function(b) {
        b.classList.toggle('act', b === btn);
      });
      filterRepRows();
    });
  }
}

function filterRepRows() {
  var tbody = document.getElementById('rep-student-tbody');
  if (!tbody) return;
  var inp = document.getElementById('rep-search-input');
  var q = inp ? String(inp.value || '').trim().toLowerCase() : '';
  var stFilter = window._repStatusFilter || 'All';
  var visibleCount = 0;

  tbody.querySelectorAll('tr[data-rep-tid]').forEach(function(tr) {
    var tid = tr.getAttribute('data-rep-tid');
    var m = _repMarkings[tid];
    var matchStatus = stFilter === 'All' || (m && m.status === stFilter);
    var matchSearch = !q || (m && (
      String(m.studentName || '').toLowerCase().indexOf(q) !== -1 ||
      String(m.regNo || '').toLowerCase().indexOf(q) !== -1
    ));
    var show = matchStatus && matchSearch;
    tr.style.display = show ? '' : 'none';
    if (show) visibleCount++;
  });

  var emptyRow = document.getElementById('rep-no-match-row');
  if (visibleCount === 0) {
    if (!emptyRow) {
      emptyRow = document.createElement('tr');
      emptyRow.id = 'rep-no-match-row';
      emptyRow.innerHTML = '<td colspan="5" class="rep-no-match">No students match the current search or filter.</td>';
      tbody.appendChild(emptyRow);
    }
  } else if (emptyRow) {
    emptyRow.remove();
  }
}


// ── Rep Share shared draft: both reps edit one draft. Each change is pushed (batched) and the other rep's changes are polled. ──
var _repDraftTimer = null, _repQueue = {}, _repFlush = null, _repLocalAt = {}, _repApplying = false;
function repDraftId() { return _repSession ? (_repSession.sessionTrackId || _repSession._id) : ''; }
function repAuthHeaders() { var t = TOKEN || sessionStorage.getItem('eams_token'); return { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + t }; }
function repDraftPush(tid, status, remarks) {
  if (_repApplying || !_repSession) return;
  _repLocalAt[tid] = Date.now();
  var prev = _repQueue[tid] || {};
  _repQueue[tid] = {
    status: /^a/i.test(status) ? 'Absent' : 'Present', // on-duty counts as present; the server locks real on-duty students anyway
    remarks: remarks !== undefined ? String(remarks || '') : (prev.remarks !== undefined ? prev.remarks : (_repMarkings[tid] ? String(_repMarkings[tid].remarks || '') : ''))
  };
  if (_repFlush) clearTimeout(_repFlush);
  _repFlush = setTimeout(function () {
    var marks = Object.keys(_repQueue).map(function (k) {
      var item = _repQueue[k];
      return { studentTrackId: k, status: item.status, remarks: item.remarks || '' };
    });
    _repQueue = {}; _repFlush = null;
    if (!marks.length || !_repSession) return;
    withBtn(null, {
      busy: 'Saving…',
      done: 'Saved'
    }, function () {
      return fetch('/api/rep-share/draft/' + encodeURIComponent(repDraftId()), { method: 'PUT', headers: repAuthHeaders(), body: JSON.stringify({ marks: marks }) })
        .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
        .then(function (x) {
          if (!x.ok || (x.d && x.d.error)) throw new Error((x.d && x.d.error) || 'Failed');
          return x.d;
        });
    }).catch(function (_dbErr) {
      if (typeof dbToast === 'function') dbToast('We couldn’t save the attendance draft just now', 'error', _dbErr);
    });
  }, 400);
}
function repDraftApply(draft) {
  _repApplying = true;
  try {
    (draft || []).forEach(function (e) {
      var tid = e.studentTrackId;
      if (!_repMarkings[tid] || (_repLocalAt[tid] && Date.now() - _repLocalAt[tid] < 5000)) return;
      var want = e.status === 'Absent' ? 'Absent' : 'Present';
      if (_repMarkings[tid].status !== want && !(want === 'Present' && _repMarkings[tid].status === 'OD')) window.setRepStatus(tid, want);
      // BUG-096: Sync saved remarks across reloads and between class reps
      if (e.remarks !== undefined && String(_repMarkings[tid].remarks || '') !== String(e.remarks || '')) {
        _repMarkings[tid].remarks = String(e.remarks || '');
        var rInput = document.querySelector('[data-rep-remark="' + tid + '"], #rep-remark-' + tid);
        if (rInput && document.activeElement !== rInput) rInput.value = _repMarkings[tid].remarks;
      }
    });
  } finally { _repApplying = false; }
}
function repDraftPoll() {
  if (!_repSession || _currentView !== 'rep-att') { repDraftStop(); return; }
  fetch('/api/rep-share/session/' + encodeURIComponent(repDraftId()), { headers: repAuthHeaders() })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d || !d.session) return;
      if (d.session.status === 'rejected') { toast('The teacher cancelled this request.', 'info'); repDraftStop(); loadRepPendingSession(); return; }
      if (d.session.status === 'submitted') { toast('Attendance was submitted for the teacher to review.', 'info'); repDraftStop(); _repSession = null; loadRepPendingSession(); return; }
      repDraftApply(d.draft);
    }).catch(function () {});
}
function repDraftStart() { repDraftStop(); repDraftPoll(); _repDraftTimer = setInterval(repDraftPoll, 4000); }
function repDraftStop() { if (_repDraftTimer) clearInterval(_repDraftTimer); _repDraftTimer = null; }

window.setRepStatus = function(tid, status) {

  if (!_repMarkings[tid]) return;

  _repMarkings[tid].status = status;

  var row = document.getElementById('rep-row-' + tid);
  if (row) {
    row.classList.toggle('is-absent', status === 'Absent');
    row.classList.toggle('is-od', status === 'OD');
  }

  var btnP = document.getElementById('rep-btn-p-' + tid);

  var btnA = document.getElementById('rep-btn-a-' + tid);

  var btnOD = document.getElementById('rep-btn-od-' + tid);

  if (btnP) {
    btnP.classList.toggle('act-present', status === 'Present');
    btnP.setAttribute('aria-pressed', String(status === 'Present'));
  }

  if (btnA) {
    btnA.classList.toggle('act-absent', status === 'Absent');
    btnA.setAttribute('aria-pressed', String(status === 'Absent'));
  }

  if (btnOD) {
    btnOD.classList.toggle('act-od', status === 'OD');
    btnOD.setAttribute('aria-pressed', String(status === 'OD'));
  }

  if (window._repStatusFilter && window._repStatusFilter !== 'All') filterRepRows();
  updateRepStats();
  repDraftPush(tid, status);

};

window.updateRepRemark = function(tid, val) {

  if (_repMarkings[tid]) {

    _repMarkings[tid].remarks = String(val || '').trim();
    repDraftPush(tid, _repMarkings[tid].status, _repMarkings[tid].remarks);

  }

};

window.markAllRep = function(status) {

  Object.keys(_repMarkings).forEach(function(tid) {

    window.setRepStatus(tid, status);

  });

};

function updateRepStats() {

  var total = _repStudents.length;

  var elTot = document.getElementById('rep-cnt-total');

  if (elTot) elTot.textContent = total;

  // Marked present/absent/OD counts are intentionally not displayed on the client.
  // The server verifies the physical headcount on submit.
  var elSummary = document.getElementById('rep-summary-text');

  if (elSummary) elSummary.textContent = total + ' Student' + (total === 1 ? '' : 's') + ' in Roster';

  var elSummarySub = document.getElementById('rep-summary-sub');

  if (elSummarySub) elSummarySub.textContent = 'Count students physically in the room — verified server-side on submit.';

}

window.openRepConfirmModal = function() {

  var inp = document.getElementById('input-rep-headcount');

  if (inp) {

    inp.value = '';

    inp.style.borderColor = 'var(--br)';

  }

  var err = document.getElementById('rep-headcount-err');

  if (err) { err.style.display = 'none'; err.textContent = ''; }

  var btn = document.getElementById('btn-rep-final-submit');

  if (btn) btn.disabled = true;

  openModal('modal-rep-confirm');

};

window.validateRepHeadcount = function() {

  var inp = document.getElementById('input-rep-headcount');

  var err = document.getElementById('rep-headcount-err');

  var btn = document.getElementById('btn-rep-final-submit');

  if (!inp || !err || !btn) return;

  var val = inp.value.trim();

  if (val === '') {

    err.style.display = 'none';
    err.textContent = '';

    btn.disabled = true;

    inp.style.borderColor = 'var(--br)';

    return;

  }

  var count = Number(val);

  if (!Number.isInteger(count) || count < 0 || count > _repStudents.length) {

    err.style.display = 'block';

    err.textContent = 'Enter a whole number between 0 and ' + _repStudents.length + '.';

    inp.style.borderColor = '#dc2626';

    btn.disabled = true;

  } else {

    err.style.display = 'none';
    err.textContent = '';

    inp.style.borderColor = 'var(--gM, #2e7d32)';

    btn.disabled = false;

  }

};

window.submitRepConfirmedAttendance = function() {

  if (!_repSession) {

    toast('No active delegation found', 'error');

    return;

  }

  var records = Object.keys(_repMarkings).map(function(tid) {
    return _repMarkings[tid];
  });

  var inp = document.getElementById('input-rep-headcount');

  var val = inp ? inp.value.trim() : '';
  var count = Number(val);

  if (val === '' || !Number.isInteger(count) || count < 0 || count > _repStudents.length) {

    toast('Enter a valid whole number for students in the classroom.', 'error');

    return;

  }

  var btn = document.getElementById('btn-rep-final-submit');

  var t = TOKEN || sessionStorage.getItem('eams_token');

  withBtn(btn, {
    busy: 'Verifying & Submitting…',
    done: 'Attendance Submitted',
    doneMs: 700,
    onDone: function() {
      closeModal('modal-rep-confirm');

      _repSession = null;

      _repStudents = [];

      _repMarkings = {};

      var empty = document.getElementById('rep-empty-state');

      var area = document.getElementById('rep-session-area');

      if (empty) empty.style.display = 'block';

      if (area) area.style.display = 'none';

      var badge = document.getElementById('rep-badge');

      if (badge) badge.style.display = 'none';

      showView('dashboard');
    }
  }, function() {
    return fetch('/api/rep-share/submit/' + (_repSession.sessionTrackId || _repSession._id), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + t
      },
      body: JSON.stringify({
        // the server takes only these two fields; on-duty counts as present, as in the shared draft
        records: records.map(function(r) { return { studentTrackId: r.studentTrackId, status: r.status === 'Absent' ? 'Absent' : 'Present' }; }),
        repConfirmedCount: count
      })
    })
    .then(function(res) { return res.json().then(function(data) { return { ok: res.ok, data: data }; }); })
    .then(function(x) {
      var data = x.data;
      if (!x.ok || !data || data.error) {
        throw new Error((data && data.error) || 'Failed');
      }
      repDraftStop();
      return data;
    });
  }).catch(function(_dbErr) {
    var errEl = document.getElementById('rep-headcount-err');
    if (errEl) {
      errEl.style.display = 'block';
      errEl.textContent = (_dbErr && _dbErr.message) ? _dbErr.message : 'Physical headcount verification failed. Please recount and try again.';
    }
    if (inp) inp.style.borderColor = '#dc2626';
    if (typeof dbToast === 'function') dbToast('The attendance wasn’t submitted', 'error', _dbErr);
  });

};

// : Quick Pass polled via /api/student/pulse

// : Rep share polled via /api/student/pulse

// ── Student Trust Profile & Gating ─

function loadStudentTrustProfile() {

  if (!TOKEN) return;

  Promise.resolve(_settingsPromise).catch(function() { return null; }).then(function() {
    var chipEl0 = document.getElementById('st-trust-chip');
    var banner0 = document.getElementById('st-trust-lock-banner');
    var pages0 = window._pubSettings && window._pubSettings.pages;
    var trustHiddenNow = (window.Guard && typeof window.Guard.isPageHidden === 'function' && window.Guard.isPageHidden('pageTrust')) ||
      Boolean(pages0 && (pages0.pageTrust === 'hidden' || pages0.pageTrust === false));
    if (trustHiddenNow) {
      if (chipEl0) { chipEl0.hidden = true; chipEl0.style.display = 'none'; }
      if (banner0) { banner0.hidden = true; banner0.style.display = 'none'; }
      return;
    }

  fetch('/api/trust/me', {

    headers: { 'Authorization': 'Bearer ' + TOKEN, 'Accept': 'application/json' }

  })

  .then(function(r) { return r.json(); })

  .then(function(data) {

    if (!data || !data.ok) return;

    window._studentTrustData = data;

    // Update Topbar Chip

    var chipEl = document.getElementById('st-trust-chip');

    var iconEl = document.getElementById('st-trust-icon');

    var textEl = document.getElementById('st-trust-text');

    var trustHidden = (window.Guard && typeof window.Guard.isPageHidden === 'function' && window.Guard.isPageHidden('pageTrust')) ||
      Boolean(window._pubSettings && window._pubSettings.pages && (window._pubSettings.pages.pageTrust === 'hidden' || window._pubSettings.pages.pageTrust === false));

    if (chipEl && trustHidden) {
      chipEl.hidden = true;
      chipEl.style.display = 'none';
    } else if (chipEl && iconEl && textEl) {

      chipEl.hidden = false;
      chipEl.style.display = 'inline-flex';

      var band = (data.band || 'normal').toUpperCase();

      if (data.isLocked) {

        iconEl.textContent = '🔒';

        textEl.textContent = 'Locked · Trust ' + data.score;

        chipEl.style.background = '#fef2f2';

        chipEl.style.borderColor = '#fecaca';

        chipEl.style.color = '#991b1b';

      } else if (!data.deviceRegistered) {

        iconEl.textContent = '⚠';

        textEl.textContent = 'Unregistered Phone · Trust ' + data.score;

        chipEl.style.background = '#fffbeb';

        chipEl.style.borderColor = '#fde68a';

        chipEl.style.color = '#b45309';

      } else {

        iconEl.textContent = '📱';

        textEl.textContent = 'Registered Phone · Trust ' + data.score + ' (' + band + ')';

        chipEl.style.background = '#f0fdf4';

        chipEl.style.borderColor = '#bbf7d0';

        chipEl.style.color = '#166534';

      }

    }

    // Dashboard Lock / Low Trust Gating

    var banner = document.getElementById('st-trust-lock-banner');

    var bannerTitle = document.getElementById('st-lock-banner-title');

    var bannerDesc = document.getElementById('st-lock-banner-desc');

    if (banner && trustHidden) {
      banner.hidden = true;
      banner.style.display = 'none';
    } else if (data.isLocked || data.score < 40) {

      if (banner) {

        banner.style.display = 'flex';

        if (data.isLocked) {

          bannerTitle.textContent = 'Self-Attendance Locked';

          var until = data.lockedUntil ? new Date(data.lockedUntil).toLocaleDateString() : 'N/A';

          bannerDesc.textContent = 'Your self-attendance is locked until ' + until + '. Reason: ' + (data.lockReason || 'Administrative lock') + '. Please meet your Class Advisor or Department Admin.';

        } else {

          bannerTitle.textContent = 'Self-Attendance Disabled (Trust < 40)';

          bannerDesc.textContent = 'Your trust score (' + data.score + ') is below 40. Self-attendance is disabled. Attendance must be marked manually by your teacher.';

        }

      }

      // Disable Mark Attendance button in sidebar and active session banner

      var markAttNav = document.getElementById('nav-mark-att');

      if (markAttNav) {

        markAttNav.style.opacity = '0.5';

        markAttNav.style.cursor = 'not-allowed';

        markAttNav.setAttribute('aria-disabled', 'true');

        markAttNav.setAttribute('data-disabled-title', 'Self-attendance locked');

        markAttNav.setAttribute('data-disabled-reason', 'Self-attendance is currently disabled due to a low trust score or administrative lock.');

        markAttNav.onclick = function (e) {

          e.preventDefault();

          if (typeof dbToast === 'function') dbToast('Self-attendance is currently disabled due to a low trust score or administrative lock.', 'error');

        };

      }

    } else {

      if (banner) banner.style.display = 'none';

    }

  })

  .catch(function(err) {

    console.warn('[Student Trust Profile Warn]:', err);

  });

  });

}

window.loadStudentTrustProfile = loadStudentTrustProfile;

loadStudentTrustProfile();

// : Trust profile loaded on demand

// ══ CONSOLIDATED STUDENT PULSE POLLER ═════════════════════════
var _pulseTimer = null;
// Every open student page asks at this pace, so it sets most of the server's load. A Quick Pass runs for two minutes,
// and the page also asks at once when it is opened or brought back to the front.
var _pulseInterval = 30000; // ms
var _pulseBackoff = _pulseInterval;
var _isPulsing = false;

function applyPulseData(d) {
  if (!d) return;

  // Live Session
  var live = d.liveSession || {};
  var cont = document.getElementById('live-session-container');
  if (cont) {
    if (live.active) {
      activeLiveSessionId = live.sessionId;
      if (live.alreadyMarked) {
        cont.innerHTML = '<div style="background:#f0fdfa;border:1.5px solid #5eead4;border-radius:14px;padding:14px 18px;margin-bottom:18px;display:flex;align-items:center;gap:12px;">'
          + '<span style="font-size:24px;"><re-icon icon="check-circle"></re-icon></span>'
          + '<div style="flex:1;"><div style="font-size:13px;font-weight:700;color:#0f766e;">Attendance Marked</div><div style="font-size:11.5px;color:#115e59;margin-top:2px;">You have successfully marked your attendance for ' + escapeHtml(live.subjectName || 'Current Lecture') + '.</div></div>'
          + '</div>';
      } else {
        cont.innerHTML = '<div style="background:#fdf4ff;border:1.5px solid #f0abfc;border-radius:14px;padding:14px 18px;margin-bottom:18px;display:flex;align-items:center;gap:12px;">'
          + '<span style="font-size:24px;"><re-icon icon="radio"></re-icon></span>'
          + '<div style="flex:1;"><div style="font-size:13px;font-weight:700;color:#86198f;">Live Class Active: ' + escapeHtml(live.subjectName || 'Current Lecture') + '</div><div style="font-size:11.5px;color:#701a75;margin-top:2px;">Enter the passcode shown by your teacher to mark attendance.</div></div>'
          + '<input type="text" id="live-passcode" placeholder="----" maxlength="4" style="width:70px;text-align:center;font-size:18px;font-weight:bold;letter-spacing:3px;padding:8px;border:1px solid #f0abfc;border-radius:8px;">'
          + '<button' + studentCall('submitLiveSession') + ' style="padding:10px 16px;border-radius:10px;background:#d946ef;border:none;color:#fff;font-size:12px;font-weight:700;cursor:pointer;margin-left:8px;">Mark</button>'
          + '</div>';
      }
    } else {
      activeLiveSessionId = null;
      cont.innerHTML = '';
    }
  }

  // Quick Pass (BUG-094: always show check-in banner or clear reason whenever a pass is open)
  var qp = d.quickPass || {};
  var qpBanner = document.getElementById('st-active-session-banner');
  if (qpBanner) {
    if (qp.active) {
      qpBanner.style.display = 'flex';
      var title = document.getElementById('st-banner-title');
      var desc = document.getElementById('st-banner-desc');
      var qpSubName = qp.subjectName || (qp.session && qp.session.subjectName) || 'Current Lecture';
      var curRot = qp.currentRotation || (qp.session && qp.session.currentRotation) || 1;
      var totRot = qp.totalRotations || (qp.session && qp.session.totalRotations) || 2;
      if (qp.alreadyMarked) {
        if (title) title.innerHTML = '<re-icon icon="check-circle"></re-icon> Quick Pass Recorded: ' + escapeHtml(qpSubName);
        if (desc) desc.textContent = 'Your attendance for this Quick Pass session is already recorded.';
      } else if (qp.blockedReason) {
        if (title) title.innerHTML = '<re-icon icon="alert-triangle"></re-icon> Quick Pass Active: ' + escapeHtml(qpSubName);
        if (desc) desc.textContent = String(qp.blockedReason);
      } else {
        if (title) title.innerHTML = '<re-icon icon="bolt"></re-icon> Quick Pass Attendance Active: ' + escapeHtml(qpSubName);
        if (desc) desc.textContent = 'Rotation ' + curRot + ' of ' + totRot + ' is running. Click to enter the code and mark your presence.';
      }
    } else {
      qpBanner.style.display = 'none';
    }
  }

  // Class Rep Share
  var rep = d.repShare || {};
  var navRep = document.getElementById('nav-rep-att');
  var repBadge = document.getElementById('rep-badge');
  if (rep.hasPending) {
    if (navRep) navRep.style.display = 'flex';
    if (repBadge) { repBadge.style.display = 'inline-block'; repBadge.textContent = '1'; }
    if (_currentView === 'rep-att' && !_repDraftTimer) { // an open list updates itself (repDraftPoll); drawing it again would set everyone back to Present
      loadRepPendingSession();
    }
  } else {
    if (repBadge) repBadge.style.display = 'none';
  }

}

function runStudentPulse() {
  if (_isPulsing) return;
  var t = TOKEN || sessionStorage.getItem('eams_token');
  if (!t) return;
  _isPulsing = true;

  api('/api/student/pulse')
    .then(function(d) {
      _isPulsing = false;
      _pulseBackoff = _pulseInterval;
      applyPulseData(d);
    })
    .catch(function(err) {
      _isPulsing = false;
      _pulseBackoff = Math.min(_pulseBackoff * 1.5, 60000);
      console.warn('[Student Pulse Poller Warn]:', err.message);
    });
}

function scheduleNextPulse() {
  clearTimeout(_pulseTimer);
  if (document.hidden) return;
  _pulseTimer = setTimeout(function() {
    runStudentPulse();
    scheduleNextPulse();
  }, _pulseBackoff);
}

function startPulsePoller() {
  clearTimeout(_pulseTimer);
  scheduleNextPulse();
}

function stopPulsePoller() {
  clearTimeout(_pulseTimer);
}

// VisibilityChange listener
document.addEventListener('visibilitychange', function() {
  if (document.hidden) {
    stopPulsePoller();
  } else {
    _pulseBackoff = _pulseInterval;
    runStudentPulse();
    startPulsePoller();
  }
});


// ── Delegated & Direct Event Listeners (Invariant S7: Zero Inline Handlers) ──

// ══ TIMETABLE & SELF-PERIOD ABSENCE ═════════════════════════════════

var _stTimetableData = null;
var _activeTimetableDay = 'Today';
var _activeTimetableMode = 'week'; // 'week' | 'day'

async function loadStudentTimetable(silent, triggerBtn) {
  var container = document.getElementById('timetable-main-content');
  if (!silent && container) {
    container.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.timetable() : '<div class="loading-screen"><div class="spinner"></div><div style="font-size:13px;color:var(--tmu);">Loading your class timetable…</div></div>';
  }
  var errMsg = triggerBtn && triggerBtn.classList && triggerBtn.classList.contains('btn-pri')
    ? 'Unable to load your timetable right now. Please try again in a moment.'
    : 'We couldn’t load your timetable just now. Try again, or reload the page if it keeps happening.';

  try {
    var res = await api('/api/student/timetable');
    if (!res || !res.ok || !res.data) {
      if (!silent && container) {
        container.innerHTML = '<div style="text-align:center;padding:48px 20px;color:#dc2626;"><re-icon icon="alert-triangle" size="32"></re-icon><h3 style="margin-top:12px;">Failed to load timetable</h3><p style="color:var(--tmu);font-size:12px;">' + escapeHtml(res?.error || 'Unknown error') + '</p><button class="btn-pri" data-action="refresh-student-timetable" style="margin-top:12px;">Retry</button></div>';
      }
      if (!silent && typeof dbToast === 'function') dbToast(errMsg, 'error');
      return;
    }

    _stTimetableData = res.data;
    renderDashboardCurrentSlot(_stTimetableData);
    if (container && (!silent || _currentView === 'timetable')) {
      renderTimetablePage(_stTimetableData);
    }
  } catch (err) {
    console.error('[Student Timetable Error]:', err);
    if (!silent && container) {
      if (window.MxmReadOnly && typeof window.MxmReadOnly.mount === 'function') {
        container.innerHTML = '<div id="st-mxm-readonly-root"></div>';
        var roEl = document.getElementById('st-mxm-readonly-root');
        if (roEl) window.MxmReadOnly.mount(roEl, { portal: 'student', defaultScreen: window.matchMedia('(max-width: 768px)').matches ? 'day' : 'month' }); // a month does not fit a phone
        return;
      }
      container.innerHTML = '<div style="text-align:center;padding:48px 20px;color:#dc2626;"><re-icon icon="alert-triangle" size="32"></re-icon><h3 style="margin-top:12px;">Unable to fetch timetable</h3><p style="color:var(--tmu);font-size:12px;">Check your connection or try again later.</p><button class="btn-pri" data-action="refresh-student-timetable" style="margin-top:12px;">Retry</button></div>';
    }
    if (!silent && typeof dbToast === 'function') dbToast(errMsg, 'error');
  }
}
window.loadStudentTimetable = loadStudentTimetable;

function formatSubjectDisplay(slot) {
  if (!slot) return 'Lecture';
  var sub = slot.subject || slot.subjectName || '';
  if (!sub || /^[0-9a-fA-F]{24}$/.test(String(sub).trim())) {
    if (slot.subjectCode) return slot.subjectCode;
    var cached = window._masterData && window._masterData.subjects ? window._masterData.subjects.find(function(s) {
      return String(s._id) === String(slot.subjectId || sub);
    }) : null;
    if (cached) return cached.name || cached.subjectName || cached.code || 'Subject';
    return slot.type ? (slot.type + ' Session') : 'Class Session';
  }
  return sub;
}

function renderDashboardCurrentSlot(data) {
  var banner = document.getElementById('st-current-slot-banner');
  if (!banner || !data) return;

  var current = data.currentSlot;
  var next = data.nextSlot;
  var isHoliday = data.isHoliday;
  var holidayReason = data.holidayReason;
  var cls = data.class || {};

  var html = '';

  if (isHoliday) {
    html = '<div class="live-slot-card" style="border-left:5px solid #3b82f6;background:linear-gradient(135deg, #eff6ff 0%, #fff 100%);">'
      + '<div class="live-slot-hd">'
      + '  <div class="live-slot-status" style="color:#1d4ed8;"><re-icon icon="calendar"></re-icon> Institutional Holiday / Day Off</div>'
      + '  <span class="badge" style="background:#dbeafe;color:#1e40af;font-size:11px;font-weight:700;">' + escapeHtml(data.currentDay || 'Today') + '</span>'
      + '</div>'
      + '<div style="font-size:15px;font-weight:700;color:var(--td);">' + escapeHtml(holidayReason || 'Classes are suspended today') + '</div>'
      + '<div style="font-size:12px;color:var(--tmu);margin-top:4px;">No academic sessions scheduled for today. Enjoy your day off!</div>'
      + '</div>';
    banner.innerHTML = html;
    return;
  }

  if (!current && (!data.todaySchedule || data.todaySchedule.length === 0)) {
    html = '<div class="live-slot-card">'
      + '<div class="live-slot-hd">'
      + '  <div class="live-slot-status" style="color:var(--tmu);"><re-icon icon="calendar-x"></re-icon> No Lectures Scheduled</div>'
      + '  <span class="badge" style="background:var(--gLt);color:var(--gD);font-size:11px;font-weight:700;">' + escapeHtml(data.currentDay || 'Today') + '</span>'
      + '</div>'
      + '<div style="font-size:14px;font-weight:600;color:var(--td);">No lectures scheduled for your section today.</div>'
      + '<div style="margin-top:10px;"><button class="btn-out bsm" data-action="show-view" data-view="timetable"><re-icon icon="calendar-days" size="13"></re-icon> View Full Timetable</button></div>'
      + '</div>';
    banner.innerHTML = html;
    return;
  }

  var isOngoing = current && current.status === 'ongoing';
  var isBreak = current && current.isBreak;
  var cardClass = isOngoing ? 'live-slot-card ongoing' : 'live-slot-card';

  var statusBadge = '';
  if (isOngoing) {
    statusBadge = '<div class="live-slot-status" style="color:#15803d;"><span class="live-dot"></span> Live Lecture Ongoing</div>';
  } else if (isBreak) {
    statusBadge = '<div class="live-slot-status" style="color:#0284c7;"><re-icon icon="coffee"></re-icon> ' + escapeHtml(current.label || 'Interval') + '</div>';
  } else if (next) {
    statusBadge = '<div class="live-slot-status" style="color:#b45309;"><re-icon icon="clock"></re-icon> Next Upcoming Lecture</div>';
  } else {
    statusBadge = '<div class="live-slot-status" style="color:var(--tmu);"><re-icon icon="check-circle"></re-icon> College Hours Concluded</div>';
  }

  var displaySlot = current || next;

  html = '<div class="' + cardClass + '">';
  html += '  <div class="live-slot-hd">'
    + statusBadge
    + '    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">'
    + (displaySlot?.isSelfAbsent ? '<span class="badge badge-danger" style="font-weight:700;font-size:11px;"><re-icon icon="user-x" size="12"></re-icon> Self-Marked Absent</span>' : '')
    + '      <button class="btn-xs btn-out" data-action="open-self-absent" ' + (displaySlot?.period ? 'data-period="' + displaySlot.period + '"' : '') + ' style="border-color:#fca5a5;color:#dc2626;background:#fff5f5;font-weight:700;">'
    + '        <re-icon icon="user-x" size="12"></re-icon> Self Period Absent'
    + '      </button>'
    + '      <button class="btn-xs btn-out" data-action="show-view" data-view="timetable" style="font-weight:600;">'
    + '        <re-icon icon="calendar-days" size="12"></re-icon> View Full Timetable'
    + '      </button>'
    + '    </div>'
    + '  </div>';

  if (displaySlot && !isBreak) {
    var periodLabel = displaySlot.label || ('Period ' + displaySlot.period);
    var timeRange = (displaySlot.start && displaySlot.end) ? (displaySlot.start + ' – ' + displaySlot.end) : '';
    var subBadge = displaySlot.isLab ? '<span class="tt-badge-lab">Laboratory</span>' : '<span class="tt-badge-theory">Theory</span>';
    var teacherStr = displaySlot.teacher || 'Assigned Faculty';
    if (displaySlot.isSubstituted) {
      teacherStr += ' <span style="color:#d97706;font-size:11px;font-weight:700;">(Substitute)</span>';
    }

    html += '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;">'
      + '  <div style="flex:1;min-width:220px;">'
      + '    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">'
      + '      <span style="font-size:16px;font-weight:800;color:var(--td);">' + escapeHtml(formatSubjectDisplay(displaySlot)) + '</span>'
      + subBadge
      + (displaySlot.isCancelled ? '<span class="badge badge-danger">Cancelled</span>' : '')
      + '    </div>'
      + '    <div style="display:flex;align-items:center;gap:14px;margin-top:8px;font-size:12.5px;color:var(--tmu);flex-wrap:wrap;">'
      + '      <span><re-icon icon="timer" size="14"></re-icon> <strong>' + escapeHtml(periodLabel) + '</strong> (' + escapeHtml(timeRange) + ')</span>'
      + '      <span><re-icon icon="map-pin" size="14"></re-icon> <strong>' + escapeHtml(displaySlot.room || 'Classroom') + '</strong></span>'
      + '      <span><re-icon icon="teacher" size="14"></re-icon> ' + teacherStr + '</span>'
      + '    </div>'
      + (displaySlot.note ? '<div style="font-size:11.5px;color:#d97706;margin-top:6px;font-weight:600;"><re-icon icon="info" size="12"></re-icon> ' + escapeHtml(displaySlot.note) + '</div>' : '')
      + '  </div>';

    if (next && next !== displaySlot) {
      html += '  <div style="background:var(--gP);border:1px solid var(--br);border-radius:10px;padding:8px 12px;font-size:11.5px;min-width:180px;">'
        + '    <div style="font-size:10px;font-weight:700;color:var(--tmu);text-transform:uppercase;">Next Lecture</div>'
        + '    <div style="font-weight:700;color:var(--td);margin-top:2px;">' + escapeHtml(formatSubjectDisplay(next)) + '</div>'
        + '    <div style="color:var(--tmu);font-size:11px;">P' + next.period + ' · ' + escapeHtml(next.room || '') + ' · ' + escapeHtml(next.start || '') + '</div>'
        + '  </div>';
    }

    html += '</div>';
  } else if (isBreak) {
    html += '<div style="font-size:15px;font-weight:700;color:var(--td);">' + escapeHtml(current.label) + ' (' + escapeHtml(current.start) + ' – ' + escapeHtml(current.end) + ')</div>';
    if (next) {
      html += '<div style="font-size:12px;color:var(--tmu);margin-top:4px;">Next class resumes at <strong>' + escapeHtml(next.start) + '</strong>: ' + escapeHtml(formatSubjectDisplay(next)) + ' (Period ' + next.period + ') in <strong>' + escapeHtml(next.room) + '</strong> with ' + escapeHtml(next.teacher) + '.</div>';
    }
  } else {
    html += '<div style="font-size:14px;color:var(--tmu);">All lecture sessions for today have concluded. You can check upcoming classes in the full timetable.</div>';
  }

  // Quick strip of today's periods
  if (data.todaySchedule && data.todaySchedule.length > 0) {
    html += '<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--brl);display:flex;align-items:center;gap:6px;overflow-x:auto;padding-bottom:4px;">';
    html += '  <span style="font-size:10.5px;font-weight:700;color:var(--tdi);text-transform:uppercase;white-space:nowrap;margin-right:4px;">Today:</span>';
    data.todaySchedule.forEach(function(s) {
      var isCurr = isOngoing && current && current.period === s.period;
      var pillStyle = isCurr
        ? 'background:var(--gD);color:#fff;border-color:var(--gD);'
        : (s.isSelfAbsent ? 'background:#fee2e2;color:#991b1b;border-color:#fca5a5;' : 'background:var(--gP);color:var(--td);border-color:var(--br);');

      var sName = formatSubjectDisplay(s);
      html += '<div style="display:inline-flex;align-items:center;gap:4px;padding:4px 8px;border-radius:8px;border:1px solid;font-size:11px;font-weight:600;white-space:nowrap;' + pillStyle + '" title="' + escapeHtml(sName + ' (' + (s.room || '—') + ')') + '">'
        + '<span>P' + s.period + '</span>'
        + '<span style="opacity:.75;">·</span>'
        + '<span>' + escapeHtml(sName.slice(0, 10)) + '</span>'
        + (s.isSelfAbsent ? '<span style="font-size:9px;background:#dc2626;color:#fff;padding:1px 4px;border-radius:4px;margin-left:2px;">AB</span>' : '')
        + '</div>';
    });
    html += '</div>';
  }

  html += '</div>';
  banner.innerHTML = html;
}

function renderTimetablePage(data) {
  var container = document.getElementById('timetable-main-content');
  if (!container || !data) return;

  var cls = data.class || {};
  var timingSet = data.timingSet || {};
  var periods = timingSet.periods || [];
  var slots = data.slots || [];
  var currentDay = data.currentDay || 'Monday';
  var isHoliday = data.isHoliday;
  var holidayReason = data.holidayReason;
  var selfAbsences = data.selfAbsences || [];

  var dayList = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var activeDay = _activeTimetableDay === 'Today' ? currentDay : _activeTimetableDay;
  if (!dayList.includes(activeDay)) activeDay = 'Monday';

  var html = '';

  // Hero
  html += '<div class="tt-hero">'
    + '  <div>'
    + '    <h1 class="tt-hero-title"><re-icon icon="calendar-days" size="22"></re-icon> ' + escapeHtml(cls.name || 'Class') + ' Timetable</h1>'
    + '    <div class="tt-hero-sub">' + escapeHtml(cls.deptName || 'Department') + ' &nbsp;·&nbsp; Year ' + escapeHtml(cls.year || '—') + ' &nbsp;·&nbsp; ' + escapeHtml(timingSet.name || 'Standard College Timings') + '</div>'
    + '    <div class="tt-hero-badges">'
    + '      <span class="tt-hero-badge"><re-icon icon="shield-check" size="12"></re-icon> Official Production Schedule</span>'
    + '      <span class="tt-hero-badge"><re-icon icon="clock" size="12"></re-icon> ' + periods.filter(function(p){return !p.isBreak;}).length + ' Academic Periods / Day</span>'
    + (selfAbsences.length > 0 ? '<span class="tt-hero-badge" style="background:rgba(239,68,68,0.25);color:#fee2e2;"><re-icon icon="user-x" size="12"></re-icon> Self-Absence Active Today</span>' : '')
    + '    </div>'
    + '  </div>'
    + '  <div style="display:flex;gap:10px;flex-wrap:wrap;">'
    + '    <button class="btn-pri" data-action="open-self-absent" style="background:#dc2626;border-color:#dc2626;font-size:12.5px;padding:8px 16px;">'
    + '      <re-icon icon="user-x" size="14"></re-icon> Mark Self Period Absent'
    + '    </button>'
    + (isPersonalIcsEnabled()
        ? '    <button class="btn-out" data-action="export-timetable-ics" style="background:rgba(255,255,255,0.14);border-color:rgba(255,255,255,0.5);color:#fff;font-size:12px;padding:8px 14px;"><re-icon icon="calendar" size="13"></re-icon> Export Calendar (.ics)</button>'
        : '')
    + '    <button class="btn-out" data-action="refresh-student-timetable" style="background:transparent;border-color:rgba(255,255,255,0.4);color:#fff;font-size:12px;padding:8px 14px;">'
    + '      <re-icon icon="refresh" size="13"></re-icon> Refresh'
    + '    </button>'
    + '  </div>'
    + '</div>';

  // Read-only Published Month / Week / Day Matrix (MxmReadOnly)
  if (window.MxmReadOnly && typeof window.MxmReadOnly.mount === 'function') {
    html += '<div id="st-mxm-readonly-root"></div>';
    container.innerHTML = html;
    if (window.TimetableNotice && typeof window.TimetableNotice.render === 'function') {
      window.TimetableNotice.render(container, data.notice || null, { id: 'st-pub19-notice-banner' });
    }
    var roEl = document.getElementById('st-mxm-readonly-root');
    if (roEl) window.MxmReadOnly.mount(roEl, { portal: 'student', defaultScreen: window.matchMedia('(max-width: 768px)').matches ? 'day' : 'month' }); // a month does not fit a phone
    return;
  }

  // Fallback Controls: Day Pills (Day View only) + View Mode Toggle
  html += '<div class="tt-controls-row"' + (_activeTimetableMode === 'week' ? ' style="justify-content:flex-end;"' : '') + '>'
    + '  <div class="tt-day-pills"' + (_activeTimetableMode === 'week' ? ' style="display:none;"' : '') + '>'
    + '    <button class="tt-day-pill ' + (_activeTimetableDay === 'Today' ? 'active' : '') + '" data-action="switch-timetable-day" data-day="Today">'
    + '      <re-icon icon="sparkles" size="13"></re-icon> Today (' + currentDay.slice(0, 3) + ')'
    + '    </button>';

  dayList.forEach(function(day) {
    var isAct = (_activeTimetableDay === day);
    var isToday = day === currentDay;
    html += '<button class="tt-day-pill ' + (isAct ? 'active' : '') + '" data-action="switch-timetable-day" data-day="' + day + '">'
      + day
      + (isToday ? ' <span style="font-size:9px;opacity:.8;">(Today)</span>' : '')
      + '</button>';
  });

  html += '  </div>'
    + '  <div class="tt-mode-toggle">'
    + '    <button class="tt-mode-btn ' + (_activeTimetableMode === 'week' ? 'active' : '') + '" data-action="toggle-timetable-view" data-mode="week">'
    + '      <re-icon icon="table" size="13"></re-icon> Weekly Matrix'
    + '    </button>'
    + '    <button class="tt-mode-btn ' + (_activeTimetableMode === 'day' ? 'active' : '') + '" data-action="toggle-timetable-view" data-mode="day">'
    + '      <re-icon icon="list" size="13"></re-icon> Day View'
    + '    </button>'
    + '  </div>'
    + '</div>';

  // View Body
  if (_activeTimetableMode === 'week') {
    html += renderWeeklyMatrix(dayList, periods, slots, currentDay, data.selfAbsences);
  } else {
    html += renderDaySchedule(activeDay, periods, slots, data);
  }

  container.innerHTML = html;
  if (window.TimetableNotice && typeof window.TimetableNotice.render === 'function') {
    window.TimetableNotice.render(container, data.notice || null, { id: 'st-pub19-notice-banner' });
  }
}

function renderDaySchedule(day, periods, allSlots, fullData) {
  var isCurrentDay = day === fullData.currentDay;
  var isHoliday = isCurrentDay && fullData.isHoliday;
  var holidayReason = fullData.holidayReason;

  if (isHoliday) {
    return '<div class="card" style="padding:48px 24px;text-align:center;background:linear-gradient(135deg, #eff6ff 0%, #fff 100%);border-color:#bfdbfe;">'
      + '<span style="display:inline-flex;align-items:center;justify-content:center;width:56px;height:56px;border-radius:50%;background:#dbeafe;color:#2563eb;font-size:26px;"><re-icon icon="calendar"></re-icon></span>'
      + '<h3 style="font-size:18px;font-weight:800;color:#1e40af;margin:14px 0 6px;">Institutional Holiday / Day Off</h3>'
      + '<p style="color:var(--tmu);font-size:13px;max-width:480px;margin:0 auto 16px;">' + escapeHtml(holidayReason || 'Classes are suspended for today.') + '</p>'
      + '<button class="btn-out bsm" data-action="switch-timetable-day" data-day="Monday">View Monday Schedule <re-icon icon="arrow-right" size="12"></re-icon></button>'
      + '</div>';
  }

  var daySlots = allSlots.filter(function(s) { return s.day === day; }).sort(function(a, b) { return a.period - b.period; });
  var todaySchedule = isCurrentDay ? (fullData.todaySchedule || []) : [];
  var currentSlot = isCurrentDay ? fullData.currentSlot : null;
  var selfAbsences = isCurrentDay ? (fullData.selfAbsences || []) : [];

  if (daySlots.length === 0 && todaySchedule.length === 0) {
    return '<div class="card" style="padding:48px 24px;text-align:center;">'
      + '<span style="display:inline-flex;align-items:center;justify-content:center;width:54px;height:54px;border-radius:50%;background:var(--gLt);color:var(--gD);font-size:24px;"><re-icon icon="calendar-x"></re-icon></span>'
      + '<h3 style="font-size:17px;font-weight:700;color:var(--td);margin:14px 0 6px;">No Lectures Scheduled for ' + escapeHtml(day) + '</h3>'
      + '<p style="color:var(--tmu);font-size:12.5px;">No class periods have been allocated for this day in the production timetable.</p>'
      + '</div>';
  }

  var html = '';

  if (isCurrentDay && selfAbsences.length > 0) {
    var allAbsPeriods = [];
    selfAbsences.forEach(function(sa) { allAbsPeriods = allAbsPeriods.concat(sa.periods || []); });
    allAbsPeriods = Array.from(new Set(allAbsPeriods)).sort(function(a, b){ return a - b; });

    html += '<div style="background:#fef2f2;border:1.5px solid #fecaca;border-radius:14px;padding:14px 18px;margin-bottom:16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">'
      + '<div style="display:flex;align-items:center;gap:12px;">'
      + '  <span style="color:#dc2626;font-size:22px;"><re-icon icon="user-x"></re-icon></span>'
      + '  <div>'
      + '    <div style="font-size:13.5px;font-weight:800;color:#991b1b;">Self-Marked Absent for Period(s) ' + allAbsPeriods.join(', ') + ' Today</div>'
      + '    <div style="font-size:11.5px;color:#b91c1c;margin-top:2px;">Subject teachers will automatically pre-mark your status as absent for these lectures.</div>'
      + '  </div>'
      + '</div>'
      + '<button class="btn-xs btn-out" data-action="open-self-absent" style="border-color:#dc2626;color:#dc2626;background:#fff;font-weight:700;padding:6px 12px;border-radius:8px;">Manage / Revoke</button>'
      + '</div>';
  }

  html += '<div class="tt-schedule-grid">';

  var effectivePeriods = Array.isArray(periods) && periods.length > 0
    ? periods
    : daySlots.map(function(s) {
        return { periodNumber: s.period, start: s.start || '', end: s.end || '', label: 'Period ' + s.period, isBreak: false };
      });

  function findSlotCoveringPeriod(list, pNum) {
    return list.find(function(s) {
      var sp = Math.max(1, Number(s.span) || 1);
      return Number(s.period) <= pNum && pNum < Number(s.period) + sp;
    });
  }

  effectivePeriods.forEach(function(p) {
    if (p.isBreak) {
      html += '<div class="tt-slot-card break">'
        + '  <div style="display:flex;align-items:center;gap:10px;color:var(--tmu);font-size:12px;font-weight:600;">'
        + '    <re-icon icon="' + (p.type === 'lunch' ? 'utensils' : 'coffee') + '" size="14"></re-icon>'
        + '    <span>' + escapeHtml(p.label || 'Interval') + '</span>'
        + '    <span style="font-family:JetBrains Mono,monospace;font-size:11px;opacity:.8;">(' + escapeHtml(p.start || '') + ' – ' + escapeHtml(p.end || '') + ')</span>'
        + '  </div>'
        + '</div>';
      return;
    }

    var pNum = p.periodNumber;
    var slot = null;
    if (isCurrentDay && todaySchedule.length > 0) {
      slot = findSlotCoveringPeriod(todaySchedule, pNum);
    }
    if (!slot) {
      slot = findSlotCoveringPeriod(daySlots, pNum);
    }

    if (!slot) {
      html += '<div class="tt-slot-card" style="opacity:.65;">'
        + '  <div class="tt-slot-left">'
        + '    <div class="tt-period-box"><div class="tt-period-num">P' + pNum + '</div><div class="tt-period-time">' + escapeHtml(p.start || '—') + '</div></div>'
        + '    <div class="tt-slot-info"><div class="tt-subject-name" style="color:var(--tmu);font-weight:500;">Free / Self Study</div></div>'
        + '  </div>'
        + '</div>';
      return;
    }

    var isSpanCont = Number(slot.period) !== pNum;
    var spanVal = Math.max(1, Number(slot.span) || 1);
    var isLive = isCurrentDay && currentSlot && (Number(currentSlot.period) === Number(slot.period) || Number(currentSlot.period) === pNum);
    var isSelfAbs = slot.isSelfAbsent || (selfAbsences.some(function(sa){ return (sa.periods || []).includes(pNum); }));
    var cardClass = 'tt-slot-card' + (isLive ? ' live' : '');

    var typeBadge = slot.isLab
      ? '<span class="tt-badge-lab"><re-icon icon="flask" size="10"></re-icon> Laboratory' + (spanVal > 1 ? ' (' + spanVal + 'P)' : '') + '</span>'
      : '<span class="tt-badge-theory"><re-icon icon="book" size="10"></re-icon> Theory</span>';

    var teacherName = slot.teacher || 'Department Faculty';
    if (slot.isSubstituted) {
      teacherName += ' <span style="color:#d97706;font-size:11px;font-weight:700;">(Substitute)</span>';
    }
    var timeWindow = (p.start && p.end)
      ? (p.start + ' – ' + p.end)
      : ((slot.start && slot.end) ? (slot.start + ' – ' + slot.end) : '—');

    html += '<div class="' + cardClass + '">'
      + '  <div class="tt-slot-left">'
      + '    <div class="tt-period-box">'
      + '      <div class="tt-period-num">P' + pNum + '</div>'
      + '      <div class="tt-period-time">' + escapeHtml(p.start || slot.start || '—') + '</div>'
      + '    </div>'
      + '    <div class="tt-slot-info">'
      + '      <div class="tt-subject-row">'
      + '        <span class="tt-subject-name">' + escapeHtml(formatSubjectDisplay(slot)) + '</span>'
      + typeBadge
      + (isSpanCont ? '<span class="badge" style="background:var(--gLt);color:var(--gD);font-size:10px;font-weight:700;">Cont. P' + slot.period + '–P' + (Number(slot.period) + spanVal - 1) + '</span>' : '')
      + (isLive ? '<span class="tt-badge-live"><span class="live-dot" style="background:#fff;"></span> LIVE</span>' : '')
      + (slot.isCancelled ? '<span class="badge badge-danger">Cancelled</span>' : '')
      + (isSelfAbs ? '<span class="badge badge-danger" style="font-weight:700;"><re-icon icon="user-x" size="11"></re-icon> Self-Marked Absent</span>' : '')
      + '      </div>'
      + '      <div class="tt-slot-meta">'
      + '        <span><re-icon icon="clock" size="13"></re-icon> ' + escapeHtml(timeWindow) + '</span>'
      + '        <span><re-icon icon="map-pin" size="13"></re-icon> <strong>' + escapeHtml(slot.room || 'Room TBD') + '</strong></span>'
      + '        <span><re-icon icon="teacher" size="13"></re-icon> ' + teacherName + '</span>'
      + '      </div>'
      + (slot.note ? '<div style="font-size:11.5px;color:#d97706;margin-top:5px;font-weight:600;"><re-icon icon="info" size="12"></re-icon> ' + escapeHtml(slot.note) + '</div>' : '')
      + '    </div>'
      + '  </div>'
      + '  <div class="tt-slot-right">'
      + (isSelfAbs
          ? '<button class="btn-xs btn-out" data-action="open-self-absent" data-period="' + pNum + '" style="color:#16a34a;border-color:#16a34a;background:#f0fdf4;"><re-icon icon="check" size="11"></re-icon> Abs Active</button>'
          : '<button class="btn-xs btn-out" data-action="open-self-absent" data-period="' + pNum + '" style="color:#dc2626;border-color:#fca5a5;background:#fff5f5;"><re-icon icon="user-x" size="11"></re-icon> Mark Absent</button>')
      + '  </div>'
      + '</div>';
  });

  html += '</div>';
  return html;
}

var TT_STUDENT_PALETTE = [
  { t: '#efecfc', b: '#7c73d1', lt: '#e5e1fa' },
  { t: '#edf0f6', b: '#7a8ab0', lt: '#e2e7f1' },
  { t: '#e6f5f2', b: '#3fa79a', lt: '#d9eee9' },
  { t: '#fdedf2', b: '#d96b8f', lt: '#fae0e8' },
  { t: '#e8f3fc', b: '#5a99d6', lt: '#dcebf9' },
  { t: '#fcf2df', b: '#d6a449', lt: '#f8e9cb' },
  { t: '#e9f7ed', b: '#49a868', lt: '#dcf2e2' },
  { t: '#fdf0e6', b: '#df854b', lt: '#fae4d4' },
  { t: '#eaeeff', b: '#6978d8', lt: '#dfe5fc' },
  { t: '#e5f7fa', b: '#3ba3b8', lt: '#d6f0f5' },
  { t: '#f8ecfc', b: '#b862cc', lt: '#f2dff8' },
  { t: '#f1f8e4', b: '#7ea838', lt: '#e7f2d3' },
  { t: '#fdeaeb', b: '#d96a6a', lt: '#fadcdc' },
  { t: '#f7f3eb', b: '#b08b4f', lt: '#efe8da' }
];

function ttStudentBaseKey(slot) {
  return String(formatSubjectDisplay(slot) || '')
    .trim()
    .toLowerCase()
    .replace(/\s*\(lab\)\s*$/i, '')
    .replace(/\s+lab\s*$/i, '')
    .replace(/-l$/i, '')
    .trim();
}

function ttStudentFormat12h(hhmm) {
  var m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return String(hhmm || '');
  var h = parseInt(m[1], 10);
  var ap = h >= 12 ? 'PM' : 'AM';
  var h12 = h % 12 || 12;
  return h12 + ':' + m[2] + ' ' + ap;
}

function renderWeeklyMatrix(days, periods, slots, currentDay, selfAbsences) {
  var academicPeriods = periods.filter(function(p) { return !p.isBreak; });
  var parseMin = function(hhmm) {
    var m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
    return m ? (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) : null;
  };

  var breakCols = [];
  var prevEndMin = null;
  var sawBreak = false;
  var tCol = 0;
  periods.forEach(function(p) {
    if (p.isBreak) {
      sawBreak = true;
      return;
    }
    var startMin = parseMin(p.start);
    var endMin = parseMin(p.end);
    if (tCol > 0 && (sawBreak || (prevEndMin !== null && startMin !== null && startMin > prevEndMin))) {
      breakCols.push(tCol + 2);
    }
    sawBreak = false;
    prevEndMin = endMin;
    tCol += 1;
  });

  var keySet = [];
  var seenKeys = {};
  (slots || []).forEach(function(s) {
    var k = ttStudentBaseKey(s);
    if (k && !seenKeys[k]) {
      seenKeys[k] = true;
      keySet.push(k);
    }
  });
  keySet.sort();
  var colorMap = {};
  keySet.forEach(function(k, idx) { colorMap[k] = idx; });

  var totalRows = days.length + 1;
  var clsName = (_stTimetableData && _stTimetableData.class && _stTimetableData.class.name) ? _stTimetableData.class.name : 'Weekly';

  var html = '<div class="tt-matrix-wrap tt-wm-student">'
    + '<div class="tt-wm-matrix-scroll">'
    + '<div class="tt-wm-grid" style="--wm-cols:' + Math.max(1, academicPeriods.length) + ';--wm-days:' + Math.max(1, days.length) + ';">';

  breakCols.forEach(function(col) {
    html += '<div class="tt-wm-break-line" style="grid-column:' + col + ';grid-row:1/' + (totalRows + 1) + ';"></div>';
  });

  html += '<div class="tt-wm-corner" style="grid-column:1;grid-row:1;"><b>Day /<br>Time</b></div>';

  academicPeriods.forEach(function(p, idx) {
    html += '<div class="ph" style="grid-column:' + (idx + 2) + ';grid-row:1;">'
      + '<b>Period ' + p.periodNumber + '</b>'
      + '<span>' + escapeHtml(ttStudentFormat12h(p.start)) + ' – ' + escapeHtml(ttStudentFormat12h(p.end)) + '</span>'
      + '</div>';
  });

  days.forEach(function(day, dIdx) {
    var isToday = day === currentDay;
    var gridRow = dIdx + 2;

    html += '<div class="dd' + (isToday ? ' is-today' : '') + '" style="grid-column:1;grid-row:' + gridRow + ';--r:' + (dIdx + 1) + ';">'
      + '<b>' + escapeHtml(day) + (isToday ? ' <em class="tt-today-tag">Today</em>' : '') + '</b>'
      + '<span>' + escapeHtml(clsName) + '</span>'
      + '</div>';

    for (var pIdx = 0; pIdx < academicPeriods.length; pIdx++) {
      var p = academicPeriods[pIdx];
      var slot = slots.find(function(s) { return s.day === day && Number(s.period) === Number(p.periodNumber); });
      if (!slot) {
        html += '<div class="slot empty pe" style="grid-column:' + (pIdx + 2) + ';grid-row:' + gridRow + ';--c:' + pIdx + ';" aria-label="Free period">—</div>';
      } else {
        var span = Math.max(1, Number(slot.span) || 1);
        var actualSpan = 1;
        while (actualSpan < span && (pIdx + actualSpan) < academicPeriods.length) {
          var nextPNum = Number(academicPeriods[pIdx + actualSpan].periodNumber);
          var hasSeparate = slots.some(function(s) { return s.day === day && Number(s.period) === nextPNum; });
          if (hasSeparate) break;
          actualSpan++;
        }
        var baseKey = ttStudentBaseKey(slot);
        var palIdx = Object.prototype.hasOwnProperty.call(colorMap, baseKey) ? colorMap[baseKey] : 0;
        var pal = TT_STUDENT_PALETTE[palIdx % TT_STUDENT_PALETTE.length];
        var bg = slot.isLab ? pal.lt : pal.t;
        var startCol = pIdx + 2;
        var endCol = startCol + actualSpan;
        var tagHtml = !slot.isLab && actualSpan === 2
          ? '<i>Double</i>'
          : (!slot.isLab && actualSpan > 2 ? '<i>' + actualSpan + 'P</i>' : '');

        html += '<div class="slot pc' + (slot.isLab ? ' lab' : '') + '"'
          + ' style="grid-column:' + startCol + '/' + endCol + ';grid-row:' + gridRow + ';--t:' + bg + ';--b:' + pal.b + ';--c:' + pIdx + ';">'
          + '<div class="cd">' + escapeHtml(formatSubjectDisplay(slot)) + '</div>'
          + '<div class="tc">' + escapeHtml(slot.teacher || '—') + '</div>'
          + '<div class="hl">' + escapeHtml(slot.room || '—') + tagHtml + '</div>'
          + '</div>';
        pIdx += (actualSpan - 1);
      }
    }
  });

  html += '</div></div></div>';
  return html;
}

async function openSelfAbsentModal(prefPeriod) {
  var modal = document.getElementById('m-self-absent');
  if (!modal) return;

  if (!_stTimetableData && typeof loadStudentTimetable === 'function') {
    await loadStudentTimetable(true);
  }

  var dateInput = document.getElementById('sa-date');
  var todayStr = (_stTimetableData && _stTimetableData.dateStr) || (typeof todayIST === 'function' ? todayIST() : (window.todayIST ? window.todayIST() : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())));
  if (dateInput) {
    dateInput.value = todayStr;
    dateInput.min = todayStr;
    dateInput.max = todayStr;
  }

  var presetSel = document.getElementById('sa-reason-preset');
  var allowedReasons = (window.StudentDay && Array.isArray(window.StudentDay.SELF_ABSENT_REASONS) && window.StudentDay.SELF_ABSENT_REASONS.length)
    ? window.StudentDay.SELF_ABSENT_REASONS
    : ['Unwell', 'Personal work', 'Travel', 'Other'];
  if (presetSel) {
    var prevReason = presetSel.value;
    presetSel.innerHTML = allowedReasons.map(function (r) {
      return '<option value="' + escapeHtml(r) + '">' + escapeHtml(r) + '</option>';
    }).join('');
    presetSel.value = allowedReasons.indexOf(prevReason) !== -1 ? prevReason : allowedReasons[0];
  }
  var reasonInput = document.getElementById('sa-reason');
  if (reasonInput && presetSel) {
    reasonInput.value = '';
    reasonInput.placeholder = 'Optional note (server records selected reason: ' + presetSel.value + ')';
  }

  await populateAbsentPeriodsForDate(todayStr, prefPeriod);

  if (typeof openModal === 'function') {
    openModal('m-self-absent');
  } else {
    modal.style.display = 'flex';
  }
}
window.openSelfAbsentModal = openSelfAbsentModal;

async function populateAbsentPeriodsForDate(targetDate, prefPeriod) {
  var container = document.getElementById('sa-periods-container');
  if (!container) return;

  container.innerHTML = '<div style="grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap;" aria-busy="true" aria-label="Loading periods">' +
    (window.MusterSkeleton ? [0,1,2,3].map(function () { return window.MusterSkeleton.inline('64px'); }).join('') : 'Loading periods…') +
    '</div>';

  var slotsForDay = [];
  var periodsInfo = (_stTimetableData?.timingSet?.periods || []).filter(function(p){ return !p.isBreak; });

  if (_stTimetableData) {
    var dateObj = new Date(targetDate + 'T12:00:00Z');
    var days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    var dayName = days[dateObj.getUTCDay()];

    slotsForDay = (_stTimetableData.slots || []).filter(function(s) { return s.day === dayName; });
  }

  var activePeriods = new Set();
  var activeAbsenceRecords = [];
  try {
    var res = await api('/api/student/self-absent?date=' + encodeURIComponent(targetDate));
    if (res && res.ok && Array.isArray(res.data)) {
      activeAbsenceRecords = res.data;
      res.data.forEach(function(r) {
        (r.periods || []).forEach(function(p) { activePeriods.add(Number(p)); });
      });
    }
  } catch (e) {}

  if (prefPeriod) activePeriods.add(Number(prefPeriod));

  var maxPeriods = periodsInfo.length > 0 ? periodsInfo.length : 8;
  var html = '';

  for (var i = 1; i <= maxPeriods; i++) {
    var pNum = i;
    var slot = slotsForDay.find(function(s) {
      var sp = Math.max(1, Number(s.span) || 1);
      return Number(s.period) <= pNum && pNum < Number(s.period) + sp;
    });
    var pInfo = periodsInfo.find(function(pi) { return pi.periodNumber === pNum; });
    var subName = slot ? formatSubjectDisplay(slot) : 'Lecture';
    var timeStr = pInfo ? (pInfo.start + '–' + pInfo.end) : '';
    var isChecked = activePeriods.has(pNum);

    html += '<label class="sa-period-item ' + (isChecked ? 'checked' : '') + '">'
      + '<input type="checkbox" class="sa-period-cb" value="' + pNum + '" ' + (isChecked ? 'checked' : '') + ' data-change="toggle-period-check">'
      + '<div style="flex:1;min-width:0;">'
      + '  <div style="font-size:12px;font-weight:700;color:var(--td);">Period ' + pNum + '</div>'
      + '  <div style="font-size:10.5px;color:var(--tmu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(subName) + '</div>'
      + (timeStr ? '<div style="font-size:9.5px;color:var(--tdi);font-family:JetBrains Mono,monospace;">' + escapeHtml(timeStr) + '</div>' : '')
      + '</div>'
      + '</label>';
  }

  container.innerHTML = html;

  var activeList = document.getElementById('sa-active-list');
  if (activeList) {
    if (activeAbsenceRecords.length > 0) {
      var actHtml = '<div style="font-size:12px;font-weight:700;color:var(--td);margin-bottom:6px;">Current Declared Absences for this Date:</div>';
      activeAbsenceRecords.forEach(function(rec) {
        actHtml += '<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:#fff5f5;border:1px solid #fecaca;border-radius:8px;font-size:12px;margin-bottom:6px;">'
          + '<div><strong>Period(s): ' + (rec.periods || []).join(', ') + '</strong> &nbsp;·&nbsp; <span style="color:var(--tmu);">' + escapeHtml(rec.reason || 'Self-absence') + '</span></div>'
          + '<button class="btn-xs btn-out" data-action="revoke-self-absent" data-id="' + rec._id + '" style="color:#dc2626;border-color:#fca5a5;">Revoke</button>'
          + '</div>';
      });
      activeList.innerHTML = actHtml;
      activeList.style.display = 'block';
    } else {
      activeList.style.display = 'none';
      activeList.innerHTML = '';
    }
  }
}
window.populateAbsentPeriodsForDate = populateAbsentPeriodsForDate;

async function submitSelfAbsent(btn) {
  var dateInput = document.getElementById('sa-date');
  var dateVal = dateInput ? dateInput.value : '';
  var todayStr = (_stTimetableData && _stTimetableData.dateStr) || (typeof todayIST === 'function' ? todayIST() : (window.todayIST ? window.todayIST() : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())));
  if (!dateVal) {
    dbToast('Please select a valid date.', 'warn');
    return;
  }
  if (dateVal !== todayStr) {
    if (dateInput) dateInput.value = todayStr;
    dbToast('Self-absence can only be marked for today.', 'warn');
    return;
  }

  var checkedCbs = document.querySelectorAll('.sa-period-cb:checked');
  if (!checkedCbs.length) {
    dbToast('Please select at least one period to mark absent.', 'warn');
    return;
  }

  var periods = Array.from(checkedCbs).map(function(cb) { return Number(cb.value); });
  var allowedReasons = (window.StudentDay && Array.isArray(window.StudentDay.SELF_ABSENT_REASONS) && window.StudentDay.SELF_ABSENT_REASONS.length)
    ? window.StudentDay.SELF_ABSENT_REASONS
    : ['Unwell', 'Personal work', 'Travel', 'Other'];
  var preset = document.getElementById('sa-reason-preset');
  var presetVal = (preset && allowedReasons.indexOf(preset.value) !== -1) ? preset.value : allowedReasons[0];
  var reasonInput = document.getElementById('sa-reason');
  var reasonVal = reasonInput ? reasonInput.value.trim() : '';
  if (!reasonVal || allowedReasons.indexOf(reasonVal) === -1) {
    reasonVal = presetVal;
  }

  var targetBtn = btn || document.querySelector('[data-action="submit-self-absent"]');

  try {
    await withBtn(targetBtn, {
      busy: 'Saving…',
      done: 'Saved',
      doneMs: 700,
      onDone: function() {
        closeModal('m-self-absent');
        loadStudentTimetable(false);
      }
    }, async function() {
      var res = await api('/api/student/self-absent', {
        method: 'POST',
        body: JSON.stringify({
          date: dateVal,
          periods: periods,
          reason: reasonVal
        })
      });
      if (!res || res.error) {
        throw new Error((res && res.error) || 'Failed');
      }
      return res;
    });
  } catch (err) {
    console.error('[Submit Self-Absent Error]:', err);
    if (typeof dbToast === 'function') dbToast('Couldn’t update your absence', 'error', err);
  }
}
window.submitSelfAbsent = submitSelfAbsent;

async function revokeSelfAbsent(id, btn) {
  var ok = await showConfirm('Are you sure you want to revoke this self-absence declaration?', 'Revoke Self-Absence', null, null, { danger: true, confirmText: 'Revoke Declaration' });
  if (!ok) return;

  var targetBtn = btn || document.querySelector('[data-action="revoke-self-absent"][data-id="' + id + '"]');

  try {
    await withBtn(targetBtn, {
      busy: 'Revoking…',
      done: 'Revoked',
      doneMs: 700,
      onDone: function() {
        closeModal('m-self-absent');
        loadStudentTimetable(false);
      }
    }, async function() {
      var res = await api('/api/student/self-absent/' + id, { method: 'DELETE' });
      if (!res || res.error) {
        throw new Error((res && res.error) || 'Failed');
      }
      return res;
    });
  } catch (err) {
    console.error('[Revoke Self-Absent Error]:', err);
    if (typeof dbToast === 'function') dbToast('Couldn’t update your absence', 'error', err);
  }
}
window.revokeSelfAbsent = revokeSelfAbsent;

function switchTimetableDay(day) {
  _activeTimetableDay = day;
  if (_stTimetableData) {
    renderTimetablePage(_stTimetableData);
  }
}
window.switchTimetableDay = switchTimetableDay;

function toggleTimetableMode(mode) {
  _activeTimetableMode = mode;
  if (_stTimetableData) {
    renderTimetablePage(_stTimetableData);
  }
}
window.toggleTimetableMode = toggleTimetableMode;

// ── Handlers for rendered markup ──
// This page runs with script-src-attr 'none', so markup built here cannot carry on* attributes. It carries
// data-call="name" (data-input-call / data-change-call) and data-args instead; only the names below can run.
function studentCall(name, args, event) {
  return ' data-' + (event ? event + '-' : '') + 'call="' + name + '" data-args="' + escapeHtml(JSON.stringify(args || [])) + '"';
}

var STUDENT_CALLS = {
  openChangePw: function () { openChangePw(); },
  triggerStudentForcePw: function () { triggerStudentForcePw(); },
  showView: function (el, view) { showView(view); },
  toggleNamedDetail: function (el, id) { toggleNamedDetail(id); },
  switchSubjectCal: function (el, calId, index) { switchSubjectCalInTarget(calId, index, el); },
  openLoginActivity: function () { openLoginActivity(); },
  openForgotPw: function () { openForgotPw(); },
  openModal: function (el, id) { openModal(id); },
  logoutAllDevices: function (el) { logoutAllDevices(el); },
  togglePw: function (el, inputId) { togglePw(inputId, el); },
  updateStrength: function (el, meterId) { updateStrength(el.value, meterId); },
  doChangePwInline: function (el) { doChangePwInline(el); },
  openReplacementModal: function () { openReplacementModal(); },
  loadStudentData: function () { loadStudentData(); },
  cancelLeaveRequest: function (el, id) { cancelLeaveRequest(id, el); },
  cancelODRequest: function (el, id) { cancelODRequest(id, el); },
  openODOutcomeModal: function (el, id, name) { openODOutcomeModal(id, name); },
  removeStudentGroupMember: function (el, trackId) { removeStudentGroupMember(trackId); },
  submitLiveSession: function (el) { window.submitLiveSession(el); },
  setRepStatus: function (el, trackId, status) { window.setRepStatus(trackId, status); },
  updateRepRemark: function (el, trackId) { window.updateRepRemark(trackId, el.value); }
};

['click', 'input', 'change'].forEach(function (type) {
  var attribute = type === 'click' ? 'data-call' : 'data-' + type + '-call';
  document.addEventListener(type, function (e) {
    var el = e.target.closest && e.target.closest('[' + attribute + ']');
    if (!el) return;
    var run = STUDENT_CALLS[el.getAttribute(attribute)];
    if (!run || !Object.prototype.hasOwnProperty.call(STUDENT_CALLS, el.getAttribute(attribute))) return;
    var args = [];
    try { args = JSON.parse(el.getAttribute('data-args') || '[]'); } catch (err) { return; }
    run.apply(null, [el].concat(args));
  });
});

function initStudentActionListeners() {
  // Delegated click handler
  document.addEventListener('click', function(e) {
    var btn = e.target.closest('[data-action]');
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    var ds = btn.dataset || {};

    switch (action) {
      case 'close-sidebar':
        closeSidebar();
        break;
      case 'toggle-sidebar':
        toggleSidebar();
        break;
      case 'show-view':
        if (ds.view) showView(ds.view);
        break;
      case 'navigate':
        if (ds.url) window.location.href = ds.url;
        break;
      case 'logout':
        doLogout();
        break;
      case 'toggle-notifs':
        toggleStudentNotifs();
        break;
      case 'set-leave-coverage':
        if (ds.coverage) setLeaveCoverage(ds.coverage);
        break;
      case 'load-leave-data':
        loadLeaveData();
        break;
      case 'set-od-coverage':
        if (ds.coverage) setODCoverage(ds.coverage);
        break;
      case 'load-od-data':
        loadODData();
        break;
      case 'load-rep-pending':
        loadRepPendingSession(btn);
        break;
      case 'mark-all-rep':
        if (ds.status) markAllRep(ds.status);
        break;
      case 'open-rep-confirm-modal':
        openRepConfirmModal();
        break;
      case 'toggle-pw':
        if (ds.target) togglePw(ds.target, btn);
        break;
      case 'change-password':
        doChangePw();
        break;
      case 'close-modal':
        if (ds.modal) closeModal(ds.modal);
        break;
      case 'close-modal-backdrop':
        if (e.target === btn && ds.modal) closeModal(ds.modal);
        break;
      case 'forgot-password':
        openForgotPw();
        break;
      case 'logout-all-devices':
        logoutAllDevices(btn);
        break;
      case 'submit-rep-attendance':
        submitRepConfirmedAttendance();
        break;
      case 'submit-od-outcome':
        submitODOutcome();
        break;
      case 'submit-device-replacement':
        submitDeviceReplacementRequest();
        break;
      case 'open-self-absent':
        openSelfAbsentModal(ds.period || null);
        break;
      case 'submit-self-absent':
        submitSelfAbsent(btn);
        break;
      case 'revoke-self-absent':
        if (ds.id) revokeSelfAbsent(ds.id, btn);
        break;
      case 'select-all-absent-periods':
        document.querySelectorAll('#sa-periods-container .sa-period-cb').forEach(function(cb) {
          cb.checked = true;
          var label = cb.closest('.sa-period-item');
          if (label) label.classList.add('checked');
        });
        break;
      case 'clear-absent-periods':
        document.querySelectorAll('#sa-periods-container .sa-period-cb').forEach(function(cb) {
          cb.checked = false;
          var label = cb.closest('.sa-period-item');
          if (label) label.classList.remove('checked');
        });
        break;
      case 'export-timetable-ics':
        downloadPersonalTimetableIcs();
        break;
      case 'refresh-retro-claims':
        loadStudentRetroClaims();
        break;
      case 'submit-retro-claim':
        submitStudentRetroClaim(btn);
        break;
      case 'refresh-student-timetable':
        loadStudentTimetable(false, btn);
        break;
      case 'switch-timetable-day':
        if (ds.day) switchTimetableDay(ds.day);
        break;
      case 'toggle-timetable-view':
        if (ds.mode) toggleTimetableMode(ds.mode);
        break;
      case 'open-student-group-od':
        openStudentGroupODModal();
        break;
      case 'submit-student-group-od':
        submitStudentGroupODDetails(btn);
        break;
    }
  });

  // Delegated change handler
  document.addEventListener('change', function(e) {
    var el = e.target.closest('[data-change]');
    if (!el) return;
    var change = el.getAttribute('data-change');

    switch (change) {
      case 'change-sa-date':
        var _todaySa = (_stTimetableData && _stTimetableData.dateStr) || (typeof todayIST === 'function' ? todayIST() : (window.todayIST ? window.todayIST() : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())));
        if (el.value && el.value !== _todaySa) {
          el.value = _todaySa;
          if (typeof dbToast === 'function') dbToast('Self-absence can only be marked for today.', 'warn');
        }
        if (el.value) {
          populateAbsentPeriodsForDate(el.value);
        }
        break;
      case 'change-sa-preset':
        var reasonTa = document.getElementById('sa-reason');
        if (reasonTa) {
          if (el.value === 'Other') {
            reasonTa.value = '';
            reasonTa.focus();
          } else {
            reasonTa.value = el.value;
          }
        }
        break;
      case 'toggle-period-check':
        var parentItem = el.closest('.sa-period-item');
        if (parentItem) {
          if (el.checked) parentItem.classList.add('checked');
          else parentItem.classList.remove('checked');
        }
        break;
      case 'leave-category':
        onLeaveCategoryChange();
        break;
      case 'leave-from-date':
        onFromDateChange();
        break;
      case 'calc-leave-days':
        calculateLeaveDays();
        break;
      case 'toggle-cert-to-follow':
        toggleCertToFollow(el.checked);
        break;
      case 'od-type':
        onODTypeChange();
        break;
      case 'od-level':
        onODLevelChange();
        break;
      case 'od-event-select':
        onODEventSelectChange();
        break;
      case 'od-from-date':
        onODFromDateChange();
        break;
      case 'calc-od-days':
        calculateODDays();
        break;
      case 'add-st-god-member':
        addStudentGroupMember(el);
        break;
    }
  });

  // Delegated input handler
  document.addEventListener('input', function(e) {
    var el = e.target.closest('[data-input]');
    if (!el) return;
    var inp = el.getAttribute('data-input');
    var ds = el.dataset || {};

    switch (inp) {
      case 'update-strength':
        if (ds.target) updateStrength(el.value, ds.target);
        break;
      case 'validate-rep-headcount':
        validateRepHeadcount();
        break;
      case 'filter-st-god-members':
        filterStudentGroupMembers(el.value);
        break;
    }
  });

  // Form submit listeners
  var leaveForm = document.getElementById('form-apply-leave');
  if (leaveForm) {
    leaveForm.addEventListener('submit', function(e) {
      e.preventDefault();
      handleLeaveSubmit(e);
    });
  }

  var odForm = document.getElementById('form-apply-od');
  if (odForm) {
    odForm.addEventListener('submit', function(e) {
      e.preventDefault();
      handleODSubmit(e);
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStudentActionListeners);
} else {
  initStudentActionListeners();
}

// ── Account menu (shared sidebar) ── Profile is a view on this page; Log out is the same call as data-action="logout".
if (window.MusterSidebar) {
  window.MusterSidebar.configure({
    profile: function () { showView('profile'); },
    logout: function () { doLogout(); },
    notifications: function () { toggleStudentNotifs(); }
  });
}

document.addEventListener('DOMContentLoaded', function () {
  if (window.MusterNotifications) window.MusterNotifications.watchBell({ badgeId: 'st-nbadge' });
});


async function downloadPersonalTimetableIcs() {
  try {
    var tok = (typeof getToken === 'function' ? getToken() : null) || sessionStorage.getItem('eams_token') || '';
    var resp = await fetch('/api/timetable/personal-ics', {
      headers: tok ? { Authorization: 'Bearer ' + tok } : {}
    });
    if (!resp.ok) {
      var j = await resp.json().catch(function () { return {}; });
      throw new Error(j.error || ('HTTP ' + resp.status));
    }
    var blob = await resp.blob();
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'Muster_Timetable.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    if (typeof dbToast === 'function') dbToast('Personal timetable (.ics) downloaded.', 'success');
  } catch (err) {
    if (typeof dbToast === 'function') dbToast((err && err.message) || 'Calendar export unavailable.', 'error');
  }
}
window.downloadPersonalTimetableIcs = downloadPersonalTimetableIcs;


/* ═══ Student Self-Service Retroactive OD / Medical Leave Claim (Batch 7) ═══ */
function _escStuRetro(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function mountStudentRetroClaimCard() {
  var host = document.getElementById('leave-content') || document.getElementById('view-leave');
  if (!host || document.getElementById('stu-retro-claim-card')) return;
  var card = document.createElement('div');
  card.id = 'stu-retro-claim-card';
  card.style.cssText = 'margin-top:20px;background:#fff;border:1px solid var(--br,#d4e5d9);border-radius:14px;padding:18px 20px;';
  card.innerHTML =
    '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:12px;">' +
      '<div>' +
        '<div style="font-family:\'Playfair Display\',Georgia,serif;font-size:17px;font-weight:700;color:var(--gD,#14532d);">Retroactive OD / Medical Attendance Credit Claim</div>' +
        '<div style="font-size:12px;color:var(--tmu,#526656);margin-top:2px;">Submit a date-range symposium, sports, or certified medical claim to credit missed periods once HOD-approved.</div>' +
      '</div>' +
      '<button type="button" class="btn btn-sm btn-sec" data-action="refresh-retro-claims">Refresh Status</button>' +
    '</div>' +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-bottom:10px;">' +
      '<select id="stu-retro-type" class="fc2"><option value="OD">On-Duty (Event / Sports)</option><option value="MEDICAL">Medical Leave</option></select>' +
      '<input type="text" id="stu-retro-title" class="fc2" placeholder="Event or Medical Reason *" maxlength="160">' +
      '<input type="date" id="stu-retro-start" class="fc2" title="Start Date">' +
      '<input type="date" id="stu-retro-end" class="fc2" title="End Date">' +
      '<input type="url" id="stu-retro-evidence" class="fc2" placeholder="Proof URL (optional)">' +
      '<button type="button" class="btn btn-pri" data-action="submit-retro-claim" style="height:38px;">Submit Credit Claim</button>' +
    '</div>' +
    '<div id="stu-retro-claims-list" style="margin-top:10px;font-size:12.5px;color:var(--tmu);"></div>';
  host.appendChild(card);
  loadStudentRetroClaims();
}

async function loadStudentRetroClaims() {
  var listEl = document.getElementById('stu-retro-claims-list');
  if (!listEl) return;
  try {
    var tok = (typeof getToken === 'function' ? getToken() : null) || sessionStorage.getItem('eams_token') || '';
    var resp = await fetch('/api/od/retro-claims?_t=' + Date.now(), { headers: tok ? { Authorization: 'Bearer ' + tok } : {} });
    var data = await resp.json();
    var claims = (data && data.claims) || [];
    if (!claims.length) {
      listEl.innerHTML = '<div style="color:var(--tmu);">No retroactive credit claims submitted yet.</div>';
      return;
    }
    listEl.innerHTML = claims.map(function (c) {
      var bg = c.status === 'approved' ? '#dcfce7;color:#14532d' : c.status === 'rejected' ? '#fee2e2;color:#991b1b' : '#fef3c7;color:#92400e';
      var credited = c.status === 'approved' && c.creditSummary ? (' · Credited ' + Number(c.creditSummary.periodsConverted || 0) + ' period(s)') : '';
      return '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border:1px solid var(--br,#d4e5d9);border-radius:8px;margin-bottom:6px;">' +
        '<div><strong>' + _escStuRetro(c.title) + '</strong> (' + _escStuRetro(c.claimType) + ') · ' + _escStuRetro(c.startDate) + ' to ' + _escStuRetro(c.endDate) + credited + '</div>' +
        '<span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:10px;text-transform:uppercase;background:' + bg + ';">' + _escStuRetro(c.status) + '</span>' +
      '</div>';
    }).join('');
  } catch (e) {
    listEl.innerHTML = '';
  }
}

async function submitStudentRetroClaim(btn) {
  var claimType = (document.getElementById('stu-retro-type') || {}).value || 'OD';
  var title = ((document.getElementById('stu-retro-title') || {}).value || '').trim();
  var startDate = ((document.getElementById('stu-retro-start') || {}).value || '').trim();
  var endDate = ((document.getElementById('stu-retro-end') || {}).value || '').trim();
  var evidenceUrl = ((document.getElementById('stu-retro-evidence') || {}).value || '').trim();
  if (!title || !startDate || !endDate) {
    if (typeof dbToast === 'function') dbToast('Please enter title, start date, and end date.', 'warning');
    return;
  }
  try {
    if (btn) btn.disabled = true;
    var tok = (typeof getToken === 'function' ? getToken() : null) || sessionStorage.getItem('eams_token') || '';
    var payload = { claimType: claimType, title: title, startDate: startDate, endDate: endDate };
    if (evidenceUrl) payload.evidenceUrl = evidenceUrl;
    var resp = await fetch('/api/od/retro-claims', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    var j = await resp.json().catch(function () { return {}; });
    if (!resp.ok) throw new Error(j.error || ('HTTP ' + resp.status));
    if (typeof dbToast === 'function') dbToast(j.message || 'Claim submitted for HOD approval.', 'success');
    if (document.getElementById('stu-retro-title')) document.getElementById('stu-retro-title').value = '';
    loadStudentRetroClaims();
  } catch (err) {
    if (typeof dbToast === 'function') dbToast((err && err.message) || 'Could not submit claim.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

window.mountStudentRetroClaimCard = mountStudentRetroClaimCard;
window.loadStudentRetroClaims = loadStudentRetroClaims;
window.submitStudentRetroClaim = submitStudentRetroClaim;
if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(mountStudentRetroClaimCard, 700);
  });
}
