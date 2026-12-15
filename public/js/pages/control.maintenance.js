/**
 * public/js/pages/control.maintenance.js
 * Redesigned Control Panel -> Maintenance Mode page.
 * Vanilla ES5/ES6+ script (no framework, no build step).
 */
(function () {
  'use strict';

  var DEFAULT_MSG = 'System is under scheduled maintenance. Please try again later.';
  var TZ = 'Asia/Kolkata';

  var S = {
    data: null,
    activeTab: 'overview',
    roles: { teacher: false, student: false, admin: false },
    specialUsers: [],
    isSudo: false,
    diag: null,
    diagLoading: false,
    slotsData: null,
    weekStart: '',
    slotView: 'week',
    sched: {
      editingTrackId: null,
      lastDurationMs: 2 * 3600000,
      headsUpMinutes: 30,
      freezeMinutes: 15,
      signOutMinutes: 5,
      userEditedStart: false,
      roles: { teacher: false, student: false, admin: false },
      userEditedRoles: false
    },
    countdownTimer: null,
    liveCheckTimer: null,
    srvLogTimer: null,
    srvLogSince: null,
    diagDebounceTimer: null,
    specSearchTimer: null,
    expiryAutoShown: false,
    expiryDismissedKey: '',
    ttActiveWindow: null,
    ttCanStop: false
  };

  function el(id) {
    return document.getElementById(id);
  }

  function say(msg, type) {
    if (typeof showToast === 'function') showToast(msg, type || 'info');
  }

  function esc(v) {
    return escapeHtml(v === null || v === undefined ? '' : String(v));
  }

  function isOnPage() {
    var pg = el('pg-maintenance');
    return Boolean(pg && pg.classList.contains('act'));
  }

  // ── Timezone helpers (IST / institution timezone) ─────────────────────────
  function istParts(input) {
    var d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return null;
    var fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
    var parts = fmt.formatToParts(d);
    var map = {};
    for (var i = 0; i < parts.length; i++) {
      map[parts[i].type] = parts[i].value;
    }
    var hr = map.hour === '24' ? '00' : map.hour;
    return {
      year: map.year,
      month: map.month,
      day: map.day,
      ymd: map.year + '-' + map.month + '-' + map.day,
      hm: hr + ':' + map.minute,
      hms: hr + ':' + map.minute + ':' + map.second,
      minutes: Number(hr) * 60 + Number(map.minute)
    };
  }

  function todayIstYmd() {
    var p = istParts(new Date());
    return p ? p.ymd : '';
  }

  function addDaysToYmd(ymd, delta) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd;
    var seg = ymd.split('-').map(Number);
    var dt = new Date(Date.UTC(seg[0], seg[1] - 1, seg[2] + delta, 12, 0, 0));
    return dt.toISOString().slice(0, 10);
  }

  function parseIstYmdHm(ymd, hm) {
    if (!ymd || !hm) return null;
    var d = new Date(ymd + 'T' + hm + ':00+05:30');
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function mondayOfWeekYmd(ymd) {
    var seg = ymd.split('-').map(Number);
    var utcNoon = new Date(Date.UTC(seg[0], seg[1] - 1, seg[2], 12, 0, 0));
    var dow = utcNoon.getUTCDay(); // 0=Sun..6=Sat
    var shift = dow === 0 ? -6 : (1 - dow);
    return addDaysToYmd(ymd, shift);
  }

  function fmtDateChip(ymd) {
    if (!ymd) return 'Pick date';
    var today = todayIstYmd();
    var tomorrow = addDaysToYmd(today, 1);
    var d = parseIstYmdHm(ymd, '12:00');
    if (!d) return ymd;
    var monDay = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: TZ });
    if (ymd === today) return 'Today · ' + monDay;
    if (ymd === tomorrow) return 'Tomorrow · ' + monDay;
    var wk = d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: TZ });
    return wk + ', ' + monDay;
  }

  function fmtShortWhen(input) {
    var d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return '—';
    var p = istParts(d);
    if (!p) return '—';
    var today = todayIstYmd();
    var tomorrow = addDaysToYmd(today, 1);
    if (p.ymd === today) return 'Today, ' + p.hm;
    if (p.ymd === tomorrow) return 'Tomorrow, ' + p.hm;
    var dayStr = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: TZ });
    return dayStr + ', ' + p.hm;
  }

  function fmtDayMonth(input) {
    var d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: TZ });
  }

  function fmtClockHm(input) {
    var p = istParts(input);
    return p ? p.hm : '—';
  }

  function fmtDurationMs(ms) {
    var sec = Math.max(0, Math.floor(ms / 1000));
    var days = Math.floor(sec / 86400);
    var hrs = Math.floor((sec % 86400) / 3600);
    var mins = Math.floor((sec % 3600) / 60);
    var secs = sec % 60;
    if (days > 0) return days + 'd ' + String(hrs).padStart(2, '0') + ':' + String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
    return String(hrs).padStart(2, '0') + ':' + String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  function fmtShortSpan(ms) {
    var mins = Math.max(0, Math.round(ms / 60000));
    if (mins < 60) return mins + 'm';
    var h = Math.floor(mins / 60);
    var m = mins % 60;
    return m ? (h + 'h ' + m + 'm') : (h + 'h');
  }

  function fmtRelativeTime(input) {
    var d = new Date(input);
    if (Number.isNaN(d.getTime())) return '';
    var diffMin = Math.round((Date.now() - d.getTime()) / 60000);
    if (Math.abs(diffMin) < 1) return 'just now';
    if (diffMin > 0 && diffMin < 60) return diffMin + 'm ago';
    if (diffMin >= 60 && diffMin < 1440) return Math.floor(diffMin / 60) + 'h ago';
    return fmtShortWhen(d);
  }

  // ── Role helpers ──────────────────────────────────────────────────────────
  function syncRolesFromArray(arr, target) {
    var list = Array.isArray(arr) ? arr : [];
    var obj = target || S.roles;
    obj.teacher = list.indexOf('teacher') !== -1 || list.indexOf('hod') !== -1;
    obj.student = list.indexOf('student') !== -1;
    obj.admin = list.indexOf('admin') !== -1 || list.indexOf('subadmin') !== -1 || list.indexOf('superadmin') !== -1;
  }

  function selectedRolesArray(target) {
    var obj = target || S.roles;
    var out = [];
    if (obj.teacher) out.push('teacher');
    if (obj.student) out.push('student');
    if (obj.admin) {
      out.push('subadmin');
      out.push('superadmin');
    }
    return out;
  }

  function formatRolesSummary(rolesArr) {
    var list = Array.isArray(rolesArr) ? rolesArr : [];
    var names = [];
    if (list.indexOf('teacher') !== -1 || list.indexOf('hod') !== -1) names.push('Teachers');
    if (list.indexOf('student') !== -1) names.push('Students');
    if (list.indexOf('admin') !== -1 || list.indexOf('subadmin') !== -1 || list.indexOf('superadmin') !== -1) {
      names.push('Admins (Sub, Super)');
    }
    if (!names.length) return 'None';
    if (names.length === 3) return 'All non-Sudo roles';
    return names.join(', ');
  }

  function formatCompactRoles(rolesArr) {
    var list = Array.isArray(rolesArr) ? rolesArr : [];
    var names = [];
    if (list.indexOf('teacher') !== -1 || list.indexOf('hod') !== -1) names.push('Teachers');
    if (list.indexOf('student') !== -1) names.push('Students');
    if (list.indexOf('admin') !== -1 || list.indexOf('subadmin') !== -1 || list.indexOf('superadmin') !== -1) {
      names.push('Admins');
    }
    return names.length ? names.join(', ') : 'None';
  }

  // ── Window setup getters/setters ──────────────────────────────────────────
  function getSetupEndDate() {
    var ymd = el('mt-end-date') ? el('mt-end-date').value : '';
    var hm = el('mt-end-time') ? el('mt-end-time').value : '';
    return parseIstYmdHm(ymd, hm);
  }

  function setSetupEndDate(dateObj) {
    var p = dateObj ? istParts(dateObj) : null;
    if (el('mt-end-date')) el('mt-end-date').value = p ? p.ymd : '';
    if (el('mt-end-time')) el('mt-end-time').value = p ? p.hm : '';
    refreshSetupEndDisplay();
  }

  function refreshSetupEndDisplay() {
    if (el('mt-end-date-fld')) el('mt-end-date-fld').classList.remove('err');
    if (el('mt-end-time-fld')) el('mt-end-time-fld').classList.remove('err');
  }

  function renderRoleCardGroup(rolesObj, btnPrefix, subPrefix) {
    var keys = ['teacher', 'student', 'admin'];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var on = Boolean(rolesObj && rolesObj[k]);
      var btn = el(btnPrefix + k);
      var sub = el(subPrefix + k);
      if (btn) {
        btn.classList.toggle('blk', on);
        btn.classList.toggle('ok', !on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      if (sub) {
        sub.textContent = on ? 'Blocked from signing in' : 'Allowed to sign in';
      }
    }
  }

  function renderScheduleRolesState() {
    renderRoleCardGroup(S.sched.roles, 'mt-sched-role-', 'mt-sched-role-sub-');
    if (el('mt-sched-roles-lbl')) {
      el('mt-sched-roles-lbl').textContent = formatRolesSummary(selectedRolesArray(S.sched.roles));
    }
  }

  function renderWindowSetupState() {
    renderRoleCardGroup(S.roles, 'mt-role-', 'mt-role-sub-');

    // Preview box
    var msgVal = el('mt-msg-input') ? el('mt-msg-input').value.trim() : '';
    if (el('mt-preview-msg')) {
      el('mt-preview-msg').textContent = msgVal || DEFAULT_MSG;
    }
    var endD = getSetupEndDate();
    if (el('mt-preview-back')) {
      el('mt-preview-back').textContent = endD ? ('Back around ' + fmtShortWhen(endD)) : 'Back around —';
    }
  }

  // ── Topbar global banner sync ─────────────────────────────────────────────
  function syncTopBanner(d) {
    if (typeof window.syncMaintBanner === 'function') {
      window.syncMaintBanner(d);
    }
    if (window.Guard && typeof window.Guard.syncBrandMaintenanceLogo === 'function') {
      if (window.Guard.publicSettings && d) {
        window.Guard.publicSettings.maintenance = Object.assign({}, window.Guard.publicSettings.maintenance || {}, {
          active: Boolean(d.active),
          endTime: d.endTime || null,
          message: d.message || ''
        });
      }
      window.Guard.syncBrandMaintenanceLogo(Boolean(d && d.active));
    }
    var banner = el('maint-banner');
    if (banner) {
      if (d && d.active) banner.classList.remove('hidden');
      else banner.classList.add('hidden');
    }
  }

  // ── Hero rendering (OFF vs ACTIVE countdown) ──────────────────────────────
  function stopCountdown() {
    if (S.countdownTimer) {
      clearInterval(S.countdownTimer);
      S.countdownTimer = null;
    }
  }

  function stopLiveChecks() {
    if (S.liveCheckTimer) {
      clearInterval(S.liveCheckTimer);
      S.liveCheckTimer = null;
    }
  }

  function stopServerLogPoll() {
    if (S.srvLogTimer) {
      clearInterval(S.srvLogTimer);
      S.srvLogTimer = null;
    }
    var btn = el('mt-srv-poll-btn');
    var dot = el('mt-srv-poll-dot');
    if (btn) btn.classList.remove('pri');
    if (dot) dot.style.background = '#9ca3af';
  }

  function updateOffChecklist() {
    var roles = selectedRolesArray();
    var endD = getSetupEndDate();
    var now = Date.now();
    var msg = el('mt-msg-input') ? el('mt-msg-input').value.trim() : '';

    var rolesEl = el('mt-chk-roles');
    var rolesTxt = el('mt-chk-roles-txt');
    if (rolesEl && rolesTxt) {
      var hasRoles = roles.length > 0;
      rolesEl.classList.toggle('miss', !hasRoles);
      rolesTxt.textContent = hasRoles ? ('Roles picked: ' + formatCompactRoles(roles)) : 'Pick roles to block';
    }

    var endEl = el('mt-chk-end');
    var endTxt = el('mt-chk-end-txt');
    if (endEl && endTxt) {
      var validEnd = Boolean(endD && endD.getTime() > now);
      endEl.classList.toggle('miss', !validEnd);
      endTxt.textContent = validEnd ? ('Ends ' + fmtShortWhen(endD)) : 'End time needed';
    }

    var msgEl = el('mt-chk-msg');
    var msgTxt = el('mt-chk-msg-txt');
    if (msgEl && msgTxt) {
      var hasMsg = msg.length > 0;
      msgEl.classList.toggle('miss', !hasMsg);
      msgTxt.textContent = hasMsg ? 'Message written' : 'Message needed';
    }
  }

  function tickActiveHero() {
    var d = S.data;
    if (!d || !d.active) {
      stopCountdown();
      return;
    }

    var nowMs = Date.now();
    var endMs = d.endTime ? new Date(d.endTime).getTime() : NaN;
    var startMs = d.startedAt ? new Date(d.startedAt).getTime() : nowMs;
    if (Number.isNaN(startMs) || startMs > nowMs) startMs = nowMs;

    var dotEl = el('mt-hero-on-dot');
    var lbEl = el('mt-hero-on-lb');
    var cdEl = el('mt-hero-cd');
    var subEl = el('mt-hero-cd-sub');
    var fillEl = el('mt-hero-bar-fill');
    var startedEl = el('mt-hero-started');
    var pctEl = el('mt-hero-pct');
    var endsEl = el('mt-hero-ends');

    if (startedEl) startedEl.textContent = 'Started ' + fmtShortWhen(startMs);
    if (endsEl) endsEl.textContent = Number.isFinite(endMs) ? ('Ends ' + fmtShortWhen(endMs)) : 'Ends —';

    if (!Number.isFinite(endMs)) {
      if (lbEl) lbEl.textContent = 'Maintenance active';
      if (cdEl) cdEl.textContent = 'LIVE';
      if (subEl) subEl.textContent = 'No end time configured';
      if (fillEl) fillEl.style.width = '50%';
      if (pctEl) pctEl.textContent = 'Ongoing';
      return;
    }

    var diff = endMs - nowMs;
    var total = Math.max(1000, endMs - startMs);
    var elapsed = Math.max(0, Math.min(total, nowMs - startMs));
    var pct = Math.max(0, Math.min(100, Math.round((elapsed / total) * 100)));

    if (fillEl) fillEl.style.width = pct + '%';
    if (pctEl) pctEl.textContent = pct + '% elapsed';

    if (diff <= 0) {
      if (lbEl) {
        lbEl.textContent = 'Window ended';
        lbEl.style.color = '#fca5a5';
      }
      if (dotEl) dotEl.style.background = '#ef4444';
      if (cdEl) cdEl.textContent = '00:00:00';
      if (subEl) subEl.textContent = 'ended ' + fmtRelativeTime(endMs) + ' · extend or bring online';

      var expiryKey = String(d.endTime || '');
      if (!S.expiryAutoShown && S.expiryDismissedKey !== expiryKey) {
        S.expiryAutoShown = true;
        openExpiryModal();
      }
    } else {
      if (lbEl) {
        lbEl.textContent = 'Maintenance active';
        lbEl.style.color = 'var(--mt-am)';
      }
      if (dotEl) dotEl.style.background = 'var(--mt-am)';
      if (cdEl) cdEl.textContent = fmtDurationMs(diff);
      if (subEl) subEl.textContent = 'remaining · ends ' + fmtShortWhen(endMs);
    }
  }

  function renderHero() {
    var d = S.data || {};
    var active = Boolean(d.active);
    var offEl = el('mt-hero-off');
    var onEl = el('mt-hero-on');

    if (offEl) offEl.style.display = active ? 'none' : '';
    if (onEl) onEl.style.display = active ? '' : 'none';

    if (active) {
      var noteEl = el('mt-hero-blocked-note');
      if (noteEl) {
        var rLabel = formatRolesSummary(d.affectedRoles);
        noteEl.textContent = rLabel === 'None'
          ? 'No roles are currently blocked.'
          : (rLabel + ' are blocked right now.');
      }
      tickActiveHero();
      stopCountdown();
      S.countdownTimer = setInterval(tickActiveHero, 1000);
    } else {
      stopCountdown();
      updateOffChecklist();
      var startBtn = el('mt-start-btn');
      if (startBtn) startBtn.disabled = false;
    }
    renderTimetableActiveCard();
  }

  function renderTimetableActiveCard() {
    var slot = el('mt-overview-hero-slot');
    if (!slot) return;
    var oldCard = el('mt-tt-active-card');
    var win = S.ttActiveWindow;
    if (!win || win.status !== 'active') {
      if (oldCard && oldCard.parentNode) oldCard.parentNode.removeChild(oldCard);
      return;
    }

    if (!oldCard) {
      oldCard = document.createElement('div');
      oldCard.id = 'mt-tt-active-card';
      slot.appendChild(oldCard);
    }

    var tid = win.trackId || win._id || '';
    var endTxt = win.endTime ? fmtShortWhen(win.endTime) : '—';
    var clsList = Array.isArray(win.classNames) && win.classNames.length ? win.classNames.slice(0, 4).join(', ') : '';
    oldCard.style.cssText = 'margin-top:12px;border:1px solid var(--mt-amBr,#f59e0b);background:var(--mt-amBg,#fffbeb);border-radius:14px;padding:16px 20px;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;';
    oldCard.innerHTML = ''
      + '<div style="min-width:0;flex:1 1 260px;">'
      +   '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">'
      +     '<span class="mt-dot mt-pulse" style="width:8px;height:8px;margin:0;background:var(--mt-am);"></span>'
      +     '<span style="font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--mt-amD);">Timetable Maintenance Active · ' + esc(tid) + '</span>'
      +   '</div>'
      +   '<div style="font-size:15px;font-weight:700;color:var(--mt-ink);margin-top:4px;">Booked by ' + esc(win.coordinatorName || 'Timetable Coordinator') + ' · Ends ' + esc(endTxt) + '</div>'
      +   '<div style="font-size:12.5px;color:var(--mt-mut);margin-top:2px;">'
      +     (clsList ? ('Classes: ' + esc(clsList) + ' · ') : '')
      +     'Non-exempt users see the maintenance screen while this timetable window is active.'
      +   '</div>'
      + '</div>'
      + (S.ttCanStop
        ? '<button type="button" class="mt-btn" id="mt-tt-stop-hero-btn" style="background:var(--mt-rd,#dc2626);border-color:var(--mt-rd,#dc2626);color:#fff;font-weight:700;">Stop timetable maintenance</button>'
        : '');

    var stopBtn = el('mt-tt-stop-hero-btn');
    if (stopBtn) {
      stopBtn.addEventListener('click', function () {
        if (stopBtn.getAttribute('data-armed') !== '1') {
          stopBtn.setAttribute('data-armed', '1');
          stopBtn.textContent = 'Confirm stop?';
          setTimeout(function () {
            if (stopBtn && stopBtn.parentNode && stopBtn.getAttribute('data-armed') === '1') {
              stopBtn.removeAttribute('data-armed');
              stopBtn.textContent = 'Stop timetable maintenance';
            }
          }, 4000);
          return;
        }
        withBtn(stopBtn, { busy: 'Stopping…', done: 'Stopped' }, function () {
          return apiCall('POST', '/timetable/maintenance-windows/' + encodeURIComponent(tid) + '/end-early', {
            reason: 'Stopped early by administrator from Control Maintenance'
          }).then(function (d) {
            if (!d || d.error) throw new Error((d && d.error) || 'Failed to stop timetable maintenance.');
            S.ttActiveWindow = null;
            S.ttCanStop = false;
            renderTimetableActiveCard();
            loadScheduleSlots();
            loadActivityLog();
            fetchDiagnostics();
            return d;
          });
        }).catch(function () {
          stopBtn.removeAttribute('data-armed');
          stopBtn.textContent = 'Stop timetable maintenance';
          if (typeof dbToast === 'function') dbToast('Couldn’t stop the timetable maintenance window. Please try again.', 'error');
        });
      });
    }
  }

  // ── Sign-in Gate (reflects live saved DB status only) ─────────────────────
  function renderSignInGate() {
    var d = S.data || {};
    var active = Boolean(d.active);
    var rolesForGate = active && Array.isArray(d.affectedRoles) ? d.affectedRoles : [];

    var teacherBlk = rolesForGate.indexOf('teacher') !== -1 || rolesForGate.indexOf('hod') !== -1;
    var studentBlk = rolesForGate.indexOf('student') !== -1;
    var adminBlk = rolesForGate.indexOf('admin') !== -1 || rolesForGate.indexOf('subadmin') !== -1 || rolesForGate.indexOf('superadmin') !== -1;

    var blockedCount = (teacherBlk ? 1 : 0) + (studentBlk ? 1 : 0) + (adminBlk ? 1 : 0);
    var allowedCount = 4 - blockedCount;

    var iconEl = el('mt-gate-icon');
    var badgeEl = el('mt-gate-badge');
    var subEl = el('mt-gate-sub');
    var bannerEl = el('mt-gate-banner');
    var bannerTxt = el('mt-gate-banner-txt');

    if (iconEl) {
      iconEl.className = 'mt-ch-ic ' + (active ? 'am' : 'gr');
    }
    if (badgeEl) {
      badgeEl.textContent = active ? 'Right now' : 'Current Status';
      badgeEl.style.background = active ? 'var(--mt-amBg)' : 'var(--mt-bg)';
      badgeEl.style.color = active ? 'var(--mt-amD)' : 'var(--mt-mut)';
    }
    if (subEl) {
      subEl.textContent = active
        ? (allowedCount + ' of 4 roles still sign in')
        : '4 of 4 roles can sign in';
    }
    if (bannerEl && bannerTxt) {
      if (active) {
        bannerEl.style.background = blockedCount > 0 ? 'var(--mt-rdBg)' : 'var(--mt-amBg)';
        bannerEl.style.borderColor = blockedCount > 0 ? 'var(--mt-rdBr)' : 'var(--mt-amBr)';
        bannerEl.style.color = blockedCount > 0 ? 'var(--mt-rd)' : 'var(--mt-amD)';
        bannerTxt.textContent = blockedCount > 0
          ? ('Maintenance is on — ' + formatCompactRoles(rolesForGate) + ' blocked')
          : 'Maintenance is on — no roles are blocked';
      } else {
        bannerEl.style.background = 'var(--mt-gLt)';
        bannerEl.style.borderColor = 'var(--mt-pill)';
        bannerEl.style.color = 'var(--mt-gK)';
        bannerTxt.textContent = 'Everyone can sign in right now.';
      }
    }

    var rows = [
      {
        title: 'Teacher',
        sub: active ? (teacherBlk ? 'Blocked now' : 'Can sign in now') : 'Signed in OK',
        blocked: active && teacherBlk,
        icon: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/></svg>',
        alwaysOn: false,
        hasInfo: false
      },
      {
        title: 'Student',
        sub: active ? (studentBlk ? 'Blocked now' : 'Can sign in now') : 'Signed in OK',
        blocked: active && studentBlk,
        icon: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
        alwaysOn: false,
        hasInfo: false
      },
      {
        title: 'Admins',
        extra: '(Sub, Super)',
        sub: active ? (adminBlk ? 'Blocked now' : 'Can sign in now') : 'Signed in OK',
        blocked: active && adminBlk,
        icon: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><polyline points="16 11 18 13 22 9"/></svg>',
        alwaysOn: false,
        hasInfo: true
      },
      {
        title: 'Sudo Admin',
        sub: 'Platform owner',
        blocked: false,
        icon: '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
        alwaysOn: true,
        hasInfo: false
      }
    ];

    var html = '';
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var tagHtml = '';
      if (r.alwaysOn) {
        tagHtml = '<span class="mt-tag" style="background:var(--mt-gLt);color:var(--mt-gK);">Always ON</span>';
      } else if (r.blocked) {
        tagHtml = '<span class="mt-tag" style="background:var(--mt-rdBg);color:var(--mt-rd);">Blocked</span>';
      } else {
        tagHtml = '<span class="mt-tag" style="background:var(--mt-gLt);color:var(--mt-gK);">Allowed</span>';
      }

      var infoTip = r.hasInfo
        ? '<span class="mt-tw" tabindex="0" aria-label="Sudo Admin exclusion info" style="display:inline-flex;align-items:center;cursor:help;">'
          + '<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" style="color:var(--mt-mut);"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
          + '<span class="mt-tip">Sudo Admin is always excluded. It can always sign in, whatever you choose here.</span>'
          + '</span>'
        : '';

      html += '<div class="mt-gate-row">'
        + '<div class="mt-gate-ico">' + r.icon + '</div>'
        + '<div style="flex:1;min-width:0;">'
        + '<div style="font-size:13.5px;font-weight:600;color:var(--mt-ink);display:flex;align-items:center;gap:6px;flex-wrap:wrap;">'
        + '<span>' + esc(r.title) + '</span>'
        + (r.extra ? '<span style="font-size:12px;font-weight:500;color:var(--mt-mut);">' + esc(r.extra) + '</span>' : '')
        + infoTip
        + '</div>'
        + '<div style="font-size:12px;color:var(--mt-mut);">' + esc(r.sub) + '</div>'
        + '</div>'
        + tagHtml
        + '</div>';
    }

    if (el('mt-gate-rows')) {
      el('mt-gate-rows').innerHTML = html;
    }
  }

  // ── Safety Test (OFF) / Live Checks (ON) ──────────────────────────────────
  function statusBadgeIcon(status) {
    if (status === 'error') {
      return '<span class="mt-ck" style="background:var(--mt-rd);"><svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></span>';
    }
    if (status === 'warn') {
      return '<span class="mt-ck" style="background:var(--mt-am);color:var(--mt-ink);font-weight:800;font-size:13px;">!</span>';
    }
    return '<span class="mt-ck" style="background:var(--mt-g2);"><svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></span>';
  }

  function renderDiagnostics() {
    var d = S.data || {};
    var active = Boolean(d.active);
    var diag = S.diag;

    if (el('mt-diag-title')) el('mt-diag-title').textContent = active ? 'Live checks' : 'Safety test';
    if (el('mt-diag-sub')) el('mt-diag-sub').textContent = active ? 'Auto-runs every 60 s' : 'Quick dry-run on live DB counts';
    if (el('mt-diag-rerun-lbl')) el('mt-diag-rerun-lbl').textContent = active ? 'Check now' : 'Run again';

    var pill = el('mt-diag-pill');
    var body = el('mt-diag-body');
    var meta = el('mt-diag-meta');
    var rerunBtn = el('mt-diag-rerun-btn');
    var hasSetupEnd = Boolean(getSetupEndDate());

    if (!diag) {
      if (!active && !hasSetupEnd) {
        if (rerunBtn) rerunBtn.disabled = true;
        if (pill) {
          pill.textContent = 'Set end time';
          pill.style.background = 'var(--mt-bg)';
          pill.style.color = 'var(--mt-mut)';
        }
        if (meta) meta.textContent = 'Set Ends date & time in Window setup';
        if (body) {
          body.innerHTML = '<div style="font-size:12.5px;color:var(--mt-mut);padding:12px 0;">Set an end date and time in Window setup to run the safety test.</div>';
        }
        return;
      }
      if (rerunBtn) rerunBtn.disabled = false;
      if (pill) {
        pill.textContent = 'Checking…';
        pill.style.background = 'var(--mt-bg)';
        pill.style.color = 'var(--mt-mut)';
      }
      return;
    }
    if (rerunBtn) rerunBtn.disabled = false;

    var checkedStr = diag.checkedAt ? ('Checked ' + fmtClockHm(diag.checkedAt) + ' · ' + (diag.durationMs || 1) + ' ms') : 'Checked';
    if (meta) meta.textContent = checkedStr;

    var html = '';
    if (!active && diag.safetyTest) {
      var st = diag.safetyTest;
      var wCount = Number(st.warningCount || 0);
      if (pill) {
        if (wCount > 0) {
          pill.textContent = wCount + ' warning' + (wCount === 1 ? '' : 's');
          pill.style.background = 'var(--mt-amBg)';
          pill.style.color = 'var(--mt-amD)';
        } else {
          pill.textContent = 'All clear';
          pill.style.background = 'var(--mt-gLt)';
          pill.style.color = 'var(--mt-gK)';
        }
      }

      var ifs = st.ifServerStops || {};
      var serverItems = [
        { key: 'requestsInFlight', title: 'Requests in flight', item: ifs.requestsInFlight },
        { key: 'liveAttendance', title: 'Live attendance', item: ifs.liveAttendance },
        { key: 'openSessions', title: 'Open sessions', item: ifs.openSessions },
        { key: 'databaseWrites', title: 'Database writes', item: ifs.databaseWrites }
      ];

      html += '<div class="mt-lb" style="margin-top:8px;">If the server stops</div>';
      for (var i = 0; i < serverItems.length; i++) {
        var row = serverItems[i];
        var item = row.item || { status: 'ok', text: '—' };
        var actionBtn = '';
        if (row.key === 'liveAttendance' && Number(item.count || 0) > 0) {
          actionBtn = '<button type="button" class="mt-btn xs lt" id="mt-notify-att-btn" style="margin-top:6px;">Notify them</button>';
        }
        html += '<div class="mt-diag-row">'
          + statusBadgeIcon(item.status)
          + '<div style="flex:1;min-width:0;">'
          + '<div style="font-size:13px;font-weight:700;color:var(--mt-ink);">' + esc(row.title) + '</div>'
          + '<div style="font-size:12.5px;color:var(--mt-mut);margin-top:1px;">' + esc(item.text || '') + '</div>'
          + actionBtn
          + '</div>'
          + '</div>';
      }

      var scheds = Array.isArray(st.schedulesInsideWindow) ? st.schedulesInsideWindow : [];
      html += '<div class="mt-lb" style="margin-top:12px;">Schedules inside the window</div>';
      for (var k = 0; k < scheds.length; k++) {
        var sc = scheds[k];
        var tagBg = sc.status === 'warn' ? 'var(--mt-amBg)' : 'var(--mt-bg)';
        var tagCol = sc.status === 'warn' ? 'var(--mt-amD)' : 'var(--mt-mut)';
        html += '<div class="mt-diag-row" style="padding:7px 0;">'
          + '<span class="mt-dot" style="width:9px;height:9px;margin-top:5px;background:' + (sc.status === 'warn' ? 'var(--mt-am)' : 'var(--mt-g2)') + ';"></span>'
          + '<div style="flex:1;min-width:0;">'
          + '<div style="font-size:12.5px;font-weight:700;color:var(--mt-ink);">' + esc(sc.title || '') + '</div>'
          + '<div style="font-size:12px;color:var(--mt-mut);">' + esc(sc.text || '') + '</div>'
          + '</div>'
          + (sc.tag ? '<span class="mt-tag" style="background:' + tagBg + ';color:' + tagCol + ';">' + esc(sc.tag) + '</span>' : '')
          + '</div>';
      }
    } else if (active && diag.liveChecks) {
      var lc = diag.liveChecks;
      var errCount = Number(lc.errorCount || 0);
      var warnCount = Number(lc.warningCount || 0);
      if (pill) {
        if (errCount > 0) {
          pill.textContent = errCount + ' issue' + (errCount === 1 ? '' : 's');
          pill.style.background = 'var(--mt-rdBg)';
          pill.style.color = 'var(--mt-rd)';
        } else if (warnCount > 0) {
          pill.textContent = warnCount + ' warning' + (warnCount === 1 ? '' : 's');
          pill.style.background = 'var(--mt-amBg)';
          pill.style.color = 'var(--mt-amD)';
        } else {
          pill.textContent = 'All clear';
          pill.style.background = 'var(--mt-gLt)';
          pill.style.color = 'var(--mt-gK)';
        }
      }

      var rightNow = Array.isArray(lc.serverRightNow) ? lc.serverRightNow : [];
      html += '<div class="mt-lb" style="margin-top:8px;">Server right now</div>';
      for (var r = 0; r < rightNow.length; r++) {
        var rn = rightNow[r];
        var retryBtn = rn.canRetry
          ? '<button type="button" class="mt-btn xs lt" id="mt-retry-mail-btn" style="margin-top:6px;">Retry now</button>'
          : '';
        html += '<div class="mt-diag-row">'
          + statusBadgeIcon(rn.status)
          + '<div style="flex:1;min-width:0;">'
          + '<div style="font-size:13px;font-weight:700;color:var(--mt-ink);">' + esc(rn.title || '') + '</div>'
          + '<div style="font-size:12.5px;color:var(--mt-mut);margin-top:1px;">' + esc(rn.text || '') + '</div>'
          + retryBtn
          + '</div>'
          + '</div>';
      }

      var during = Array.isArray(lc.schedulesDuringMaintenance) ? lc.schedulesDuringMaintenance : [];
      html += '<div class="mt-lb" style="margin-top:12px;">Schedules during maintenance</div>';
      for (var m = 0; m < during.length; m++) {
        var dm = during[m];
        html += '<div class="mt-diag-row" style="padding:7px 0;">'
          + '<span class="mt-dot" style="width:9px;height:9px;margin-top:5px;background:' + (dm.status === 'warn' ? 'var(--mt-am)' : 'var(--mt-g2)') + ';"></span>'
          + '<div style="flex:1;min-width:0;">'
          + '<div style="font-size:12.5px;font-weight:700;color:var(--mt-ink);">' + esc(dm.title || '') + '</div>'
          + '<div style="font-size:12px;color:var(--mt-mut);">' + esc(dm.text || '') + '</div>'
          + '</div>'
          + (dm.tag ? '<span class="mt-tag" style="background:var(--mt-amBg);color:var(--mt-amD);">' + esc(dm.tag) + '</span>' : '')
          + '</div>';
      }
    }

    if (body) body.innerHTML = html;

    var notifyBtn = el('mt-notify-att-btn');
    if (notifyBtn) {
      notifyBtn.addEventListener('click', handleNotifyLiveAttendance);
    }
    var retryMailBtn = el('mt-retry-mail-btn');
    if (retryMailBtn) {
      retryMailBtn.addEventListener('click', handleRetryMail);
    }
  }

  function fetchDiagnostics() {
    var isActive = Boolean(S.data && S.data.active);
    var setupEnd = getSetupEndDate();
    if (!isActive && !setupEnd) {
      S.diag = null;
      S.diagLoading = false;
      renderDiagnostics();
      return Promise.resolve();
    }
    if (S.diagLoading) return Promise.resolve();
    S.diagLoading = true;
    var endD = isActive
      ? (S.data.endTime ? new Date(S.data.endTime) : new Date(Date.now() + 2 * 3600000))
      : setupEnd;
    var roles = isActive
      ? (S.data.affectedRoles || [])
      : selectedRolesArray();
    var qs = '?windowEnd=' + encodeURIComponent(endD.toISOString())
      + (roles.length ? ('&roles=' + encodeURIComponent(roles.join(','))) : '');
    return apiCall('GET', '/system/maintenance/diagnostics' + qs).then(function (d) {
      S.diagLoading = false;
      if (d && !d.error) {
        S.diag = d.data || d;
        renderDiagnostics();
      }
    }).catch(function () {
      S.diagLoading = false;
    });
  }

  function scheduleDiagnosticsRefresh() {
    clearTimeout(S.diagDebounceTimer);
    S.diagDebounceTimer = setTimeout(fetchDiagnostics, 350);
  }

  function handleNotifyLiveAttendance() {
    var btn = el('mt-notify-att-btn');
    withBtn(btn, { busy: 'Notifying…', done: 'Notified' }, function () {
      return apiCall('POST', '/system/maintenance/notify-live-attendance', {}).then(function (d) {
        if (!d || d.error) throw new Error((d && d.error) || 'Failed to notify teachers.');
        loadActivityLog();
        return d;
      });
    }).catch(function () {
      if (typeof dbToast === 'function') dbToast('Couldn’t notify the teachers. Please try again.', 'error');
    });
  }

  function handleRetryMail() {
    var btn = el('mt-retry-mail-btn');
    withBtn(btn, { busy: 'Retrying…', done: 'Retried' }, function () {
      return apiCall('POST', '/system/maintenance/retry-mail', {}).then(function (d) {
        if (!d || d.error) throw new Error((d && d.error) || 'Mail retry failed.');
        fetchDiagnostics();
        return d;
      });
    }).catch(function () {
      if (typeof dbToast === 'function') dbToast('Retrying the failed emails didn’t work. Please try again.', 'error');
    });
  }

  function fmtShortDayDate(input) {
    var d = input instanceof Date ? input : new Date(input);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ });
  }

  function setPhaseTimeCell(id, dt, startYmd) {
    var node = el(id);
    if (!node) return;
    var p = istParts(dt);
    node.textContent = '';
    if (!p) {
      node.textContent = '—';
      return;
    }
    node.appendChild(document.createTextNode(p.hm));
    if (startYmd && p.ymd !== startYmd) {
      var dayEl = document.createElement('span');
      dayEl.className = 'mt-ph-day';
      dayEl.textContent = fmtDayMonth(dt);
      node.appendChild(dayEl);
    }
  }

  function setScheduleEndDate(dateObj) {
    var p = dateObj ? istParts(dateObj) : null;
    if (el('mt-sched-end-date')) el('mt-sched-end-date').value = p ? p.ymd : '';
    if (el('mt-sched-end-time')) el('mt-sched-end-time').value = p ? p.hm : '';
  }

  // ── Schedule maintenance form & live overlap checking ─────────────────────
  function computeScheduledRange() {
    var ymd = el('mt-sched-date') ? el('mt-sched-date').value : '';
    var hm = el('mt-sched-time') ? el('mt-sched-time').value : '';
    var ey = el('mt-sched-end-date') ? el('mt-sched-end-date').value : '';
    var eh = el('mt-sched-end-time') ? el('mt-sched-end-time').value : '';
    var start = parseIstYmdHm(ymd, hm);
    var end = parseIstYmdHm(ey, eh);
    if (!start || !end) return null;

    var durationMinutes = Math.round((end.getTime() - start.getTime()) / 60000);
    return { start: start, end: end, durationMinutes: durationMinutes };
  }

  function findDraftConflicts(range) {
    if (!range) return [];
    var slots = (S.slotsData && Array.isArray(S.slotsData.slots)) ? S.slotsData.slots : [];
    var upcoming = (S.slotsData && Array.isArray(S.slotsData.upcoming)) ? S.slotsData.upcoming : [];
    var seen = {};
    var pool = [];
    slots.concat(upcoming).forEach(function (w) {
      if (!w || !w.trackId) return;
      if (S.sched.editingTrackId && w.trackId === S.sched.editingTrackId) return;
      if (seen[w.trackId]) return;
      seen[w.trackId] = true;
      pool.push(w);
    });

    var conflicts = [];
    var sMs = range.start.getTime();
    var eMs = range.end.getTime();
    for (var i = 0; i < pool.length; i++) {
      var item = pool[i];
      var wStart = new Date(item.startTime).getTime();
      var wEnd = new Date(item.endTime).getTime();
      if (Number.isFinite(wStart) && Number.isFinite(wEnd) && wStart < eMs && wEnd > sMs) {
        conflicts.push(item);
      }
    }
    return conflicts;
  }

  function refreshScheduleDisplays() {
    if (el('mt-sched-date-fld')) el('mt-sched-date-fld').classList.remove('err');
    if (el('mt-sched-time-fld')) el('mt-sched-time-fld').classList.remove('err');
    if (el('mt-sched-end-date-fld')) el('mt-sched-end-date-fld').classList.remove('err');
    if (el('mt-sched-end-time-fld')) el('mt-sched-end-time-fld').classList.remove('err');

    // Keep freeze < headsUp and signOut < freeze
    if (S.sched.freezeMinutes >= S.sched.headsUpMinutes) {
      S.sched.freezeMinutes = Math.max(5, Math.min(10, S.sched.headsUpMinutes - 5));
    }
    if (S.sched.signOutMinutes >= S.sched.freezeMinutes) {
      S.sched.signOutMinutes = 2;
    }

    var huBtns = document.querySelectorAll('#mt-sched-headsup-row .mt-chip');
    for (var j = 0; j < huBtns.length; j++) {
      huBtns[j].classList.toggle('on', Number(huBtns[j].getAttribute('data-headsup')) === S.sched.headsUpMinutes);
    }

    var frzBtns = document.querySelectorAll('#mt-sched-freeze-row .mt-chip');
    for (var f = 0; f < frzBtns.length; f++) {
      var fv = Number(frzBtns[f].getAttribute('data-freeze'));
      frzBtns[f].classList.toggle('on', fv === S.sched.freezeMinutes);
      frzBtns[f].disabled = !S.isSudo || fv >= S.sched.headsUpMinutes;
    }

    var soBtns = document.querySelectorAll('#mt-sched-signout-row .mt-chip');
    for (var so = 0; so < soBtns.length; so++) {
      var sv = Number(soBtns[so].getAttribute('data-signout'));
      soBtns[so].classList.toggle('on', sv === S.sched.signOutMinutes);
      soBtns[so].disabled = !S.isSudo || sv >= S.sched.freezeMinutes;
    }

    if (el('mt-ph-hd-1')) el('mt-ph-hd-1').textContent = 'Heads-up · ' + S.sched.headsUpMinutes + ' min before';
    if (el('mt-ph-hd-2')) el('mt-ph-hd-2').textContent = 'Freeze · ' + S.sched.freezeMinutes + ' min before';
    if (el('mt-ph-hd-3')) el('mt-ph-hd-3').textContent = 'Sign-out · ' + S.sched.signOutMinutes + ' min before';

    var range = computeScheduledRange();
    var endErrorMsg = '';
    if (range) {
      if (range.durationMinutes <= 0) {
        endErrorMsg = 'End date and time must be after the start time.';
      } else if (range.durationMinutes > 10080) {
        endErrorMsg = 'Scheduled windows can last up to 7 days (168 hours).';
      } else {
        S.sched.lastDurationMs = range.end.getTime() - range.start.getTime();
      }
      var startParts = istParts(range.start);
      var endParts = istParts(range.end);
      var startYmd = startParts ? startParts.ymd : '';
      var endYmd = endParts ? endParts.ymd : '';

      var tHu = new Date(range.start.getTime() - S.sched.headsUpMinutes * 60000);
      var tFrz = new Date(range.start.getTime() - S.sched.freezeMinutes * 60000);
      var tSo = new Date(range.start.getTime() - S.sched.signOutMinutes * 60000);
      var sDay = fmtShortDayDate(range.start);
      var eDay = fmtShortDayDate(range.end);

      if (el('mt-sched-range-lbl')) {
        if (endErrorMsg) {
          el('mt-sched-range-lbl').textContent = endErrorMsg;
        } else if (endYmd && startYmd && endYmd !== startYmd) {
          el('mt-sched-range-lbl').textContent = sDay + ' ' + fmtClockHm(range.start) + ' → ' + eDay + ' ' + fmtClockHm(range.end) + ' (' + fmtShortSpan(range.end - range.start) + ')';
        } else {
          el('mt-sched-range-lbl').textContent = sDay + ' · ' + fmtClockHm(range.start) + ' → ' + fmtClockHm(range.end) + ' (' + fmtShortSpan(range.end - range.start) + ')';
        }
      }
      setPhaseTimeCell('mt-ph-time-1', tHu, startYmd);
      setPhaseTimeCell('mt-ph-time-2', tFrz, startYmd);
      setPhaseTimeCell('mt-ph-time-3', tSo, startYmd);
      setPhaseTimeCell('mt-ph-time-4', range.start, startYmd);
      setPhaseTimeCell('mt-ph-time-5', range.end, startYmd);

      renderAffectedMatrix(tHu, tFrz, tSo, range.start, range.end);
    } else {
      if (el('mt-sched-range-lbl')) el('mt-sched-range-lbl').textContent = 'Pick start and end date/time';
    }

    var box = el('mt-sched-avail-box');
    var txt = el('mt-sched-avail-txt');
    if (range && box && txt) {
      var conflicts = findDraftConflicts(range);
      if (endErrorMsg) {
        if (el('mt-sched-end-date-fld')) el('mt-sched-end-date-fld').classList.add('err');
        if (el('mt-sched-end-time-fld')) el('mt-sched-end-time-fld').classList.add('err');
        box.className = 'mt-avail-box busy';
        txt.textContent = endErrorMsg;
      } else if (range.start.getTime() < Date.now() - 60000) {
        box.className = 'mt-avail-box busy';
        txt.textContent = 'Start time is in the past. Pick a future start date and time.';
      } else if (conflicts.length > 0) {
        var c = conflicts[0];
        box.className = 'mt-avail-box busy';
        txt.textContent = 'Overlaps with ' + (c.title || 'another window') + ' (' + fmtShortWhen(c.startTime) + ' – ' + fmtClockHm(c.endTime) + '). Pick a free slot below.';
      } else {
        box.className = 'mt-avail-box free';
        txt.textContent = 'Free slot. The freeze starts after the heads-up, and nothing overlaps.';
      }
    } else if (box && txt) {
      box.className = 'mt-avail-box free';
      txt.textContent = 'Choose valid Starts and Ends dates & times.';
    }

    if (S.slotsData && S.slotView === 'week') {
      renderSlotsWeek();
    }
  }

  function initDefaultScheduleDraft() {
    S.sched.editingTrackId = null;
    S.sched.lastDurationMs = 2 * 3600000;
    S.sched.headsUpMinutes = 30;
    S.sched.freezeMinutes = 15;
    S.sched.signOutMinutes = 5;
    S.sched.userEditedRoles = false;
    S.sched.roles = { teacher: false, student: false, admin: false };
    if (el('mt-sched-heading')) el('mt-sched-heading').textContent = 'Schedule maintenance';
    if (el('mt-sched-subheading')) el('mt-sched-subheading').textContent = 'Plan a window ahead. It runs in phases.';
    if (el('mt-sched-submit-lbl')) el('mt-sched-submit-lbl').textContent = 'Schedule window';

    // Default to today 22:00 IST if still ahead, otherwise tomorrow 22:00 IST
    var today = todayIstYmd();
    var cand = parseIstYmdHm(today, '22:00');
    if (!cand || cand.getTime() <= Date.now() + 15 * 60000) {
      cand = parseIstYmdHm(addDaysToYmd(today, 1), '22:00');
    }
    var p = istParts(cand);
    if (el('mt-sched-date')) el('mt-sched-date').value = p.ymd;
    if (el('mt-sched-time')) el('mt-sched-time').value = p.hm;
    setScheduleEndDate(new Date(cand.getTime() + S.sched.lastDurationMs));
    renderScheduleRolesState();
    refreshScheduleDisplays();
  }

  function enterScheduleEditMode(win) {
    S.sched.editingTrackId = win.trackId;
    S.sched.headsUpMinutes = Number(win.headsUpMinutes) || 30;
    S.sched.freezeMinutes = Number(win.freezeMinutes) || 15;
    S.sched.signOutMinutes = Number(win.signOutMinutes) || 5;
    var p = istParts(win.startTime);
    if (p) {
      if (el('mt-sched-date')) el('mt-sched-date').value = p.ymd;
      if (el('mt-sched-time')) el('mt-sched-time').value = p.hm;
    }
    if (win.endTime) {
      setScheduleEndDate(new Date(win.endTime));
    }
    S.sched.userEditedRoles = true;
    syncRolesFromArray(win.affectedRoles, S.sched.roles);
    renderScheduleRolesState();
    if (win.message && el('mt-msg-input')) {
      el('mt-msg-input').value = win.message;
      renderWindowSetupState();
      updateOffChecklist();
    }
    if (el('mt-sched-heading')) el('mt-sched-heading').textContent = 'Edit scheduled window';
    if (el('mt-sched-subheading')) el('mt-sched-subheading').textContent = 'Editing ' + win.trackId + ' · adjust start, end, or blocked roles';
    if (el('mt-sched-submit-lbl')) el('mt-sched-submit-lbl').textContent = 'Save changes';

    refreshScheduleDisplays();
    var card = el('mt-schedule-card');
    if (card && typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function submitScheduleWindow() {
    var range = computeScheduledRange();
    if (!range) {
      return say('Pick a valid start and end date/time.', 'warning');
    }
    if (range.durationMinutes <= 0) {
      if (el('mt-sched-end-date-fld')) el('mt-sched-end-date-fld').classList.add('err');
      if (el('mt-sched-end-time-fld')) el('mt-sched-end-time-fld').classList.add('err');
      return say('End date and time must be after start time.', 'warning');
    }
    if (range.durationMinutes > 10080) {
      if (el('mt-sched-end-date-fld')) el('mt-sched-end-date-fld').classList.add('err');
      if (el('mt-sched-end-time-fld')) el('mt-sched-end-time-fld').classList.add('err');
      return say('Scheduled windows can last up to 7 days (168 hours).', 'warning');
    }
    if (range.start.getTime() < Date.now() - 60000) {
      return say('Scheduled start time cannot be in the past.', 'warning');
    }
    var roles = selectedRolesArray(S.sched.roles);
    if (!roles.length) {
      return say('Pick at least one role to block in Schedule maintenance.', 'warning');
    }
    var msg = (el('mt-msg-input') && el('mt-msg-input').value.trim()) || DEFAULT_MSG;

    var payload = {
      startTime: range.start.toISOString(),
      endTime: range.end.toISOString(),
      durationMinutes: range.durationMinutes,
      durationPreset: 'custom',
      headsUpMinutes: S.sched.headsUpMinutes,
      freezeMinutes: S.sched.freezeMinutes,
      signOutMinutes: S.sched.signOutMinutes,
      affectedRoles: roles,
      message: msg
    };

    var btn = el('mt-sched-submit-btn');
    var isEdit = Boolean(S.sched.editingTrackId);
    withBtn(btn, { busy: isEdit ? 'Saving…' : 'Scheduling…', done: isEdit ? 'Saved' : 'Scheduled' }, function () {
      var req = isEdit
        ? apiCall('PUT', '/system/maintenance/schedule/' + encodeURIComponent(S.sched.editingTrackId), payload)
        : apiCall('POST', '/system/maintenance/schedule', payload);

      return req.then(function (d) {
        if (!d || d.error) throw new Error((d && d.error) || 'Failed to schedule window.');
        initDefaultScheduleDraft();
        loadScheduleSlots();
        loadActivityLog();
        fetchDiagnostics();
        return d;
      });
    }).catch(function () {
      if (typeof dbToast === 'function') dbToast('Couldn’t schedule the maintenance window. Please try again.', 'error');
    });
  }

  // ── Schedule slots timeline & upcoming ────────────────────────────────────
  function clipSlotToDay(startMs, endMs, dayStartMs) {
    var dayEndMs = dayStartMs + 24 * 3600000;
    var s = Math.max(dayStartMs, startMs);
    var e = Math.min(dayEndMs, endMs);
    if (e <= s) return null;
    var leftPct = ((s - dayStartMs) / 86400000) * 100;
    var widthPct = Math.max(1.2, ((e - s) / 86400000) * 100);
    return { leftPct: leftPct, widthPct: widthPct };
  }

  function renderSlotsWeek() {
    var box = el('mt-slots-main');
    var data = S.slotsData;
    if (!box || !data) return;

    var days = Array.isArray(data.days) ? data.days : [];
    var classHours = data.classHours || { startMin: 510, endMin: 990, daysOfWeek: [1, 2, 3, 4, 5] };
    var chLeft = (classHours.startMin / 1440) * 100;
    var chWidth = ((classHours.endMin - classHours.startMin) / 1440) * 100;
    var chDays = Array.isArray(classHours.daysOfWeek) ? classHours.daysOfWeek : [1, 2, 3, 4, 5];

    var todayYmd = todayIstYmd();
    var range = computeScheduledRange();
    var conflicts = range ? findDraftConflicts(range) : [];
    var hasDraftConflict = Boolean(range && (conflicts.length > 0 || range.start.getTime() < Date.now() - 60000));

    var hoursHtml = '<div class="mt-slot-grid-hours">'
      + '<span>00:00</span><span>03:00</span><span>06:00</span><span>09:00</span>'
      + '<span>12:00</span><span>15:00</span><span>18:00</span><span>21:00</span>'
      + '</div>';

    var rowsHtml = '<div class="mt-slot-rows">';
    for (var i = 0; i < days.length; i++) {
      var day = days[i];
      var isToday = day.dateKey === todayYmd;
      var dayDate = parseIstYmdHm(day.dateKey, '12:00');
      var dayLabel = isToday
        ? 'Today'
        : (dayDate ? dayDate.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', timeZone: TZ }) : day.dateKey);

      var trackInner = '';
      if (chDays.indexOf(day.weekdayIdx) !== -1) {
        trackInner += '<div class="mt-hat" style="position:absolute;top:0;bottom:0;left:' + chLeft.toFixed(2) + '%;width:' + chWidth.toFixed(2) + '%;pointer-events:none;" title="Class hours"></div>';
      }

      // Draft preview bar
      if (range) {
        var draftClip = clipSlotToDay(range.start.getTime(), range.end.getTime(), day.dayStartMs);
        if (draftClip) {
          var cls = hasDraftConflict ? 'mt-slot-bar draft draft-conflict' : 'mt-slot-bar draft';
          trackInner += '<div class="' + cls + '" style="left:' + draftClip.leftPct.toFixed(2) + '%;width:' + draftClip.widthPct.toFixed(2) + '%;" title="Draft window: ' + esc(fmtClockHm(range.start) + ' – ' + fmtClockHm(range.end)) + '"></div>';
        }
      }

      // Existing windows
      var slots = Array.isArray(data.slots) ? data.slots : [];
      for (var sIdx = 0; sIdx < slots.length; sIdx++) {
        var slot = slots[sIdx];
        var sMs = new Date(slot.startTime).getTime();
        var eMs = new Date(slot.endTime).getTime();
        var clip = clipSlotToDay(sMs, eMs, day.dayStartMs);
        if (!clip) continue;
        var barCls = slot.kind === 'timetable'
          ? 'tt'
          : (slot.status === 'active' ? 'maint-active' : 'maint-sched');
        var lblLeft = Math.min(82, clip.leftPct + clip.widthPct + 0.8);
        var lbl = (slot.title || 'Window') + ' · ' + fmtClockHm(slot.startTime) + '–' + fmtClockHm(slot.endTime);
        trackInner += '<div class="mt-slot-bar ' + barCls + '" data-slot-track="' + esc(slot.trackId || '') + '" style="left:' + clip.leftPct.toFixed(2) + '%;width:' + clip.widthPct.toFixed(2) + '%;" title="' + esc(lbl) + '"></div>';
        if (clip.widthPct >= 4 && sMs >= day.dayStartMs) {
          trackInner += '<span class="mt-slot-lbl" style="left:' + lblLeft.toFixed(2) + '%;">' + esc(lbl) + '</span>';
        }
      }

      rowsHtml += '<div class="mt-slot-row">'
        + '<span class="mt-slot-day' + (isToday ? ' today' : '') + '">' + esc(dayLabel) + '</span>'
        + '<div class="mt-slot-track" data-day-key="' + esc(day.dateKey) + '">' + trackInner + '</div>'
        + '</div>';
    }
    rowsHtml += '</div>';

    var legendHtml = '<div style="display:flex;align-items:center;gap:18px;flex-wrap:wrap;margin-top:14px;font-size:12px;color:var(--mt-mut);">'
      + '<span style="display:inline-flex;align-items:center;gap:6px;"><span class="mt-hat" style="width:16px;height:12px;border-radius:3px;border:1px solid var(--mt-line);display:inline-block;"></span> Class hours</span>'
      + '<span style="display:inline-flex;align-items:center;gap:6px;"><span style="width:16px;height:12px;border-radius:3px;background:#f5c04a;border:1px solid #e0a21b;display:inline-block;"></span> Scheduled maintenance</span>'
      + '<span style="display:inline-flex;align-items:center;gap:6px;"><span style="width:16px;height:12px;border-radius:3px;background:#d9ccff;border:1px solid #7c4dff;display:inline-block;"></span> Timetable go-live</span>'
      + '<span style="display:inline-flex;align-items:center;gap:6px;"><span style="width:16px;height:12px;border-radius:3px;background:#fff;border:2px dashed #43a047;display:inline-block;"></span> New window</span>'
      + '</div>';

    box.innerHTML = hoursHtml + rowsHtml + legendHtml;

    // Bind click on track to pre-fill Schedule form, or bar click to edit
    var tracks = box.querySelectorAll('.mt-slot-track');
    for (var t = 0; t < tracks.length; t++) {
      tracks[t].addEventListener('click', function (ev) {
        var barEl = ev.target.closest('.mt-slot-bar');
        if (barEl && barEl.getAttribute('data-slot-track')) {
          var tid = barEl.getAttribute('data-slot-track');
          var found = (data.upcoming || []).concat(data.slots || []).find(function (w) { return w.trackId === tid; });
          if (found) {
            if (found.editable) {
              enterScheduleEditMode(found);
            } else {
              say(found.lockNote || 'This window cannot be edited here.', 'info');
            }
          }
          return;
        }
        var rect = this.getBoundingClientRect();
        var pct = Math.max(0, Math.min(0.999, (ev.clientX - rect.left) / rect.width));
        var mins = Math.floor((pct * 1440) / 30) * 30;
        var hh = String(Math.floor(mins / 60)).padStart(2, '0');
        var mm = String(mins % 60).padStart(2, '0');
        var dayKey = this.getAttribute('data-day-key');
        var picked = parseIstYmdHm(dayKey, hh + ':' + mm);
        if (picked && picked.getTime() < Date.now() + 60000) {
          say('That time is already in the past. Pick a future slot.', 'warning');
          return;
        }
        if (el('mt-sched-date')) el('mt-sched-date').value = dayKey;
        if (el('mt-sched-time')) el('mt-sched-time').value = hh + ':' + mm;
        setScheduleEndDate(new Date(picked.getTime() + (S.sched.lastDurationMs || 2 * 3600000)));
        refreshScheduleDisplays();
        var scCard = el('mt-schedule-card');
        if (scCard && typeof scCard.scrollIntoView === 'function') {
          scCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
  }

  function renderSlotsList() {
    var box = el('mt-slots-main');
    var data = S.slotsData;
    if (!box || !data) return;

    var combined = (data.upcoming || []).slice();
    if (!combined.length) {
      box.innerHTML = '<div style="padding:28px 0;text-align:center;color:var(--mt-mut);font-size:13px;">No scheduled maintenance or timetable go-live windows found.</div>';
      return;
    }

    var rows = '';
    for (var i = 0; i < combined.length; i++) {
      var w = combined[i];
      var kindTag = w.kind === 'timetable'
        ? '<span class="mt-tag" style="background:#efeafd;color:#5b21b6;">Timetable</span>'
        : '<span class="mt-tag" style="background:var(--mt-amBg);color:var(--mt-amD);">Maintenance</span>';
      var scope = w.kind === 'timetable'
        ? (w.subtitle || 'Timetable publish')
        : ('Blocks: ' + formatCompactRoles(w.affectedRoles));
      var actions = '';
      if (w.editable) {
        actions = '<div style="display:flex;gap:6px;">'
          + '<button type="button" class="mt-btn xs lt mt-list-edit" data-track-id="' + esc(w.trackId) + '">Edit</button>'
          + '<button type="button" class="mt-btn xs lt mt-list-cancel" data-track-id="' + esc(w.trackId) + '" style="color:var(--mt-rd);border-color:var(--mt-rdBr);">Cancel window</button>'
          + '</div>';
      } else if (w.kind === 'timetable' && w.canStop) {
        actions = '<button type="button" class="mt-btn xs lt mt-tt-stop" data-track-id="' + esc(w.trackId) + '" style="color:var(--mt-rd);border-color:var(--mt-rdBr);font-weight:700;">Stop maintenance</button>';
      } else if (w.kind === 'timetable' && w.canCancel) {
        actions = '<button type="button" class="mt-btn xs lt mt-tt-cancel" data-track-id="' + esc(w.trackId) + '" style="color:var(--mt-rd);border-color:var(--mt-rdBr);">Cancel window</button>';
      } else {
        actions = '<span style="font-size:11.5px;color:var(--mt-mut);">' + esc(w.lockNote || 'Read-only') + '</span>';
      }

      rows += '<tr>'
        + '<td>' + kindTag + '</td>'
        + '<td><div style="font-weight:700;color:var(--mt-ink);">' + esc(w.title || '') + '</div><div style="font-size:12px;color:var(--mt-mut);">' + esc(scope) + '</div></td>'
        + '<td class="mt-mono" style="font-size:12px;">' + esc(fmtShortWhen(w.startTime) + ' – ' + fmtClockHm(w.endTime)) + '</td>'
        + '<td>' + actions + '</td>'
        + '</tr>';
    }

    box.innerHTML = '<table class="mt-slot-list-table">'
      + '<thead><tr><th>Type</th><th>Window</th><th>When</th><th>Actions</th></tr></thead>'
      + '<tbody>' + rows + '</tbody></table>';

    bindUpcomingActionButtons(box, combined);
  }

  function renderUpcomingColumn() {
    var col = el('mt-upcoming-list');
    var data = S.slotsData;
    if (!col || !data) return;

    var list = Array.isArray(data.upcoming) ? data.upcoming : [];
    if (!list.length) {
      col.innerHTML = '<div style="padding:18px 0;font-size:12.5px;color:var(--mt-mut);">No upcoming windows scheduled.</div>';
      return;
    }

    var html = '';
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      var isTt = w.kind === 'timetable';
      var dotColor = isTt ? '#7c4dff' : 'var(--mt-am)';
      var timeMeta = fmtShortWhen(w.startTime) + ' – ' + fmtClockHm(w.endTime);

      html += '<div class="mt-up-item">'
        + '<span class="mt-dot" style="background:' + dotColor + ';"></span>'
        + '<div style="flex:1;min-width:0;">'
        + '<div style="font-size:13.5px;font-weight:700;color:var(--mt-ink);">' + esc(w.title || '') + '</div>'
        + '<div style="font-size:12px;color:var(--mt-mut);margin-top:2px;">' + esc(timeMeta) + '</div>';

      if (isTt) {
        html += '<div style="font-size:12px;color:var(--mt-mut);margin-top:3px;">' + esc(w.subtitle || '') + '</div>';
        if (w.canStop) {
          html += '<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;align-items:center;">'
            + '<button type="button" class="mt-btn xs lt mt-tt-stop" data-track-id="' + esc(w.trackId) + '" style="color:var(--mt-rd);border-color:var(--mt-rdBr);font-weight:700;">Stop maintenance</button>'
            + '</div>';
        } else if (w.canCancel) {
          html += '<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;align-items:center;">'
            + '<button type="button" class="mt-btn xs lt mt-tt-cancel" data-track-id="' + esc(w.trackId) + '" style="color:var(--mt-rd);border-color:var(--mt-rdBr);">Cancel window</button>'
            + '</div>';
        } else {
          html += '<span class="mt-tag" style="margin-top:8px;background:var(--mt-bg);color:var(--mt-mut);font-weight:500;">'
            + '<svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
            + '<span>' + esc(w.lockNote || "Booked in Timetable, can't be edited here") + '</span>'
            + '</span>';
        }
      } else {
        html += '<div style="font-size:12px;color:var(--mt-mut);margin-top:3px;">Blocks ' + esc(formatCompactRoles(w.affectedRoles)) + ' · ' + esc((w.headsUpMinutes || 30) + ' min notice') + '</div>';
        if (w.editable) {
          html += '<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;">'
            + '<button type="button" class="mt-btn xs lt mt-up-edit" data-track-id="' + esc(w.trackId) + '">Edit</button>'
            + '<button type="button" class="mt-btn xs lt mt-up-cancel" data-track-id="' + esc(w.trackId) + '" style="color:var(--mt-rd);border-color:var(--mt-rdBr);">Cancel window</button>'
            + '</div>';
        }
      }

      html += '</div></div>';
    }

    col.innerHTML = html;
    bindUpcomingActionButtons(col, list);
  }

  function bindUpcomingActionButtons(container, list) {
    var editBtns = container.querySelectorAll('.mt-up-edit, .mt-list-edit');
    for (var i = 0; i < editBtns.length; i++) {
      editBtns[i].addEventListener('click', function () {
        var tid = this.getAttribute('data-track-id');
        var item = list.find(function (w) { return w.trackId === tid; });
        if (item) enterScheduleEditMode(item);
      });
    }

    var cancelBtns = container.querySelectorAll('.mt-up-cancel, .mt-list-cancel');
    for (var j = 0; j < cancelBtns.length; j++) {
      cancelBtns[j].addEventListener('click', function () {
        var btn = this;
        var tid = btn.getAttribute('data-track-id');
        if (btn.getAttribute('data-armed') !== '1') {
          btn.setAttribute('data-armed', '1');
          btn.textContent = 'Confirm cancel?';
          btn.style.background = 'var(--mt-rd)';
          btn.style.color = '#fff';
          btn.style.borderColor = 'var(--mt-rd)';
          setTimeout(function () {
            if (btn && btn.parentNode && btn.getAttribute('data-armed') === '1') {
              btn.removeAttribute('data-armed');
              btn.textContent = 'Cancel window';
              btn.style.background = '';
              btn.style.color = 'var(--mt-rd)';
              btn.style.borderColor = 'var(--mt-rdBr)';
            }
          }, 4000);
          return;
        }
        withBtn(btn, { busy: 'Cancelling…', done: 'Cancelled' }, function () {
          return apiCall('DELETE', '/system/maintenance/schedule/' + encodeURIComponent(tid)).then(function (d) {
            if (!d || d.error) throw new Error((d && d.error) || 'Failed to cancel scheduled window.');
            if (S.sched.editingTrackId === tid) initDefaultScheduleDraft();
            loadScheduleSlots();
            loadActivityLog();
            fetchDiagnostics();
            return d;
          });
        }).catch(function () {
          btn.removeAttribute('data-armed');
          btn.textContent = 'Cancel window';
          btn.style.background = '';
          btn.style.color = 'var(--mt-rd)';
          btn.style.borderColor = 'var(--mt-rdBr)';
          if (typeof dbToast === 'function') dbToast('Couldn’t cancel the scheduled window. Please try again.', 'error');
        });
      });
    }

    function bindTtStopOrCancel(selector, isCancelOnly) {
      var btns = container.querySelectorAll(selector);
      var origLabel = isCancelOnly ? 'Cancel window' : 'Stop maintenance';
      for (var k = 0; k < btns.length; k++) {
        btns[k].addEventListener('click', function () {
          var btn = this;
          var tid = btn.getAttribute('data-track-id');
          if (btn.getAttribute('data-armed') !== '1') {
            btn.setAttribute('data-armed', '1');
            btn.textContent = isCancelOnly ? 'Confirm cancel?' : 'Confirm stop?';
            btn.style.background = 'var(--mt-rd)';
            btn.style.color = '#fff';
            btn.style.borderColor = 'var(--mt-rd)';
            setTimeout(function () {
              if (btn && btn.parentNode && btn.getAttribute('data-armed') === '1') {
                btn.removeAttribute('data-armed');
                btn.textContent = origLabel;
                btn.style.background = '';
                btn.style.color = 'var(--mt-rd)';
                btn.style.borderColor = 'var(--mt-rdBr)';
              }
            }, 4000);
            return;
          }
          var ep = isCancelOnly
            ? '/timetable/maintenance-windows/' + encodeURIComponent(tid) + '/cancel'
            : '/timetable/maintenance-windows/' + encodeURIComponent(tid) + '/end-early';
          var payload = { reason: isCancelOnly ? 'Cancelled by administrator from Control Maintenance' : 'Stopped early by administrator from Control Maintenance' };
          withBtn(btn, { busy: isCancelOnly ? 'Cancelling…' : 'Stopping…', done: isCancelOnly ? 'Cancelled' : 'Stopped' }, function () {
            return apiCall('POST', ep, payload).then(function (d) {
              if (!d || d.error) throw new Error((d && d.error) || 'Request failed.');
              if (S.ttActiveWindow && S.ttActiveWindow.trackId === tid) {
                S.ttActiveWindow = null;
                S.ttCanStop = false;
                renderTimetableActiveCard();
              }
              loadScheduleSlots();
              loadActivityLog();
              fetchDiagnostics();
              return d;
            });
          }).catch(function () {
            btn.removeAttribute('data-armed');
            btn.textContent = origLabel;
            btn.style.background = '';
            btn.style.color = 'var(--mt-rd)';
            btn.style.borderColor = 'var(--mt-rdBr)';
            if (typeof dbToast === 'function') dbToast('Could not update the timetable maintenance window. Please try again.', 'error');
          });
        });
      }
    }
    bindTtStopOrCancel('.mt-tt-stop', false);
    bindTtStopOrCancel('.mt-tt-cancel', true);
  }

  function loadScheduleSlots() {
    if (!S.weekStart) {
      S.weekStart = mondayOfWeekYmd(todayIstYmd());
    }
    var qs = '?weekStart=' + encodeURIComponent(S.weekStart);
    return apiCall('GET', '/system/maintenance/slots' + qs).then(function (d) {
      if (!d || d.error) return;
      S.slotsData = d.data || d;
      if (S.slotsData.weekStart) S.weekStart = S.slotsData.weekStart;
      var lbl = el('mt-week-label');
      if (lbl && Array.isArray(S.slotsData.days) && S.slotsData.days.length >= 7) {
        var d0 = S.slotsData.days[0].dayStartMs;
        var d6 = S.slotsData.days[6].dayStartMs;
        lbl.textContent = fmtDayMonth(d0) + ' – ' + fmtDayMonth(d6);
      }
      if (S.slotView === 'list') renderSlotsList();
      else renderSlotsWeek();
      renderUpcomingColumn();
      refreshScheduleDisplays();
    });
  }

  // ── Activity log & Server logs ────────────────────────────────────────────
  function loadActivityLog() {
    var box = el('maint-log-list');
    apiCall('GET', '/system/maintenance/activity-log?limit=30').then(function (d) {
      if (!box) return;
      if (!d || d.error) {
        box.innerHTML = '<div style="text-align:center;padding:24px;color:var(--mt-rd);font-size:13px;">Loading the activity logs didn’t work. Give it another try.</div>';
        if (typeof dbToast === 'function') dbToast('Loading the activity logs didn’t work. Give it another try.', 'error');
        return;
      }
      var logs = (d.data && d.data.logs) || d.logs || [];
      if (!logs.length) {
        box.innerHTML = '<div style="text-align:center;padding:24px;color:var(--mt-mut);font-size:13px;">No maintenance events recorded yet.</div>';
        return;
      }

      var html = '';
      for (var i = 0; i < logs.length; i++) {
        var l = logs[i];
        var act = String(l.action || 'Event');
        var low = act.toLowerCase();
        var dotBg = '#6b8270';
        if (low.indexOf('enabled') !== -1 || low.indexOf('extended') !== -1) dotBg = 'var(--mt-am)';
        else if (low.indexOf('disabled') !== -1) dotBg = 'var(--mt-g2)';
        else if (low.indexOf('cancelled') !== -1) dotBg = 'var(--mt-rd)';
        else if (low.indexOf('scheduled') !== -1) dotBg = '#2563eb';

        var who = l.adminName || l.userName || l.actorName || 'Admin';
        var whenStr = fmtShortWhen(l.time || l.createdAt);

        html += '<div class="mt-tl">'
          + '<span class="mt-dot" style="background:' + dotBg + ';"></span>'
          + '<div style="flex:1;min-width:0;">'
          + '<div style="font-size:13.5px;font-weight:700;color:var(--mt-ink);">' + esc(act) + '</div>'
          + '<div style="font-size:12px;color:var(--mt-mut);margin-top:2px;">' + esc(who) + ' · ' + esc(whenStr) + '</div>'
          + (l.details ? '<div style="font-size:12px;color:var(--mt-mut);margin-top:3px;">' + esc(l.details) + '</div>' : '')
          + '</div>'
          + '</div>';
      }
      box.innerHTML = html;
    }).catch(function () {
      if (box) box.innerHTML = '<div style="text-align:center;padding:24px;color:var(--mt-rd);font-size:13px;">Loading the activity logs didn’t work. Give it another try.</div>';
      if (typeof dbToast === 'function') dbToast('Loading the activity logs didn’t work. Give it another try.', 'error');
    });
  }

  function fmtUptime(sec) {
    var s = Number(sec || 0);
    var d = Math.floor(s / 86400);
    var h = Math.floor((s % 86400) / 3600);
    var m = Math.floor((s % 3600) / 60);
    var r = s % 60;
    if (d > 0) return d + 'd ' + h + 'h ' + m + 'm';
    if (h > 0) return h + 'h ' + m + 'm ' + r + 's';
    if (m > 0) return m + 'm ' + r + 's';
    return r + 's';
  }

  function loadServerLogs() {
    var qs = S.srvLogSince ? ('?since=' + encodeURIComponent(S.srvLogSince)) : '';
    apiCall('GET', '/system/serverlogs' + qs).then(function (d) {
      var term = el('srv-log-terminal');
      if (!d || d.error) {
        if (term && !S.srvLogSince) {
          term.innerHTML = '<div class="mt-term-line mt-term-err">[warn] Could not load server logs.</div>';
        }
        return;
      }
      if (el('srv-uptime')) el('srv-uptime').textContent = fmtUptime(d.uptime);
      if (el('srv-mem')) el('srv-mem').textContent = (d.memMB || 0) + ' MB';
      if (el('srv-node')) el('srv-node').textContent = d.nodeVersion || '—';
      if (el('srv-env')) el('srv-env').textContent = d.env || '—';

      if (!term) return;
      var logs = Array.isArray(d.logs) ? d.logs : [];
      if (!S.srvLogSince) {
        if (!logs.length) {
          term.innerHTML = '<div class="mt-term-line"><span class="mt-term-ts">[info]</span> Waiting for server output…</div>';
          return;
        }
        var html = '';
        for (var i = 0; i < logs.length; i++) {
          html += formatTerminalLine(logs[i]);
        }
        term.innerHTML = html;
        S.srvLogSince = logs[logs.length - 1].time;
        term.scrollTop = term.scrollHeight;
      } else if (logs.length > 0) {
        var appendHtml = '';
        for (var j = 0; j < logs.length; j++) {
          appendHtml += formatTerminalLine(logs[j]);
        }
        term.insertAdjacentHTML('beforeend', appendHtml);
        S.srvLogSince = logs[logs.length - 1].time;
        term.scrollTop = term.scrollHeight;
      }
    });
  }

  function formatTerminalLine(entry) {
    var ts = entry.time ? fmtClockHm(entry.time) + ':' + String(new Date(entry.time).getSeconds()).padStart(2, '0') : '—';
    var lvl = String(entry.level || 'log').toLowerCase();
    var cls = 'mt-term-line';
    if (lvl === 'error' || lvl === 'err') cls += ' mt-term-err';
    else if (lvl === 'warn' || lvl === 'warning') cls += ' mt-term-hi';
    return '<div class="' + cls + '"><span class="mt-term-ts">[' + esc(ts) + ']</span> ' + esc(entry.text || '') + '</div>';
  }

  function toggleServerLogPoll() {
    if (S.srvLogTimer) {
      stopServerLogPoll();
    } else {
      var btn = el('mt-srv-poll-btn');
      var dot = el('mt-srv-poll-dot');
      if (btn) btn.classList.add('pri');
      if (dot) dot.style.background = '#fff';
      loadServerLogs();
      S.srvLogTimer = setInterval(loadServerLogs, 3000);
    }
  }

  // ── Window Ended modal (#maint-expiry-modal) ──────────────────────────────
  function openExpiryModal() {
    var d = S.data || {};
    if (el('exp-sum-roles')) el('exp-sum-roles').textContent = formatCompactRoles(d.affectedRoles);
    if (el('exp-sum-started')) el('exp-sum-started').textContent = d.startedAt ? fmtShortWhen(d.startedAt) : '—';

    var ranText = '—';
    if (d.startedAt) {
      var ranMs = Date.now() - new Date(d.startedAt).getTime();
      ranText = fmtShortSpan(ranMs);
    }
    if (el('exp-sum-ran')) el('exp-sum-ran').textContent = ranText;

    var baseMs = Math.max(Date.now(), d.endTime ? new Date(d.endTime).getTime() : Date.now());
    [1, 2, 4, 24].forEach(function (hrs) {
      var target = new Date(baseMs + hrs * 3600000);
      var lblEl = el('exp-until-' + hrs);
      if (lblEl) {
        lblEl.textContent = hrs >= 24 ? ('until ' + fmtShortWhen(target)) : ('until ' + fmtClockHm(target));
      }
    });

    if (typeof window.openModal === 'function') window.openModal('maint-expiry-modal');
    else if (el('maint-expiry-modal')) el('maint-expiry-modal').classList.add('open');
  }

  function closeExpiryModal() {
    if (typeof window.closeModal === 'function') window.closeModal('maint-expiry-modal', true);
    else if (el('maint-expiry-modal')) el('maint-expiry-modal').classList.remove('open');
  }

  function dismissExpiryDialog() {
    S.expiryDismissedKey = S.data && S.data.endTime ? String(S.data.endTime) : '__dismissed__';
    closeExpiryModal();
  }

  // ── Mutations (Save, Start, Extend, Disable) ──────────────────────────────
  function saveMaintConfig() {
    var msg = (el('mt-msg-input') && el('mt-msg-input').value.trim()) || '';
    var endD = getSetupEndDate();
    var isActive = Boolean(S.data && S.data.active);

    if (isActive && (!endD || endD.getTime() <= Date.now())) {
      if (el('mt-end-date-fld')) el('mt-end-date-fld').classList.add('err');
      if (el('mt-end-time-fld')) el('mt-end-time-fld').classList.add('err');
      return say('End date and time must be in the future while maintenance is active.', 'warning');
    }
    if (!msg) {
      if (el('mt-msg-input')) el('mt-msg-input').classList.add('err');
      return say('Write a message to display to blocked users.', 'warning');
    }
    if (el('mt-msg-input')) el('mt-msg-input').classList.remove('err');

    var btn = el('mt-save-btn');
    var payload = {
      active: isActive,
      affectedRoles: selectedRolesArray(),
      endTime: endD ? endD.toISOString() : null,
      message: msg,
      startedAt: (S.data && S.data.startedAt) || null,
      scheduledWindowTrackId: (S.data && S.data.scheduledWindowTrackId) || null
    };

    withBtn(btn, { busy: 'Saving…', done: 'Saved' }, function () {
      return apiCall('PUT', '/settings/maintenance', { value: payload }).then(function (d) {
        if (!d || d.error) {
          throw new Error((d && d.error) || 'Failed to save configuration.');
        }
        S.data = d;
        syncRolesFromArray(d.affectedRoles);
        if (typeof window.notifyControlSettingsChanged === 'function') window.notifyControlSettingsChanged('maintenance');
        syncTopBanner(d);
        renderWindowSetupState();
        renderHero();
        renderSignInGate();
        fetchDiagnostics();
        loadActivityLog();
        return d;
      });
    }).catch(function () {
      if (typeof dbToast === 'function') dbToast('We couldn’t save the maintenance settings just now. Please try again in a moment.', 'error');
    });
  }

  function startMaintenance() {
    var roles = selectedRolesArray();
    var endD = getSetupEndDate();
    var msg = (el('mt-msg-input') && el('mt-msg-input').value.trim()) || '';

    if (!roles.length) {
      setMaintSubTab('start', true);
      return say('Pick at least one role to block in Window setup before starting.', 'warning');
    }
    if (!endD || endD.getTime() <= Date.now()) {
      setMaintSubTab('start', true);
      if (el('mt-end-date-fld')) el('mt-end-date-fld').classList.add('err');
      if (el('mt-end-time-fld')) el('mt-end-time-fld').classList.add('err');
      return say('Set a future end date and time before starting maintenance.', 'warning');
    }
    if (!msg) {
      setMaintSubTab('start', true);
      if (el('mt-msg-input')) el('mt-msg-input').classList.add('err');
      return say('Write a message for blocked users before starting maintenance.', 'warning');
    }

    var btn = el('mt-start-btn');
    var payload = {
      active: true,
      affectedRoles: roles,
      endTime: endD.toISOString(),
      message: msg,
      startedAt: new Date().toISOString(),
      scheduledWindowTrackId: null
    };

    withBtn(btn, { busy: 'Starting…', done: 'Started' }, function () {
      return apiCall('PUT', '/settings/maintenance', { value: payload }).then(function (d) {
        if (!d || d.error) {
          throw new Error((d && d.error) || 'Failed to start maintenance mode.');
        }
        S.data = d;
        S.expiryAutoShown = false;
        S.expiryDismissedKey = '';
        if (typeof window.notifyControlSettingsChanged === 'function') window.notifyControlSettingsChanged('maintenance');
        syncTopBanner(d);
        renderHero();
        renderSignInGate();
        startOrSyncLiveCheckPoll();
        fetchDiagnostics();
        loadScheduleSlots();
        loadActivityLog();
        return d;
      });
    }).catch(function () {
      if (typeof dbToast === 'function') dbToast('Couldn’t save the maintenance settings. Please try again.', 'error');
    });
  }

  function extendMaintenance(hours) {
    var d = S.data || {};
    var baseMs = Math.max(Date.now(), d.endTime ? new Date(d.endTime).getTime() : Date.now());
    var nextEnd = new Date(baseMs + Number(hours) * 3600000);
    var msg = (el('mt-msg-input') && el('mt-msg-input').value.trim()) || d.message || DEFAULT_MSG;

    var payload = {
      active: true,
      affectedRoles: Array.isArray(d.affectedRoles) && d.affectedRoles.length ? d.affectedRoles : selectedRolesArray(),
      endTime: nextEnd.toISOString(),
      message: msg,
      startedAt: d.startedAt || new Date().toISOString(),
      scheduledWindowTrackId: d.scheduledWindowTrackId || null
    };

    var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
    withBtn(btn, { busy: 'Updating…', done: 'Updated' }, function () {
      return apiCall('PUT', '/settings/maintenance', { value: payload }).then(function (upd) {
        if (!upd || upd.error) {
          throw new Error((upd && upd.error) || 'Failed to extend maintenance window.');
        }
        S.data = upd;
        S.expiryAutoShown = false;
        S.expiryDismissedKey = '';
        closeExpiryModal();
        setSetupEndDate(nextEnd);
        if (typeof window.notifyControlSettingsChanged === 'function') window.notifyControlSettingsChanged('maintenance');
        syncTopBanner(upd);
        renderWindowSetupState();
        renderHero();
        renderSignInGate();
        fetchDiagnostics();
        loadScheduleSlots();
        loadActivityLog();
        return upd;
      });
    }).catch(function () {
      var errMap = {
        1: 'Unable to save the maintenance settings right now. Give it another try.',
        2: 'Couldn’t save the maintenance settings. Try again, or reload the page if it keeps happening.',
        4: 'We couldn’t save the maintenance settings just now. Check your connection and try again.',
        24: 'Saving the maintenance settings didn’t work. Please try again.'
      };
      if (typeof dbToast === 'function') dbToast(errMap[Number(hours)] || 'Unable to save the maintenance settings right now. Give it another try.', 'error');
    });
  }

  function disableMaintenance() {
    var d = S.data || {};
    var msg = (el('mt-msg-input') && el('mt-msg-input').value.trim()) || d.message || DEFAULT_MSG;

    var payload = {
      active: false,
      affectedRoles: selectedRolesArray().length ? selectedRolesArray() : (d.affectedRoles || []),
      endTime: null,
      message: msg,
      startedAt: null,
      scheduledWindowTrackId: null
    };

    var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : (el('exp-disable-btn') || el('mt-disable-btn'));
    withBtn(btn, { busy: 'Disabling…', done: 'System Online' }, function () {
      return apiCall('PUT', '/settings/maintenance', { value: payload }).then(function (upd) {
        if (!upd || upd.error) {
          throw new Error((upd && upd.error) || 'Failed to disable maintenance mode.');
        }
        S.data = upd;
        S.expiryAutoShown = false;
        S.expiryDismissedKey = '';
        closeExpiryModal();
        setSetupEndDate(null);
        if (typeof window.notifyControlSettingsChanged === 'function') window.notifyControlSettingsChanged('maintenance');
        syncTopBanner(upd);
        stopLiveChecks();
        renderWindowSetupState();
        renderHero();
        renderSignInGate();
        fetchDiagnostics();
        loadScheduleSlots();
        loadActivityLog();
        return upd;
      });
    }).catch(function () {
      if (typeof dbToast === 'function') dbToast('The maintenance settings weren’t saved. Please try again in a moment.', 'error');
    });
  }

  function startOrSyncLiveCheckPoll() {
    stopLiveChecks();
    if (S.data && S.data.active && isOnPage()) {
      S.liveCheckTimer = setInterval(function () {
        if (!isOnPage() || !S.data || !S.data.active) {
          stopLiveChecks();
          return;
        }
        fetchDiagnostics();
      }, 60000);
    }
  }

  // ── Special access card & Who is affected matrix ──────────────────────────
  function initialsOf(name) {
    var parts = String(name || '?').trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
    return String(name || '?').slice(0, 2).toUpperCase();
  }

  function renderAffectedMatrix(tHu, tFrz, tSo, tStart, tEnd) {
    var baseYmd = (istParts(tStart) || {}).ymd || '';
    function mxTime(dt) {
      var p = istParts(dt);
      if (!p) return '—';
      if (baseYmd && p.ymd !== baseYmd) return fmtDayMonth(dt).toUpperCase() + ' ' + p.hm;
      return p.hm;
    }
    if (el('mt-mx-h1')) el('mt-mx-h1').textContent = mxTime(tHu) + ' HEADS-UP';
    if (el('mt-mx-h2')) el('mt-mx-h2').textContent = mxTime(tFrz) + ' FREEZE';
    if (el('mt-mx-h3')) el('mt-mx-h3').textContent = mxTime(tSo) + ' SIGN-OUT';
    if (el('mt-mx-h4')) el('mt-mx-h4').textContent = fmtClockHm(tStart) + ' MAINTENANCE';
    if (el('mt-mx-h5')) el('mt-mx-h5').textContent = 'AFTER ' + mxTime(tEnd);
    if (el('mt-matrix-context')) {
      var endYmd = (istParts(tEnd) || {}).ymd || '';
      el('mt-matrix-context').textContent = (endYmd && baseYmd && endYmd !== baseYmd)
        ? ('for ' + fmtShortWhen(tStart) + ' → ' + fmtShortWhen(tEnd))
        : ('for a window that starts at ' + fmtClockHm(tStart));
    }

    var pill = function (cls, label) {
      return '<span class="mt-mx-pill ' + cls + '">' + esc(label) + '</span>';
    };
    var mxRoles = S.activeTab === 'schedule' ? S.sched.roles : S.roles;
    var adminMaint = mxRoles.admin ? pill('mt-mx-held', 'Held') : pill('mt-mx-held', 'Held');
    var teacherMaint = mxRoles.teacher ? pill('mt-mx-blk', 'Blocked') : pill('mt-mx-ok', 'Open');
    var studentMaint = mxRoles.student ? pill('mt-mx-blk', 'Blocked') : pill('mt-mx-ok', 'Open');

    var rows = [
      {
        name: 'Sudo Admin',
        sub: 'Always',
        cells: [pill('mt-mx-ok', 'Normal'), pill('mt-mx-ok', 'Normal'), pill('mt-mx-ok', 'Normal'), pill('mt-mx-ok', 'Normal'), pill('mt-mx-ok', 'Normal')]
      },
      {
        name: 'Special users (up to 5)',
        sub: 'Chosen above',
        cells: [pill('mt-mx-ok', 'Normal'), pill('mt-mx-ok', 'Normal'), pill('mt-mx-ok', 'Normal'), pill('mt-mx-ok', 'Normal'), pill('mt-mx-ok', 'Normal')]
      },
      {
        name: 'Sub Admin and Super Admin',
        sub: 'All pages',
        cells: [pill('mt-mx-notice', 'Notice'), pill('mt-mx-held', 'Held'), pill('mt-mx-held', 'Held'), adminMaint, pill('mt-mx-ok', 'Open')]
      },
      {
        name: 'Teachers',
        sub: 'Teacher portal',
        cells: [pill('mt-mx-notice', 'Notice'), pill('mt-mx-blk', 'Read-only, actions paused'), pill('mt-mx-blk', 'Signed out, no sign-in'), teacherMaint, pill('mt-mx-ok', 'Open')]
      },
      {
        name: 'Students',
        sub: 'Student portal, check-in',
        cells: [pill('mt-mx-notice', 'Notice'), pill('mt-mx-blk', 'Read-only, actions paused'), pill('mt-mx-blk', 'Signed out, no sign-in'), studentMaint, pill('mt-mx-ok', 'Open')]
      }
    ];

    var body = el('mt-mx-body');
    if (!body) return;
    body.innerHTML = rows.map(function (r) {
      return '<tr>'
        + '<td><div style="font-weight:600;color:var(--mt-ink);">' + esc(r.name) + '</div><div style="font-size:11.5px;color:var(--mt-mut);">' + esc(r.sub) + '</div></td>'
        + r.cells.map(function (c) { return '<td>' + c + '</td>'; }).join('')
        + '</tr>';
    }).join('');
  }

  function renderSpecialUsersCard() {
    var list = Array.isArray(S.specialUsers) ? S.specialUsers : [];
    var count = list.length;

    if (el('mt-spec-count')) el('mt-spec-count').textContent = count + ' of 5';
    var bars = document.querySelectorAll('#mt-spec-bars .mt-spec-seg');
    for (var i = 0; i < bars.length; i++) {
      bars[i].classList.toggle('on', i < count);
    }

    var palette = [
      { bg: '#fef3c7', fg: '#92400e' },
      { bg: '#ffedd5', fg: '#9a3412' },
      { bg: '#dcfce7', fg: '#166534' },
      { bg: '#e0f2fe', fg: '#075985' },
      { bg: '#fce7f3', fg: '#9d174d' }
    ];

    var html = list.map(function (u, idx) {
      var col = palette[idx % palette.length];
      var meta = [u.designation || 'Faculty', u.deptCode || ''].filter(Boolean).join(' · ');
      var rmBtn = S.isSudo
        ? '<button type="button" class="mt-btn xs lt mt-spec-rm" data-spec-track="' + esc(u.trackId) + '" aria-label="Remove ' + esc(u.name || u.trackId) + '" style="width:28px;height:28px;padding:0;border:0;color:var(--mt-mut);">✕</button>'
        : '';
      return '<div class="mt-spec-row">'
        + '<span class="mt-spec-av" style="background:' + col.bg + ';color:' + col.fg + ';">' + esc(initialsOf(u.name || u.trackId)) + '</span>'
        + '<div style="flex:1;min-width:0;">'
        + '<div style="font-size:13.5px;font-weight:600;color:var(--mt-ink);">' + esc(u.name || u.trackId) + '</div>'
        + '<div style="font-size:12px;color:var(--mt-mut);">' + esc(meta) + '</div>'
        + '</div>'
        + rmBtn
        + '</div>';
    }).join('');

    html += '<div class="mt-spec-row">'
      + '<span class="mt-spec-av" style="background:#ede9fe;color:#5b21b6;">S</span>'
      + '<div style="flex:1;min-width:0;">'
      + '<div style="font-size:13.5px;font-weight:600;color:var(--mt-ink);">Sudo Admin</div>'
      + '<div style="font-size:12px;color:var(--mt-mut);">Always allowed, not counted</div>'
      + '</div>'
      + '<span style="color:var(--mt-mut);padding:4px;" title="Locked exemption" aria-label="Always allowed">'
      + '<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
      + '</span>'
      + '</div>';

    var box = el('mt-spec-list');
    if (box) {
      box.innerHTML = html;
      var rmBtns = box.querySelectorAll('.mt-spec-rm');
      for (var r = 0; r < rmBtns.length; r++) {
        rmBtns[r].addEventListener('click', function () {
          var btn = this;
          var tid = btn.getAttribute('data-spec-track');
          withBtn(btn, { busy: 'Removing…', done: 'Removed' }, function () {
            return apiCall('DELETE', '/system/maintenance/special-users/' + encodeURIComponent(tid)).then(function (d) {
              if (!d || d.error) throw new Error((d && d.error) || 'Failed to remove special user.');
              S.specialUsers = d.users || [];
              renderSpecialUsersCard();
              loadActivityLog();
              return d;
            });
          }).catch(function () {
            if (typeof dbToast === 'function') dbToast('Couldn’t remove the special access user. Please try again.', 'error');
            renderSpecialUsersCard();
          });
        });
      }
    }

    var searchEl = el('mt-spec-search');
    if (searchEl) searchEl.disabled = !S.isSudo || count >= 5;
    if (el('mt-spec-results') && (!S.isSudo || count >= 5)) {
      el('mt-spec-results').style.display = 'none';
    }
  }

  function loadSpecialUsers() {
    return apiCall('GET', '/system/maintenance/special-users').then(function (d) {
      if (d && !d.error) {
        S.specialUsers = d.users || (d.data && d.data.users) || [];
        renderSpecialUsersCard();
      }
    });
  }

  function runSpecialStaffSearch(q) {
    var box = el('mt-spec-results');
    if (!box || !S.isSudo || S.specialUsers.length >= 5) return;
    apiCall('GET', '/system/maintenance/staff-search?q=' + encodeURIComponent(q || '')).then(function (d) {
      if (!box) return;
      if (!d || d.error) {
        box.style.display = 'none';
        return;
      }
      var list = d.staff || (d.data && d.data.staff) || [];
      if (!list.length) {
        box.innerHTML = '<div style="padding:10px 12px;font-size:12px;color:var(--mt-mut);">No matching active staff available.</div>';
        box.style.display = 'block';
        return;
      }
      box.innerHTML = list.map(function (st) {
        return '<div class="mt-spec-res-row">'
          + '<span class="mt-spec-av" style="width:30px;height:30px;font-size:11px;background:#dcfce7;color:#166534;">' + esc(initialsOf(st.name || st.trackId)) + '</span>'
          + '<div style="flex:1;min-width:0;">'
          + '<div style="font-size:13px;font-weight:600;color:var(--mt-ink);">' + esc(st.name || st.trackId) + '</div>'
          + '<div style="font-size:11.5px;color:var(--mt-mut);">' + esc(st.trackId + (st.designation ? (' · ' + st.designation) : '')) + '</div>'
          + '</div>'
          + '<button type="button" class="mt-btn xs lt mt-spec-add" data-add-track="' + esc(st.trackId) + '">Add</button>'
          + '</div>';
      }).join('');
      box.style.display = 'block';

      var addBtns = box.querySelectorAll('.mt-spec-add');
      for (var i = 0; i < addBtns.length; i++) {
        addBtns[i].addEventListener('click', function () {
          var btn = this;
          var tid = btn.getAttribute('data-add-track');
          withBtn(btn, { busy: 'Adding…', done: 'Added' }, function () {
            return apiCall('POST', '/system/maintenance/special-users', { trackId: tid }).then(function (resp) {
              if (!resp || resp.error) throw new Error((resp && resp.error) || 'Could not add user.');
              S.specialUsers = resp.users || [];
              if (el('mt-spec-search')) el('mt-spec-search').value = '';
              renderSpecialUsersCard();
              loadActivityLog();
              if (S.specialUsers.length < 5) runSpecialStaffSearch('');
              else if (el('mt-spec-results')) el('mt-spec-results').style.display = 'none';
              return resp;
            });
          }).catch(function () {
            if (typeof dbToast === 'function') dbToast('Couldn’t add the special access user. Please try again.', 'error');
            runSpecialStaffSearch(el('mt-spec-search') ? el('mt-spec-search').value : '');
          });
        });
      }
    });
  }

  // ── Page Load & Event Binding ─────────────────────────────────────────────
  function checkIsSudoCaller() {
    var acc = window.Guard && window.Guard.access;
    if (acc && acc.flags) return Boolean(acc.flags.isSudo);
    if (typeof getUser === 'function') {
      var u = getUser();
      return Boolean(u && (u.isSudoAdmin || u.role === 'sudo' || u.accessRole === 'sudoAdmin'));
    }
    return false;
  }

  function applySudoRoleLocks() {
    S.isSudo = checkIsSudoCaller();
    if (el('mt-sudo-lock-note')) el('mt-sudo-lock-note').style.display = S.isSudo ? 'none' : 'flex';
    ['teacher', 'student', 'admin'].forEach(function (k) {
      if (el('mt-role-' + k)) el('mt-role-' + k).disabled = !S.isSudo;
      if (el('mt-sched-role-' + k)) el('mt-sched-role-' + k).disabled = !S.isSudo;
    });
    if (el('mt-sched-submit-btn')) el('mt-sched-submit-btn').disabled = !S.isSudo;
    if (el('mt-spec-search')) el('mt-spec-search').disabled = !S.isSudo || S.specialUsers.length >= 5;
  }

  function updateMaintTabIndicator(animate) {
    var switcher = el('mt-subtab-sw');
    var ind = el('mt-subtab-ind');
    if (!switcher || !ind) return;
    var actBtn = switcher.querySelector('.exec-tab-btn.act');
    if (!actBtn || actBtn.offsetWidth === 0) return;

    var x = actBtn.offsetLeft;
    var w = actBtn.offsetWidth;
    if (animate === false) ind.classList.add('no-anim');
    else ind.classList.remove('no-anim');

    ind.style.transform = 'translateX(' + x + 'px)';
    ind.style.setProperty('width', w + 'px', 'important');

    if (animate === false) {
      void ind.offsetWidth;
      requestAnimationFrame(function () {
        ind.classList.remove('no-anim');
      });
    }
  }

  function placeSharedCardsForTab(tab) {
    var heroOn = el('mt-hero-on');
    var ovHeroSlot = el('mt-overview-hero-slot');
    var stHeroSlot = el('mt-start-hero-slot');
    if (heroOn) {
      if (tab === 'overview' && ovHeroSlot && heroOn.parentNode !== ovHeroSlot) ovHeroSlot.appendChild(heroOn);
      else if (tab === 'start' && stHeroSlot && heroOn.parentNode !== stHeroSlot) stHeroSlot.appendChild(heroOn);
    }

    var diagCard = el('mt-diag-card');
    var specCard = el('mt-special-card');
    var matrixCard = el('mt-matrix-card');
    var diagSlot = tab === 'start' ? el('mt-start-diag-slot') : el('mt-sched-diag-slot');
    var specSlot = tab === 'start' ? el('mt-start-spec-slot') : el('mt-sched-spec-slot');
    var matrixSlot = tab === 'start' ? el('mt-start-matrix-slot') : el('mt-sched-matrix-slot');
    if (diagCard && diagSlot && diagCard.parentNode !== diagSlot) diagSlot.appendChild(diagCard);
    if (specCard && specSlot && specCard.parentNode !== specSlot) specSlot.appendChild(specCard);
    if (matrixCard && matrixSlot && matrixCard.parentNode !== matrixSlot) matrixSlot.appendChild(matrixCard);
  }

  function setMaintSubTab(tab, animate) {
    var target = (tab === 'start' || tab === 'schedule') ? tab : 'overview';
    S.activeTab = target;

    var btns = document.querySelectorAll('#mt-subtab-sw [data-mt-tab]');
    for (var i = 0; i < btns.length; i++) {
      var isAct = btns[i].getAttribute('data-mt-tab') === target;
      btns[i].classList.toggle('act', isAct);
      btns[i].setAttribute('aria-selected', isAct ? 'true' : 'false');
    }

    ['overview', 'start', 'schedule'].forEach(function (k) {
      var p = el('mt-panel-' + k);
      if (p) p.classList.toggle('act', k === target);
    });

    placeSharedCardsForTab(target);
    if (target === 'start' || target === 'schedule') {
      renderDiagnostics();
      renderSpecialUsersCard();
      refreshScheduleDisplays();
      if (target === 'schedule' && S.slotsData) {
        if (S.slotView === 'list') renderSlotsList();
        else renderSlotsWeek();
      }
    }

    updateMaintTabIndicator(animate !== false);
  }

  function loadMaintenance(triggerBtn) {
    bindEventsOnce();
    applySudoRoleLocks();
    setMaintSubTab(S.activeTab || 'overview', false);
    if (el('mt-start-btn')) el('mt-start-btn').disabled = true;

    var loadMaintTask = function () {
      return apiCall('GET', '/settings/maintenance').then(function (d) {
        if (!d || d.error) throw new Error((d && d.error) || 'Could not load maintenance state.');
        S.data = d;
        if (Array.isArray(d.specialUsers)) S.specialUsers = d.specialUsers;
        syncRolesFromArray(d.affectedRoles, S.roles);
        if (!S.sched.userEditedRoles && !S.sched.editingTrackId) {
          syncRolesFromArray(d.affectedRoles, S.sched.roles);
        }
        if (d.endTime) {
          setSetupEndDate(new Date(d.endTime));
        } else if (!el('mt-end-date').value) {
          setSetupEndDate(null);
        } else {
          refreshSetupEndDisplay();
        }
        if (el('mt-msg-input')) {
          el('mt-msg-input').value = d.message || DEFAULT_MSG;
        }
        renderWindowSetupState();
        renderScheduleRolesState();
        renderHero();
        renderSignInGate();
        renderSpecialUsersCard();
        refreshScheduleDisplays();
        syncTopBanner(d);
        startOrSyncLiveCheckPoll();
        fetchDiagnostics();
        updateMaintTabIndicator(false);
        return d;
      });
    };

    var onErr = function () {
      if (typeof dbToast === 'function') dbToast('Unable to load the maintenance settings right now. Try again, or reload the page if it keeps happening.', 'error');
    };
    if (triggerBtn && typeof withBtn === 'function') {
      withBtn(triggerBtn, { busy: 'Refreshing…', done: 'Refreshed' }, loadMaintTask).catch(onErr);
    } else {
      loadMaintTask().catch(onErr);
    }

    if (!el('mt-sched-date').value) {
      initDefaultScheduleDraft();
    } else {
      refreshScheduleDisplays();
    }

    loadSpecialUsers();
    loadScheduleSlots();
    loadActivityLog();
    apiCall('GET', '/timetable/maintenance-windows/active').then(function (resp) {
      var data = (resp && resp.data) || resp || {};
      S.ttActiveWindow = data.window || null;
      S.ttCanStop = Boolean(data.canStop);
      renderTimetableActiveCard();
    }).catch(function () {
      S.ttActiveWindow = null;
      S.ttCanStop = false;
      renderTimetableActiveCard();
    });
    S.srvLogSince = null;
    loadServerLogs();
  }

  function stopMaintenanceTimers() {
    stopCountdown();
    stopLiveChecks();
    stopServerLogPoll();
    clearTimeout(S.diagDebounceTimer);
  }

  function bindEventsOnce() {
    var root = el('pg-maintenance');
    if (!root || root.getAttribute('data-mt-bound') === '1') return;
    root.setAttribute('data-mt-bound', '1');

    if (el('mt-crumb-control')) {
      el('mt-crumb-control').addEventListener('click', function () {
        if (typeof window.nav === 'function') window.nav('overview');
      });
    }
    if (el('mt-goto-pages-btn')) {
      el('mt-goto-pages-btn').addEventListener('click', function () {
        if (typeof window.nav === 'function') window.nav('pages');
      });
    }
    if (el('mt-refresh-btn')) {
      el('mt-refresh-btn').addEventListener('click', function () {
        loadMaintenance(this);
      });
    }

    if (el('mt-start-btn')) el('mt-start-btn').addEventListener('click', startMaintenance);
    if (el('mt-disable-btn')) el('mt-disable-btn').addEventListener('click', disableMaintenance);
    if (el('mt-save-btn')) el('mt-save-btn').addEventListener('click', saveMaintConfig);

    var extBtns = document.querySelectorAll('#mt-hero-ext-row [data-ext-hours]');
    for (var i = 0; i < extBtns.length; i++) {
      extBtns[i].addEventListener('click', function () {
        extendMaintenance(Number(this.getAttribute('data-ext-hours')) || 1);
      });
    }

    var tabBtns = document.querySelectorAll('#mt-subtab-sw [data-mt-tab]');
    for (var tb = 0; tb < tabBtns.length; tb++) {
      tabBtns[tb].addEventListener('click', function () {
        setMaintSubTab(this.getAttribute('data-mt-tab'), true);
      });
    }

    // Individual role switch cards
    ['teacher', 'student', 'admin'].forEach(function (key) {
      var btn = el('mt-role-' + key);
      if (btn) {
        btn.addEventListener('click', function () {
          S.roles[key] = !S.roles[key];
          renderWindowSetupState();
          updateOffChecklist();
          refreshScheduleDisplays();
          scheduleDiagnosticsRefresh();
        });
      }
    });

    // End quick presets (+1 hr..+1 day)
    var endPresets = document.querySelectorAll('#mt-end-presets [data-end-hours]');
    for (var ep = 0; ep < endPresets.length; ep++) {
      endPresets[ep].addEventListener('click', function () {
        var hrs = Number(this.getAttribute('data-end-hours')) || 1;
        setSetupEndDate(new Date(Date.now() + hrs * 3600000));
        renderWindowSetupState();
        updateOffChecklist();
        scheduleDiagnosticsRefresh();
      });
    }

    function handleEndInputChange() {
      refreshSetupEndDisplay();
      renderWindowSetupState();
      updateOffChecklist();
      scheduleDiagnosticsRefresh();
    }
    if (el('mt-end-date')) {
      el('mt-end-date').addEventListener('change', handleEndInputChange);
      el('mt-end-date').addEventListener('input', handleEndInputChange);
    }
    if (el('mt-end-time')) {
      el('mt-end-time').addEventListener('change', handleEndInputChange);
      el('mt-end-time').addEventListener('input', handleEndInputChange);
    }
    if (el('mt-msg-input')) {
      el('mt-msg-input').addEventListener('input', function () {
        this.classList.remove('err');
        renderWindowSetupState();
        updateOffChecklist();
      });
    }

    // Schedule maintenance controls
    if (el('mt-sched-date')) {
      el('mt-sched-date').addEventListener('change', refreshScheduleDisplays);
      el('mt-sched-date').addEventListener('input', refreshScheduleDisplays);
    }
    if (el('mt-sched-time')) {
      el('mt-sched-time').addEventListener('change', refreshScheduleDisplays);
      el('mt-sched-time').addEventListener('input', refreshScheduleDisplays);
    }
    if (el('mt-sched-end-date')) {
      el('mt-sched-end-date').addEventListener('change', refreshScheduleDisplays);
      el('mt-sched-end-date').addEventListener('input', refreshScheduleDisplays);
    }
    if (el('mt-sched-end-time')) {
      el('mt-sched-end-time').addEventListener('change', refreshScheduleDisplays);
      el('mt-sched-end-time').addEventListener('input', refreshScheduleDisplays);
    }

    var huBtns = document.querySelectorAll('#mt-sched-headsup-row [data-headsup]');
    for (var hb = 0; hb < huBtns.length; hb++) {
      huBtns[hb].addEventListener('click', function () {
        S.sched.headsUpMinutes = Number(this.getAttribute('data-headsup')) || 30;
        refreshScheduleDisplays();
      });
    }

    var frzBtns = document.querySelectorAll('#mt-sched-freeze-row [data-freeze]');
    for (var fb = 0; fb < frzBtns.length; fb++) {
      frzBtns[fb].addEventListener('click', function () {
        if (this.disabled) return;
        S.sched.freezeMinutes = Number(this.getAttribute('data-freeze')) || 15;
        refreshScheduleDisplays();
      });
    }

    var soBtns = document.querySelectorAll('#mt-sched-signout-row [data-signout]');
    for (var sb = 0; sb < soBtns.length; sb++) {
      soBtns[sb].addEventListener('click', function () {
        if (this.disabled) return;
        S.sched.signOutMinutes = Number(this.getAttribute('data-signout')) || 5;
        refreshScheduleDisplays();
      });
    }

    if (el('mt-spec-search')) {
      el('mt-spec-search').addEventListener('focus', function () {
        if (S.isSudo && S.specialUsers.length < 5) runSpecialStaffSearch(this.value);
      });
      el('mt-spec-search').addEventListener('input', function () {
        var val = this.value;
        clearTimeout(S.specSearchTimer);
        S.specSearchTimer = setTimeout(function () {
          runSpecialStaffSearch(val);
        }, 250);
      });
    }

    // Schedule maintenance role switch cards
    ['teacher', 'student', 'admin'].forEach(function (key) {
      var btn = el('mt-sched-role-' + key);
      if (btn) {
        btn.addEventListener('click', function () {
          S.sched.userEditedRoles = true;
          S.sched.roles[key] = !S.sched.roles[key];
          renderScheduleRolesState();
          refreshScheduleDisplays();
        });
      }
    });

    window.addEventListener('resize', function () {
      updateMaintTabIndicator(false);
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        updateMaintTabIndicator(false);
      });
    }
    if (typeof MutationObserver === 'function' && root) {
      new MutationObserver(function () {
        if (isOnPage()) {
          requestAnimationFrame(function () {
            updateMaintTabIndicator(false);
          });
        }
      }).observe(root, { attributes: true, attributeFilter: ['class'] });
    }

    if (el('mt-sched-reset-btn')) el('mt-sched-reset-btn').addEventListener('click', initDefaultScheduleDraft);
    if (el('mt-sched-submit-btn')) el('mt-sched-submit-btn').addEventListener('click', submitScheduleWindow);

    // Diagnostics & slot navigation
    if (el('mt-diag-rerun-btn')) el('mt-diag-rerun-btn').addEventListener('click', fetchDiagnostics);

    if (el('mt-week-prev')) {
      el('mt-week-prev').addEventListener('click', function () {
        S.weekStart = addDaysToYmd(S.weekStart || mondayOfWeekYmd(todayIstYmd()), -7);
        loadScheduleSlots();
      });
    }
    if (el('mt-week-next')) {
      el('mt-week-next').addEventListener('click', function () {
        S.weekStart = addDaysToYmd(S.weekStart || mondayOfWeekYmd(todayIstYmd()), 7);
        loadScheduleSlots();
      });
    }

    var viewBtns = document.querySelectorAll('[data-slot-view]');
    for (var vb = 0; vb < viewBtns.length; vb++) {
      viewBtns[vb].addEventListener('click', function () {
        S.slotView = this.getAttribute('data-slot-view');
        var isList = S.slotView === 'list';
        var vtWrap = el('mt-slot-vt');
        if (vtWrap) vtWrap.classList.toggle('is-list', isList);
        for (var x = 0; x < viewBtns.length; x++) {
          var isAct = viewBtns[x].getAttribute('data-slot-view') === S.slotView;
          viewBtns[x].classList.toggle('act', isAct);
          viewBtns[x].setAttribute('aria-pressed', isAct ? 'true' : 'false');
        }
        if (isList) renderSlotsList();
        else renderSlotsWeek();
      });
    }

    // Activity & Server logs
    if (el('mt-act-refresh-btn')) el('mt-act-refresh-btn').addEventListener('click', loadActivityLog);
    if (el('mt-srv-refresh-btn')) el('mt-srv-refresh-btn').addEventListener('click', loadServerLogs);
    if (el('mt-srv-poll-btn')) el('mt-srv-poll-btn').addEventListener('click', toggleServerLogPoll);

    // Window ended modal controls
    var expBtns = document.querySelectorAll('#maint-expiry-modal [data-exp-hours]');
    for (var xb = 0; xb < expBtns.length; xb++) {
      expBtns[xb].addEventListener('click', function () {
        extendMaintenance(Number(this.getAttribute('data-exp-hours')) || 1);
      });
    }
    if (el('exp-disable-btn')) el('exp-disable-btn').addEventListener('click', disableMaintenance);
    if (el('exp-dismiss-btn')) el('exp-dismiss-btn').addEventListener('click', dismissExpiryDialog);
  }

  document.addEventListener('DOMContentLoaded', bindEventsOnce);

  window.loadMaintenance = loadMaintenance;
  window.stopMaintenanceTimers = stopMaintenanceTimers;
  window.extendMaintenance = extendMaintenance;
  window.disableMaintenanceFromExpiry = disableMaintenance;
  window.dismissExpiryDialog = dismissExpiryDialog;
})();
