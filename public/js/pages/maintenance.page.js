/**
 * public/js/pages/maintenance.page.js
 * Three-state public maintenance splash page:
 * 1) closing (signed out 5m before start)
 * 2) active (scheduled maintenance running)
 * 3) running-late (end time passed or extended)
 */
(function () {
  'use strict';

  var POLL_MS = 60000;
  var TZ = 'Asia/Kolkata';
  var state = {
    data: null,
    serverOffsetMs: 0,
    countdownTimer: null,
    pollTimer: null
  };

  function el(id) {
    return document.getElementById(id);
  }

  function esc(v) {
    return typeof escapeHtml === 'function'
      ? escapeHtml(v === null || v === undefined ? '' : String(v))
      : String(v || '');
  }

  function nowServerMs() {
    return Date.now() + state.serverOffsetMs;
  }

  function fmtClock(isoOrDate) {
    if (!isoOrDate) return '—';
    var d = new Date(isoOrDate);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString('en-US', {
      timeZone: TZ,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
  }

  function fmtCountdown(ms) {
    var sec = Math.max(0, Math.floor(ms / 1000));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function iconShieldCheck() {
    return '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg>';
  }

  function iconCheck() {
    return '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  }

  function iconRefresh() {
    return '<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>';
  }

  function renderReassurance(mode) {
    var box = el('ms-reassure');
    if (!box) return;
    var items = mode === 'closing'
      ? [
          { ic: iconShieldCheck(), t: 'Nothing is lost', d: 'Everything you saved is kept.' },
          { ic: iconRefresh(), t: 'Sign-in opens again', d: 'Automatically, as soon as maintenance ends.' }
        ]
      : [
          { ic: iconShieldCheck(), t: 'Your data is safe', d: 'Nothing is lost while we work.' },
          { ic: iconCheck(), t: 'Saved attendance stays saved', d: 'Marks already submitted are kept.' },
          { ic: iconRefresh(), t: 'You’re let back in', d: 'Automatically, just keep this tab open.' }
        ];

    box.innerHTML = items.map(function (it) {
      return '<li class="ms-reassure-item">'
        + '<span class="ms-reassure-ic">' + it.ic + '</span>'
        + '<div>'
        + '<div class="ms-reassure-title">' + esc(it.t) + '</div>'
        + '<div class="ms-reassure-desc">' + esc(it.d) + '</div>'
        + '</div>'
        + '</li>';
    }).join('');
  }

  function renderClosingMiddle(d) {
    var mid = el('ms-middle');
    if (!mid) return;
    var cs = d.closingSummary || {};
    var attCount = Number(cs.attendanceSavedCount) || 0;
    var jobCount = Number(cs.jobsStoppedCount) || 0;
    var signedOutTime = cs.signedOutAt ? fmtClock(cs.signedOutAt) : (d.signOutAt ? fmtClock(d.signOutAt) : fmtClock(new Date()));

    var rows = [
      attCount + ' open attendance session' + (attCount === 1 ? ' was' : 's were') + ' saved',
      jobCount + ' running job' + (jobCount === 1 ? ' was' : 's were') + ' saved and stopped',
      'You were signed out at ' + signedOutTime
    ];

    mid.innerHTML = '<div class="ms-close-list">' + rows.map(function (txt) {
      return '<div class="ms-close-item">'
        + '<span class="ms-close-chk" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>'
        + '<span>' + esc(txt) + '</span>'
        + '</div>';
    }).join('') + '</div>';
  }

  function renderBarMiddle(mode, d) {
    var mid = el('ms-middle');
    if (!mid) return;
    var startStr = d.startsAt ? fmtClock(d.startsAt) : '—';
    var endStr = d.endsAt ? fmtClock(d.endsAt) : 'soon';
    var pct = 0;

    if (mode === 'active' && d.startsAt && d.endsAt) {
      var sMs = new Date(d.startsAt).getTime();
      var eMs = new Date(d.endsAt).getTime();
      var span = Math.max(1000, eMs - sMs);
      pct = Math.max(4, Math.min(99, Math.round(((nowServerMs() - sMs) / span) * 100)));
    }

    var fillCls = mode === 'running-late' ? 'ms-bar-fill is-striped' : 'ms-bar-fill';
    var rightLabel = mode === 'running-late' ? ('Now ends ' + endStr) : ('Ends ' + endStr);

    mid.innerHTML = ''
      + '<div class="ms-bar-track"><div class="' + fillCls + '" id="ms-bar-fill" style="width:' + (mode === 'running-late' ? 100 : pct) + '%;"></div></div>'
      + '<div class="ms-bar-meta"><span>Started ' + esc(startStr) + '</span><span>' + esc(rightLabel) + '</span></div>';
  }

  function tickCountdown() {
    var d = state.data;
    if (!d) return;
    var mode = d.phase || 'active';

    if (mode === 'closing' && d.startsAt) {
      var rem = Math.max(0, new Date(d.startsAt).getTime() - nowServerMs());
      if (el('ms-metric')) el('ms-metric').textContent = fmtCountdown(rem);
      if (rem === 0) fetchStatus();
    } else if (mode === 'active') {
      if (d.endsAt) {
        var remEnd = Math.max(0, new Date(d.endsAt).getTime() - nowServerMs());
        if (el('ms-metric')) el('ms-metric').textContent = fmtCountdown(remEnd);
        if (d.startsAt) {
          var sMs = new Date(d.startsAt).getTime();
          var eMs = new Date(d.endsAt).getTime();
          var pct = Math.max(4, Math.min(99, Math.round(((nowServerMs() - sMs) / Math.max(1000, eMs - sMs)) * 100)));
          if (el('ms-bar-fill')) el('ms-bar-fill').style.width = pct + '%';
        }
        if (remEnd === 0) {
          if (d.timetableActive) {
            if (el('ms-metric')) el('ms-metric').textContent = '00:00:00';
            if (el('ms-metric-sub')) el('ms-metric-sub').textContent = 'Window ended · reopening…';
            var nowTick = Date.now();
            if (!state.lastZeroFetchAt || (nowTick - state.lastZeroFetchAt) >= 3000) {
              state.lastZeroFetchAt = nowTick;
              fetchStatus();
            }
          } else {
            d.phase = 'running-late';
            render();
          }
        }
      } else if (el('ms-metric')) {
        el('ms-metric').textContent = 'LIVE';
      }
    }
  }

  function render() {
    var d = state.data || {};
    var mode = d.phase === 'running-late' ? 'running-late' : (d.phase === 'closing' ? 'closing' : 'active');
    if (el('ms-stage')) el('ms-stage').setAttribute('data-state', mode);
    var fav = document.querySelector('link[rel~="icon"]');
    if (fav && fav.getAttribute('href') !== '/assets/MusterMaintenance.png') {
      fav.setAttribute('type', 'image/png');
      fav.setAttribute('href', '/assets/MusterMaintenance.png');
    }

    if (mode === 'closing') {
      if (el('ms-pill-text')) el('ms-pill-text').textContent = 'Closing for maintenance';
      if (el('ms-title')) el('ms-title').innerHTML = 'You’ve been<br>signed out.';
      if (el('ms-subtitle')) {
        el('ms-subtitle').textContent = 'Maintenance starts at ' + fmtClock(d.startsAt) + '. Your open work was saved automatically.';
      }
      if (el('ms-eyebrow')) el('ms-eyebrow').textContent = 'MAINTENANCE STARTS IN';
      if (el('ms-metric-sub')) {
        el('ms-metric-sub').textContent = d.endsAt ? ('Back around ' + fmtClock(d.endsAt) + ' today') : 'Please check back soon';
      }
      renderClosingMiddle(d);
      renderReassurance('closing');
      tickCountdown();
    } else if (mode === 'running-late') {
      var origStr = d.originalEndTime ? fmtClock(d.originalEndTime) : (d.endsAt ? fmtClock(d.endsAt) : 'earlier');
      if (el('ms-pill-text')) el('ms-pill-text').textContent = 'Running late';
      if (el('ms-title')) el('ms-title').innerHTML = 'Taking a little<br>longer.';
      if (el('ms-subtitle')) {
        el('ms-subtitle').textContent = 'We planned to be done by ' + origStr + '. Thank you for your patience.';
      }
      if (el('ms-eyebrow')) el('ms-eyebrow').textContent = 'NEW EXPECTED TIME';
      var isExtended = Boolean(d.extendedByMinutes && d.extendedAt && d.endsAt && new Date(d.endsAt).getTime() > nowServerMs());
      if (el('ms-metric')) {
        el('ms-metric').textContent = isExtended ? fmtClock(d.endsAt) : 'Extending…';
      }
      if (el('ms-metric-sub')) {
        el('ms-metric-sub').textContent = isExtended
          ? ('Extended by ' + d.extendedByMinutes + ' min at ' + fmtClock(d.extendedAt) + ' · was ' + origStr)
          : ('Planned end ' + origStr + ' passed · waiting for update');
      }
      renderBarMiddle('running-late', d);
      renderReassurance('running-late');
    } else {
      if (el('ms-pill-text')) el('ms-pill-text').textContent = 'Scheduled maintenance';
      if (el('ms-title')) el('ms-title').innerHTML = 'We’ll be right<br>back.';
      if (el('ms-subtitle')) {
        el('ms-subtitle').textContent = d.message || 'System is under scheduled maintenance. Please try again later.';
      }
      if (el('ms-eyebrow')) el('ms-eyebrow').textContent = 'EXPECTED BACK IN';
      if (el('ms-metric-sub')) {
        el('ms-metric-sub').textContent = d.endsAt ? ('around ' + fmtClock(d.endsAt) + ' today') : 'returning soon';
      }
      renderBarMiddle('active', d);
      renderReassurance('active');
      tickCountdown();
    }
  }

  function applyPreviewIfRequested() {
    var m = /[?&]preview=([a-z-]+)/i.exec(window.location.search || '');
    var mode = m ? m[1].toLowerCase() : null;
    if (!mode && document.referrer && document.referrer.indexOf('/control') !== -1) {
      mode = 'active';
    }
    if (!mode) return false;
    var now = Date.now();
    if (mode === 'closing') {
      state.data = {
        phase: 'closing',
        startsAt: new Date(now + 4 * 60000).toISOString(),
        endsAt: new Date(now + 124 * 60000).toISOString(),
        closingSummary: { attendanceSavedCount: 2, jobsStoppedCount: 1, signedOutAt: new Date(now - 60000).toISOString() }
      };
    } else if (mode === 'late' || mode === 'running-late') {
      state.data = {
        phase: 'running-late',
        startsAt: new Date(now - 115 * 60000).toISOString(),
        originalEndTime: new Date(now - 2 * 60000).toISOString(),
        endsAt: new Date(now + 28 * 60000).toISOString(),
        extendedByMinutes: 30,
        extendedAt: new Date(now - 60000).toISOString()
      };
    } else {
      state.data = {
        phase: 'active',
        startsAt: new Date(now - 35 * 60000).toISOString(),
        endsAt: new Date(now + 72 * 60000).toISOString(),
        message: 'System is under scheduled maintenance. Please try again later.'
      };
    }
    render();
    return true;
  }

  function fetchStatus(isManual) {
    var btn = el('ms-check-btn');
    if (btn) btn.disabled = true;

    fetch('/api/system/maintenance/public-status?_t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (resp) {
        if (btn) btn.disabled = false;
        var d = (resp && resp.data) || resp;
        if (!d) return;

        if (d.serverTime) {
          var srvMs = new Date(d.serverTime).getTime();
          if (Number.isFinite(srvMs)) state.serverOffsetMs = srvMs - Date.now();
        }

        if (d.phase === 'closing' || d.phase === 'active' || d.phase === 'running-late' || d.active) {
          state.data = d;
          render();
          return;
        }

        if (applyPreviewIfRequested()) return;

        // Back online / normal: return automatically to sign-in
        window.location.replace('/signin');
      })
      .catch(function () {
        if (btn) btn.disabled = false;
        if (isManual === true) {
          var sub = el('ms-subtitle');
          if (sub) sub.textContent = 'Still checking — unable to reach the server right now. Please try again in a moment.';
        }
      });
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (el('ms-check-btn')) {
      el('ms-check-btn').addEventListener('click', function () { fetchStatus(true); });
    }
    fetchStatus();
    state.countdownTimer = setInterval(tickCountdown, 1000);
    state.pollTimer = setInterval(fetchStatus, POLL_MS);
  });
})();
