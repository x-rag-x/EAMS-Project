/**
 * public/js/pages/student/sx.core.js
 * Glue for the redesigned student portal (Dashboard, Attendance, Leave & OD): which hash route shows which
 * view, the JSON/multipart request helpers, small formatters, and the shared loading / error / empty states.
 * Loaded after student.page.js and uses its globals (api, TOKEN, escapeHtml, doLogout).
 */
(function () {
  'use strict';

  var SX = window.StudentSx = window.StudentSx || {};

  // ── routing ────────────────────────────────────────────────────────────────────────────────────
  // old name -> redesigned view id (view-<id>) and nav item
  var VIEW = { dashboard: 'sx-dashboard', attendance: 'sx-attendance', leave: 'sx-requests', od: 'sx-requests', events: 'events' };
  var NAV = { dashboard: 'dashboard', attendance: 'attendance', leave: 'requests', od: 'requests', timetable: 'timetable', events: 'events', 'rep-att': 'rep-att' };
  var TITLE = { dashboard: 'Dashboard', attendance: 'Attendance', leave: 'Leave & OD', od: 'Leave & OD', timetable: 'Timetable', events: 'Events', profile: 'My Profile', 'rep-att': 'Class Rep Attendance' };

  SX.handles = function (name) { return Object.prototype.hasOwnProperty.call(VIEW, name); };
  SX.viewFor = function (name) { return VIEW[name] || name; };
  SX.titleFor = function (name) { return TITLE[name] || name; };

  /** Mark the sidebar item of the current page (aria-current + .on). */
  SX.setNav = function (name) {
    var group = NAV[name] || '';
    ['dashboard', 'attendance', 'requests', 'timetable', 'events', 'rep-att'].forEach(function (g) {
      var el = document.getElementById('nav-' + g);
      if (!el) return;
      var on = g === group;
      el.classList.toggle('on', on);
      if (on) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
    });
  };

  /** Called by showView() for a redesigned view. */
  SX.show = function (name) {
    if (name === 'dashboard' && SX.dashboard) SX.dashboard.show();
    else if (name === 'attendance' && SX.attendance) SX.attendance.show();
    else if ((name === 'leave' || name === 'od') && SX.requests) SX.requests.show(name === 'od' ? 'od' : 'leave', SX.takeFocusId());
    else if (name === 'events' && window.MusterEventsView) window.MusterEventsView.mountStudent(document.getElementById('student-events-root'));
    if (SX.dashboard && name !== 'dashboard') SX.dashboard.hide();
  };

  var focusId = '';
  SX.setFocusId = function (id) { focusId = id || ''; };
  SX.takeFocusId = function () { var f = focusId; focusId = ''; return f; };

  // ── requests ───────────────────────────────────────────────────────────────────────────────────
  function token() { return window.TOKEN || (typeof getToken === 'function' ? getToken() : ''); }

  function fail(data, status) {
    var e = new Error((data && data.error) || ('Request failed (' + status + ')'));
    e.data = data; e.status = status; return e;
  }

  /** JSON request. Resolves with the parsed body, rejects with Error(server message) like apiCall. */
  SX.request = function (method, url, body) {
    var opts = { method: method };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return window.api(url, opts).then(function (d) {
      if (d && d.error) throw fail(d, 0);
      return d;
    });
  };
  SX.get = function (url) { return SX.request('GET', url); };

  /** multipart POST (certificate / supporting document). Same error contract. */
  SX.upload = function (url, formData) {
    return fetch(url, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token() }, body: formData })
      .then(function (r) {
        if (r.status === 401 && typeof window.doLogout === 'function') {
          return r.clone().json().catch(function () { return null; }).then(function (d401) {
            var reason = typeof window.resolveAuthLogoutReason === 'function' ? window.resolveAuthLogoutReason(d401) : 'timeout';
            window.doLogout(reason);
            throw new Error((d401 && d401.error) || 'Session expired');
          });
        }
        return r.text().then(function (t) {
          var d; try { d = t ? JSON.parse(t) : {}; } catch (e) { throw new Error('Server returned an unexpected response (HTTP ' + r.status + ').'); }
          if (!r.ok || (d && d.error)) throw fail(d, r.status);
          return d;
        });
      });
  };

  // ── formatting ─────────────────────────────────────────────────────────────────────────────────
  var esc = SX.esc = function (v) { return typeof window.escapeHtml === 'function' ? window.escapeHtml(v) : String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); };
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var MON3 = MONTHS.map(function (m) { return m.slice(0, 3); });
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  SX.MON3 = MON3;

  function parts(ymd) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || '')); return m ? { y: +m[1], m: +m[2], d: +m[3] } : null; }
  /** 2026-11-25 -> 'Wednesday, 25 November 2026' */
  SX.longDate = function (ymd) { var p = parts(ymd); if (!p) return ''; return DAYS[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()] + ', ' + p.d + ' ' + MONTHS[p.m - 1] + ' ' + p.y; };
  /** 2026-11-25 -> '25-11-2026' */
  SX.dmy = function (ymd) { var p = parts(ymd); return p ? ('0' + p.d).slice(-2) + '-' + ('0' + p.m).slice(-2) + '-' + p.y : ''; };
  /** 2026-12-02 -> '2 Dec 2026' */
  SX.shortDate = function (ymd) { var p = parts(ymd); return p ? p.d + ' ' + MON3[p.m - 1] + ' ' + p.y : ''; };
  /** ISO timestamp -> '25 Nov 2026, 8:05 AM' in the institution timezone (server tells us, default IST). */
  SX.stamp = function (iso, tz) {
    if (!iso) return '';
    var d = new Date(iso); if (isNaN(d)) return '';
    try {
      var f = new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
      return f.replace(/\bam\b/, 'AM').replace(/\bpm\b/, 'PM').replace(/^(\d+ \w+ \d{4}) at /, '$1, ').replace(/^(\d+ \w+ \d{4}) /, '$1, ');
    } catch (e) { return d.toLocaleString(); }
  };
  SX.timeOnly = function (iso, tz) {
    if (!iso) return ''; var d = new Date(iso); if (isNaN(d)) return '';
    try { return new Intl.DateTimeFormat('en-US', { timeZone: tz || 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(d); } catch (e) { return ''; }
  };
  SX.dayShort = function (iso, tz) {
    if (!iso) return ''; var d = new Date(iso); if (isNaN(d)) return '';
    try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Asia/Kolkata', day: 'numeric', month: 'short' }).format(d); } catch (e) { return ''; }
  };
  /** ISO timestamp -> 'YYYY-MM-DD' in the institution timezone. */
  SX.ymdOf = function (iso, tz) {
    if (!iso) return ''; var d = new Date(iso); if (isNaN(d)) return '';
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); } catch (e) { return String(iso).slice(0, 10); }
  };
  SX.initials = function (name) { return String(name || 'S').split(/\s+/).filter(Boolean).map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase() || 'S'; };
  SX.firstName = function (name) { var w = String(name || '').trim().split(/\s+/)[0] || ''; return w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : 'there'; };
  SX.plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); };

  // ── shared states ──────────────────────────────────────────────────────────────────────────────
  SX.loading = function (text) {
    if (window.MusterSkeleton) return '<div role="status" aria-live="polite" aria-label="' + esc(text || 'Loading') + '">' + window.MusterSkeleton.page(3, 4) + '</div>';
    return '<div class="sx-state" role="status" aria-live="polite"><span class="sx-spin" aria-hidden="true"></span><span>' + esc(text || 'Loading…') + '</span></div>';
  };
  SX.errorState = function (message, retryKey) {
    return '<div class="sx-state sx-state-err" role="alert"><b>Something went wrong</b><span>' + esc(message || 'Please try again.') + '</span>' +
      (retryKey ? '<button type="button" class="bt" data-sx="' + esc(retryKey) + '">Try again</button>' : '') + '</div>';
  };
  SX.emptyState = function (title, text) { return '<div class="sx-state"><b>' + esc(title) + '</b>' + (text ? '<span>' + esc(text) + '</span>' : '') + '</div>'; };

  /** One delegated click/keydown listener per root; handlers are looked up by data-sx="name". */
  SX.delegate = function (root, handlers) {
    if (!root || root._sxBound) return;
    root._sxBound = true;
    root.addEventListener('click', function (e) {
      var t = e.target.closest('[data-sx]');
      if (!t || !root.contains(t) || t.disabled) return;
      var fn = handlers[t.getAttribute('data-sx')];
      if (fn) fn(t, e);
    });
  };

  /** Fill the sidebar profile card (name, register number) when the cached user lacks them. */
  SX.fillProfile = function (name, regNo) {
    var n = document.getElementById('sb-name'), r = document.getElementById('sb-reg');
    var av = document.getElementById('sb-av'), av2 = document.getElementById('av-initials'), tb = document.getElementById('tb-name');
    if (name) { if (n) n.textContent = name; if (tb) tb.textContent = name; if (av) av.textContent = SX.initials(name); if (av2) av2.textContent = SX.initials(name); }
    if (regNo && r) r.textContent = regNo;
  };

  // keyboard: .me / .pf are role=link divs
  document.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target && e.target.matches && e.target.matches('.sxr .me[role=link], .sxr .pf[role=link]')) { e.preventDefault(); e.target.click(); }
  });
})();
