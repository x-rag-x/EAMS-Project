/**
 * public/js/pages/controller.ui.js
 * Controller Hub v4.3 modular UI companion:
 * - Permission-gated sidebar cross-portal shortcuts (.msb-ext)
 * - Topbar notification bell badge mirroring
 * - Alert Snooze (1h / 4h) + Bulk Acknowledge / Resolve actions
 * - Principal Executive Alert Digest (GET /api/controller/alerts/digest)
 * - Weekly Trend & Subject-Wise Reports (GET /api/controller/reports/weekly, /reports/subjects)
 * - Live Campus Pulse off-hours state polish
 */
(function (global) {
  'use strict';

  function esc(val) {
    if (typeof global.escapeHtml === 'function') return global.escapeHtml(val == null ? '' : String(val));
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function httpReq(url, opts) {
    if (global.CtrlHttp && typeof global.CtrlHttp.request === 'function') {
      return global.CtrlHttp.request(url, opts);
    }
    var tok = (typeof global.getToken === 'function') ? global.getToken() : (sessionStorage.getItem('token') || '');
    var fetchOpts = Object.assign({ headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' } }, opts || {});
    if (fetchOpts.body && typeof fetchOpts.body !== 'string') fetchOpts.body = JSON.stringify(fetchOpts.body);
    return fetch(url, fetchOpts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error((d && d.error) || 'Request failed');
        return d;
      });
    });
  }

  function toast(msg, type, err) {
    if (typeof global.dbToast === 'function') global.dbToast(msg, type || 'info', err);
  }

  // ── 1. Permission-Gated Cross-Portal Sidebar Shortcuts ──
  function syncControllerPortalShortcuts() {
    var access = (global.Guard && global.Guard.access && global.Guard.access.pages) ? global.Guard.access.pages : null;
    var cached = null;
    if (!access) {
      try {
        var raw = JSON.parse(sessionStorage.getItem('eams_access') || '{}');
        if (raw && raw.pages) cached = raw.pages;
      } catch (_) {}
    }
    var pages = access || cached || {};
    var links = document.querySelectorAll('[data-ctrl-portal]');
    var visibleCount = 0;
    links.forEach(function (el) {
      var key = el.getAttribute('data-ctrl-portal');
      var entry = pages[key];
      var allowed = Boolean(entry && (entry === true || entry.allowed !== false));
      el.style.display = allowed ? '' : 'none';
      if (allowed) visibleCount++;
    });
    var sec = document.getElementById('ctrl-portals-sec');
    var grp = document.getElementById('ctrl-portals-group');
    if (sec) sec.style.display = visibleCount > 0 ? '' : 'none';
    if (grp) grp.style.display = visibleCount > 0 && !portalsFolded ? '' : 'none';
    if (global.MusterSidebar && typeof global.MusterSidebar.refresh === 'function') {
      global.MusterSidebar.refresh();
    }
  }

  // The Portals heading folds the links under it
  var portalsFolded = false;
  function initPortalsFold() {
    var sec = document.getElementById('ctrl-portals-sec');
    var grp = document.getElementById('ctrl-portals-group');
    if (!sec || !grp) return;
    sec.addEventListener('click', function () {
      portalsFolded = !portalsFolded;
      grp.style.display = portalsFolded ? 'none' : '';
      sec.setAttribute('aria-expanded', String(!portalsFolded));
    });
  }

  // ── 2. Topbar Notification Bell Mirroring ──
  function mirrorControllerNotifBadge() {
    var legacy = document.getElementById('ctrl-notif-bell-badge');
    var topbarBadge = document.getElementById('ctrl-notif-topbar-badge');
    var topbarBtn = document.getElementById('ctrl-topbar-notif-btn');
    if (!topbarBadge) return;

    function syncCount() {
      var raw = legacy ? String(legacy.textContent || '0').trim() : '0';
      var num = parseInt(raw, 10) || 0;
      topbarBadge.textContent = num > 99 ? '99+' : String(num);
      topbarBadge.style.display = num > 0 ? 'inline-flex' : 'none';
      if (topbarBtn) topbarBtn.classList.toggle('has-unread', num > 0);
      if (global.MusterSidebar && typeof global.MusterSidebar.refresh === 'function') {
        global.MusterSidebar.refresh();
      }
    }

    syncCount();
    if (legacy && typeof MutationObserver !== 'undefined') {
      new MutationObserver(syncCount).observe(legacy, { childList: true, characterData: true, subtree: true, attributes: true });
    }
  }

  // ── 3. Alert Snooze & Bulk Actions ──
  function snoozeAlert(id, minutes, btn) {
    var mins = Number(minutes) || 60;
    var run = function () {
      return httpReq('/api/controller/alerts/' + encodeURIComponent(id) + '/snooze', {
        method: 'POST',
        body: { minutes: mins }
      }).then(function () {
        toast('Alert snoozed for ' + (mins >= 60 ? (Math.round(mins / 60) + ' hour(s)') : (mins + ' min')) + '.', 'success');
        if (typeof global.loadLiveAlerts === 'function') global.loadLiveAlerts();
      });
    };
    var p = (typeof global.withBtn === 'function' && btn)
      ? global.withBtn(btn, { busy: 'Snoozing…', done: 'Snoozed' }, run)
      : run();
    p.catch(function (err) {
      toast('Could not snooze that alert right now. Please try again.', 'error', err);
    });
  }

  function bulkAlertAction(action, btn) {
    var list = Array.isArray(global._activeAlerts) ? global._activeAlerts : [];
    var ids = list.map(function (a) { return String(a._id || a.id || ''); }).filter(Boolean);
    if (!ids.length) {
      toast('No active alerts to update.', 'info');
      return;
    }
    var verb = action === 'resolve' ? 'resolve' : 'acknowledge';
    var confirmFn = typeof global.showConfirm === 'function'
      ? global.showConfirm('Are you sure you want to ' + verb + ' all ' + ids.length + ' active alert(s)?', 'Bulk Alert Update')
      : Promise.resolve(true);

    confirmFn.then(function (ok) {
      if (!ok) return;
      var run = function () {
        return httpReq('/api/controller/alerts/bulk', {
          method: 'POST',
          body: { ids: ids.slice(0, 100), action: action }
        }).then(function (res) {
          var count = (res && res.modified != null) ? res.modified : 0;
          toast('Updated ' + count + ' alert(s).', 'success');
          if (typeof global.loadLiveAlerts === 'function') global.loadLiveAlerts();
        });
      };
      var p = (typeof global.withBtn === 'function' && btn)
        ? global.withBtn(btn, { busy: 'Updating…', done: 'Done' }, run)
        : run();
      p.catch(function (err) {
        toast('Could not update alerts right now. Please try again.', 'error', err);
      });
    });
  }

  // ── 4. Principal Daily Alert Digest ──
  function loadPrincipalAlertDigest() {
    var card = document.getElementById('ctrl-principal-digest-card');
    var body = document.getElementById('ctrl-principal-digest-body');
    if (!card || !body) return;
    var isPrincipal = typeof global.isCtrlPrincipal === 'function' && global.isCtrlPrincipal();
    if (!isPrincipal) {
      card.style.display = 'none';
      return;
    }
    card.style.display = '';
    if (global.CtrlSkeleton) global.CtrlSkeleton.list(body, 3);

    httpReq('/api/controller/alerts/digest?_t=' + Date.now())
      .then(function (data) {
        var d = (data && data.digest) ? data.digest : (data || {});
        var total = Number(d.totalAlerts != null ? d.totalAlerts : (d.totalOpen != null ? d.totalOpen : (d.totalActive != null ? d.totalActive : (d.total || 0))));
        var crit = Number(d.criticalCount != null ? d.criticalCount : (d.critical || 0));
        var warn = Number(d.warningCount != null ? d.warningCount : (d.warning || 0));
        var topDepts = [];
        if (Array.isArray(d.byDepartment)) {
          topDepts = d.byDepartment.slice(0, 4);
        } else if (d.byDepartment && typeof d.byDepartment === 'object') {
          topDepts = Object.keys(d.byDepartment)
            .map(function (k) { return { deptCode: k, count: Number(d.byDepartment[k] || 0) }; })
            .sort(function (a, b) { return b.count - a.count; })
            .slice(0, 4);
        }

        var wrap = document.createElement('div');
        wrap.className = 'ctrl-digest-grid';

        var stats = [
          { label: 'Active Alerts', val: String(total), tone: 'forest' },
          { label: 'Critical', val: String(crit), tone: crit > 0 ? 'danger' : 'sage' },
          { label: 'Warnings', val: String(warn), tone: warn > 0 ? 'warn' : 'sage' }
        ];
        stats.forEach(function (st) {
          var box = document.createElement('div');
          box.className = 'ctrl-digest-kpi tone-' + st.tone;
          var lbl = document.createElement('span');
          lbl.className = 'ctrl-digest-kpi-lbl';
          lbl.textContent = st.label;
          var val = document.createElement('strong');
          val.className = 'ctrl-digest-kpi-val';
          val.textContent = st.val;
          box.appendChild(lbl);
          box.appendChild(val);
          wrap.appendChild(box);
        });

        body.textContent = '';
        body.appendChild(wrap);

        if (topDepts.length) {
          var strip = document.createElement('div');
          strip.className = 'ctrl-digest-depts';
          topDepts.forEach(function (dp) {
            var chip = document.createElement('span');
            chip.className = 'ctrl-digest-dept-chip';
            chip.textContent = (dp.deptCode || dp.department || 'Dept') + ': ' + (dp.count || dp.total || 0);
            strip.appendChild(chip);
          });
          body.appendChild(strip);
        }
      })
      .catch(function (err) {
        body.textContent = 'Could not load the institutional alert digest right now.';
        toast('Could not load the alert digest.', 'error', err);
      });
  }

  // ── 5. Weekly Trend & Subject-Wise Reports ──
  function loadWeeklyReport() {
    var tbody = document.getElementById('weekly-rpt-tbody');
    if (!tbody) return;
    if (global.CtrlSkeleton) global.CtrlSkeleton.tableRows(tbody, 5, 5);

    var url = '/api/controller/reports/weekly?_t=' + Date.now();
    if (global.selectedDeptFilter) url += '&deptId=' + encodeURIComponent(global.selectedDeptFilter);

    httpReq(url)
      .then(function (data) {
        var rows = Array.isArray(data.days) ? data.days : (Array.isArray(data.weekly) ? data.weekly : (Array.isArray(data.rows) ? data.rows : []));
        if (!rows.length) {
          tbody.innerHTML = '<tr><td colspan="5" class="text-center">No weekly attendance sessions recorded for the selected range.</td></tr>';
          return;
        }
        tbody.innerHTML = rows.map(function (r) {
          var pct = Number(r.pct != null ? r.pct : (r.averagePresence != null ? r.averagePresence : (r.attendancePct != null ? r.attendancePct : 0)));
          var sched = Number(r.scheduled != null ? r.scheduled : (r.totalScheduled || 0));
          var held = Number(r.held || 0);
          var cancelled = Number(r.cancelled || 0);
          var overdue = r.overdue != null ? Number(r.overdue) : (r.unmarked != null ? Number(r.unmarked) : Math.max(0, sched - held - cancelled));
          var dateLbl = r.dayName ? ((r.date || '') + ' (' + r.dayName + ')') : (r.date || r.day || '—');
          var chipCls = pct >= 75 ? 'chip-green' : pct >= 65 ? 'chip-yellow' : 'chip-red';
          return '<tr>' +
            '<td><strong>' + esc(dateLbl) + '</strong></td>' +
            '<td>' + esc(sched) + '</td>' +
            '<td>' + esc(held) + '</td>' +
            '<td>' + esc(overdue) + '</td>' +
            '<td><span class="chip ' + chipCls + '">' + esc(pct.toFixed ? pct.toFixed(1) : pct) + '%</span></td>' +
          '</tr>';
        }).join('');
      })
      .catch(function (err) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-center">Could not load the weekly report. Please try again.</td></tr>';
        toast('Could not load the weekly attendance report.', 'error', err);
      });
  }

  function loadSubjectsReport() {
    var tbody = document.getElementById('subjects-rpt-tbody');
    if (!tbody) return;
    if (global.CtrlSkeleton) global.CtrlSkeleton.tableRows(tbody, 5, 6);

    var url = '/api/controller/reports/subjects?_t=' + Date.now();
    if (global.selectedDeptFilter) url += '&deptId=' + encodeURIComponent(global.selectedDeptFilter);

    httpReq(url)
      .then(function (data) {
        var rows = Array.isArray(data.subjects) ? data.subjects : (Array.isArray(data.rows) ? data.rows : []);
        if (!rows.length) {
          tbody.innerHTML = '<tr><td colspan="5" class="text-center">No subject-level session analytics available for this scope.</td></tr>';
          return;
        }
        tbody.innerHTML = rows.map(function (s) {
          var pct = Number(s.avgAttendance != null ? s.avgAttendance : (s.averagePresence != null ? s.averagePresence : (s.attendancePct != null ? s.attendancePct : 0)));
          var held = s.classesConducted != null ? s.classesConducted : (s.sessionsHeld != null ? s.sessionsHeld : (s.held || s.count || 0));
          var chipCls = pct >= 75 ? 'chip-green' : pct >= 65 ? 'chip-yellow' : 'chip-red';
          return '<tr>' +
            '<td><strong>' + esc(s.subjectCode || s.code || '—') + '</strong></td>' +
            '<td>' + esc(s.subjectName || s.name || s.subject || '—') + '</td>' +
            '<td>' + esc(held) + '</td>' +
            '<td>' + esc(s.onTimeRate != null ? (s.onTimeRate + '%') : '—') + '</td>' +
            '<td><span class="chip ' + chipCls + '">' + esc(pct.toFixed ? pct.toFixed(1) : pct) + '%</span></td>' +
          '</tr>';
        }).join('');
      })
      .catch(function (err) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-center">Could not load subject analytics. Please try again.</td></tr>';
        toast('Could not load the subject analytics report.', 'error', err);
      });
  }

  // ── 6. Hook switchReportTab to include weekly & subjects cleanly ──
  // ── 7. Hook loadLiveAlerts to also refresh Principal Digest & bulk toolbar ──
  function installAlertsDigestHook() {
    var origAlerts = global.loadLiveAlerts;
    if (typeof origAlerts !== 'function') return;
    global.loadLiveAlerts = function () {
      var res = origAlerts.apply(this, arguments);
      loadPrincipalAlertDigest();
      return res;
    };
    global.loadLiveAlertsRail = global.loadLiveAlerts;
  }

  // ── 8. One-Click Free Room Recovery (GET /api/controller/free-rooms) ──
  function loadFreeRoomsForModal(ctx) {
    var listEl = document.getElementById('move-room-free-list');
    var metaEl = document.getElementById('move-room-free-meta');
    if (!listEl) return;
    if (global.CtrlSkeleton && typeof global.CtrlSkeleton.chips === 'function') {
      global.CtrlSkeleton.chips(listEl, 5);
    } else {
      listEl.textContent = 'Loading…';
    }
    if (metaEl) metaEl.textContent = 'Checking free rooms…';
    var qs = ['_t=' + Date.now()];
    if (ctx && ctx.date) qs.push('date=' + encodeURIComponent(ctx.date));
    if (ctx && ctx.period) qs.push('period=' + encodeURIComponent(ctx.period));
    if (ctx && ctx.span) qs.push('span=' + encodeURIComponent(ctx.span));
    if (ctx && ctx.excludeRoom) qs.push('excludeRoom=' + encodeURIComponent(ctx.excludeRoom));

    httpReq('/api/controller/free-rooms?' + qs.join('&'))
      .then(function (data) {
        var rooms = (data && data.rooms) || [];
        if (metaEl) metaEl.textContent = rooms.length + ' free for P' + (data.periodNumber || (ctx && ctx.period) || 1);
        if (!rooms.length) {
          listEl.innerHTML = '<span style="font-size:11.5px;color:var(--tmu);">No free rooms detected for this period. Enter a venue manually below.</span>';
          return;
        }
        listEl.innerHTML = rooms.slice(0, 16).map(function (r) {
          var capTxt = r.capacity ? ' · ' + Number(r.capacity) + ' seats' : '';
          return '<button type="button" class="ctrl-room-chip" data-room="' + esc(r.room) + '">' +
            '<span>' + esc(r.room) + '</span>' +
            '<span style="opacity:0.78;font-weight:500;">' + esc(r.type || 'Room') + esc(capTxt) + '</span>' +
          '</button>';
        }).join('');
        listEl.querySelectorAll('.ctrl-room-chip').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var roomVal = btn.getAttribute('data-room') || '';
            var inp = document.getElementById('move-room-name');
            if (inp) { inp.value = roomVal; inp.focus(); }
            listEl.querySelectorAll('.ctrl-room-chip').forEach(function (b) { b.classList.remove('sel'); });
            btn.classList.add('sel');
          });
        });
      })
      .catch(function (err) {
        if (metaEl) metaEl.textContent = 'Unavailable';
        listEl.innerHTML = '<span style="font-size:11.5px;color:var(--tmu);">Could not load free rooms. Enter venue manually.</span>';
        toast('Could not load free room suggestions.', 'error', err);
      });
  }

  // ── 9. Exam Eligibility & Condonation Desk (GET /api/controller/exam-eligibility) ──
  var _examEligCache = [];
  var _examEligTimer = null;
  function debounceExamEligibility() {
    clearTimeout(_examEligTimer);
    _examEligTimer = setTimeout(loadExamEligibility, 280);
  }

  function loadExamEligibility() {
    var tbody = document.getElementById('exam-elig-tbody');
    if (!tbody) return;
    if (global.CtrlSkeleton && typeof global.CtrlSkeleton.tableRows === 'function') {
      global.CtrlSkeleton.tableRows('exam-elig-tbody', 7, 6);
    }
    var cutoffEl = document.getElementById('elig-cutoff-input');
    var cutoff = (cutoffEl && cutoffEl.value) || ''; // empty: the minimum of each student's regulation
    var band = document.getElementById('elig-band-filter')?.value || 'all';
    var search = (document.getElementById('elig-search-input')?.value || '').trim();
    var qs = ['band=' + encodeURIComponent(band), '_t=' + Date.now()];
    if (cutoff) qs.push('cutoff=' + encodeURIComponent(cutoff));
    if (search) qs.push('search=' + encodeURIComponent(search));

    httpReq('/api/controller/exam-eligibility?' + qs.join('&'))
      .then(function (data) {
        var sum = (data && data.summary) || {};
        if (cutoffEl && data && data.cutoff) cutoffEl.placeholder = data.cutoff;
        var setTxt = function (id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
        setTxt('elig-kpi-eligible', sum.eligibleCount != null ? sum.eligibleCount : '0');
        setTxt('elig-kpi-condonation', sum.condonationCount != null ? sum.condonationCount : '0');
        setTxt('elig-kpi-detained', sum.detainedCount != null ? sum.detainedCount : '0');
        setTxt('elig-kpi-rescue', sum.retroRescueCount != null ? sum.retroRescueCount : '0');

        var rows = (data && data.students) || [];
        _examEligCache = rows;
        if (!rows.length) {
          tbody.innerHTML = '<tr><td colspan="7" class="text-center" style="padding:20px;color:var(--tmu);">No students match this eligibility filter.</td></tr>';
          return;
        }
        tbody.innerHTML = rows.map(function (r) {
          var bandLbl = r.band === 'eligible' ? 'Eligible' : r.band === 'condonation' ? 'Condonation' : 'Detained';
          var retroHtml = r.pendingRetroCount > 0
            ? (r.retroClearsThreshold
                ? '<span class="ctrl-elig-pill rescue">+' + Number(r.pendingRetroPeriods) + 'p &rarr; ' + Number(r.projectedPct) + '% (Rescues)</span>'
                : '<span style="font-size:11.5px;color:var(--tmu);">' + Number(r.pendingRetroCount) + ' pending (~' + Number(r.projectedPct) + '%)</span>')
            : '<span style="color:var(--tdi);">&mdash;</span>';
          var recHtml = r.band === 'eligible'
            ? '<span style="color:var(--gD);font-weight:600;">Cleared</span>'
            : (r.classesNeeded > 0 ? '<strong>' + Number(r.classesNeeded) + '</strong> consecutive classes' : 'Review needed');
          return '<tr data-student="' + esc(r.trackId || r.studentTrackId || '') + '" tabindex="0">' +
            '<td><strong>' + esc(r.name) + '</strong><div style="font-size:11px;color:var(--tmu);">' + esc(r.regNo) + '</div></td>' +
            '<td>' + esc(r.className) + '<div style="font-size:11px;color:var(--tmu);">' + esc(r.deptName) + '</div></td>' +
            '<td>' + Number(r.classesAttended) + ' / ' + Number(r.classesHeld) + '</td>' +
            '<td><strong>' + Number(r.pct) + '%</strong></td>' +
            '<td><span class="ctrl-elig-pill ' + esc(r.band) + '">' + esc(bandLbl) + '</span></td>' +
            '<td>' + retroHtml + '</td>' +
            '<td>' + recHtml + '</td>' +
          '</tr>';
        }).join('');
      })
      .catch(function (err) {
        tbody.innerHTML = '<tr><td colspan="7" class="text-center" style="color:#dc2626;">Could not load exam eligibility data.</td></tr>';
        toast('Could not load exam eligibility report. Try again.', 'error', err);
      });
  }

  function csvSafeCell(v) {
    var s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function exportExamEligibilityCsv() {
    if (!_examEligCache || !_examEligCache.length) {
      toast('Load the Exam Eligibility list before exporting.', 'info');
      return;
    }
    var headers = ['Register No', 'Student Name', 'Class', 'Department', 'Attended', 'Held', 'Current %', 'Band', 'Pending OD/Med Claims', 'Projected %', 'Rescues Eligibility', 'Classes Needed'];
    var lines = [headers.map(csvSafeCell).join(',')];
    _examEligCache.forEach(function (r) {
      lines.push([
        r.regNo, r.name, r.className, r.deptName,
        r.classesAttended, r.classesHeld, r.pct + '%',
        r.band, r.pendingRetroCount, r.projectedPct + '%',
        r.retroClearsThreshold ? 'Yes' : 'No', r.classesNeeded
      ].map(csvSafeCell).join(','));
    });
    var blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'exam-eligibility-report.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('Exam eligibility CSV downloaded.', 'success');
  }

  // ── 10. Read-Only Timetable Commit Gate & MxM Conflict Radar Overview ──
  // ── 11. Command Palette v3 Defaults (Instant Quick Jump & Actions on Ctrl+K) ──
  function renderCommandPaletteDefaults() {
    var container = document.getElementById('global-search-results');
    if (!container) return;
    var sidebarSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"></rect><path d="M9 3v18"></path></svg>';
    var groups = [
      {
        title: 'Quick Jump',
        items: [
          { label: 'Live Classes', sub: 'Monitor running periods and attendance', icon: 'radio', tag: 'Today', action: function () { global.nav('live', 'now'); } },
          { label: 'Management', sub: 'Advisors, class reps, tools and rights', icon: 'check-square', tag: 'Today', action: function () { global.nav('management'); } },
          { label: 'Inbox', sub: 'Pending approvals and requests', icon: 'inbox', tag: 'Today', action: function () { global.nav('inbox'); } },
          { label: 'Attendance Shortage', sub: 'Students below the required threshold', icon: 'alert-triangle', tag: 'Attendance', action: function () { global.nav('attendance', 'shortage'); } },
          { label: 'Exam Eligibility', sub: 'Review eligibility status and export lists', icon: 'check-circle', tag: 'Attendance', action: function () { global.switchReportTab('exam-eligibility'); } },
          { label: 'Staff Directory', sub: 'Faculty workload and leave balances', icon: 'users', tag: 'People', action: function () { global.nav('staff', 'directory'); } },
          { label: 'Activity Log', sub: 'Audit trail and department events', icon: 'history', tag: 'Office', action: function () { global.nav('department', 'activity'); } }
        ]
      },
      {
        title: 'Portals & Actions',
        items: [
          { label: 'Open Timetable Page', sub: 'Schedules, auto-gen, and approvals', icon: 'calendar-days', kbd: '/timetable', action: function () { global.location.href = '/timetable'; } },
          { label: 'Toggle Sidebar', sub: 'Collapse or expand left navigation', svg: sidebarSvg, kbd: 'Alt+S', action: function () { if (global.MusterSidebar && global.MusterSidebar.toggle) global.MusterSidebar.toggle(); } },
          { label: 'Declare Holiday / Half-Day', sub: 'Update the academic calendar', icon: 'sun', tag: 'Action', tone: 'action', can: 'declareHoliday', action: function () { global.openDeclareHoliday(); } }
        ].filter(function (c) {
          return !c.can || !global.CtrlAccess || global.CtrlAccess.can(c.can);
        })
      }
    ];

    var all = [];
    var html = groups.map(function (g) {
      if (!g.items.length) return '';
      var rows = g.items.map(function (c) {
        var idx = all.length;
        all.push(c);
        var icoHtml = c.svg ? c.svg : '<re-icon icon="' + esc(c.icon) + '" size="16"></re-icon>';
        var endHtml = c.kbd
          ? '<span class="search-kbd">' + esc(c.kbd) + '</span>'
          : '<span class="ctrl-cp-tag">' + esc(c.tag || '') + '</span>';
        return '<div class="ctrl-search-item' + (idx === 0 ? ' act' : '') + '" role="option" aria-selected="' + (idx === 0 ? 'true' : 'false') + '" data-cp-idx="' + idx + '">' +
          '<div class="ctrl-search-item-main">' +
            '<span class="ctrl-search-ico' + (c.tone ? ' is-' + c.tone : '') + '">' + icoHtml + '</span>' +
            '<span class="ctrl-search-text">' +
              '<span class="ctrl-search-title">' + esc(c.label) + '</span>' +
              '<span class="ctrl-search-sub">' + esc(c.sub) + '</span>' +
            '</span>' +
          '</div>' +
          '<span class="ctrl-search-end">' + endHtml + '<span class="ctrl-search-enter" aria-hidden="true">&crarr;</span></span>' +
        '</div>';
      }).join('');
      return '<div class="ctrl-cmd-section">' + esc(g.title) + '</div>' + rows;
    }).join('');

    container.innerHTML = html;

    container.querySelectorAll('[data-cp-idx]').forEach(function (el) {
      el.addEventListener('click', function () {
        var idx = Number(el.getAttribute('data-cp-idx'));
        if (typeof global.closeGlobalSearch === 'function') global.closeGlobalSearch();
        if (all[idx]) all[idx].action();
      });
      el.addEventListener('mouseenter', function () {
        container.querySelectorAll('.ctrl-search-item.act').forEach(function (x) {
          x.classList.remove('act');
          x.setAttribute('aria-selected', 'false');
        });
        el.classList.add('act');
        el.setAttribute('aria-selected', 'true');
      });
    });
  }

  // ── 12. Department Health Scorecard (GET /api/controller/department-scorecard) ──
  function selectScorecardDept(deptId) {
    var sel = document.getElementById('global-dept-select');
    if (sel) {
      sel.value = deptId || '';
    }
    if (typeof global.onGlobalDeptChange === 'function') global.onGlobalDeptChange(deptId || '');
    var resetBtn = document.getElementById('dept-scorecard-reset-btn');
    if (resetBtn) resetBtn.style.display = deptId ? '' : 'none';
    document.querySelectorAll('.ctrl-dept-card').forEach(function (card) {
      card.classList.toggle('act', Boolean(deptId) && card.getAttribute('data-dept-id') === String(deptId));
    });
  }

  function loadDepartmentScorecard() {
    var grid = document.getElementById('dept-scorecard-grid');
    if (!grid) return;
    if (global.CtrlSkeleton && typeof global.CtrlSkeleton.list === 'function') {
      global.CtrlSkeleton.cards(grid, 3);
    }
    httpReq('/api/controller/department-scorecard?_t=' + Date.now())
      .then(function (d) {
        var depts = (d && d.departments) || [];
        if (!depts.length) {
          grid.innerHTML = '<div style="font-size:12px;color:var(--tmu);">No departments found in your active scope.</div>';
          return;
        }
        var activeDeptId = (document.getElementById('global-dept-select') && document.getElementById('global-dept-select').value) || '';
        grid.innerHTML = depts.map(function (dep) {
          var isAct = activeDeptId && String(activeDeptId) === String(dep.deptId);
          var attTxt = dep.todayAttendancePct != null ? (dep.todayAttendancePct + '%') : '—';
          var onTimeTxt = dep.onTimeMarkingPct != null ? (dep.onTimeMarkingPct + '%') : '—';
          var pendColor = dep.pendingApprovals > 0 ? '#b45309' : 'var(--gD)';
          var defColor = dep.defaulterCount > 0 ? '#dc2626' : 'var(--gD)';
          return '<button type="button" class="ctrl-dept-card' + (isAct ? ' act' : '') + '" data-dept-id="' + esc(dep.deptId) + '">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">' +
              '<strong style="font-size:14px;color:var(--gD);">' + esc(dep.deptCode) + '</strong>' +
              '<span style="font-size:11px;color:var(--tmu);">' + Number(dep.sessionsToday) + ' classes today</span>' +
            '</div>' +
            '<div style="font-size:11.5px;color:var(--tmu);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(dep.deptName) + '</div>' +
            '<div class="ctrl-dept-metrics">' +
              '<div class="ctrl-dept-m"><div class="v">' + esc(attTxt) + '</div><div class="l">Attend</div>' + (dep.todayAttendancePct != null ? global.CtrlGraph.meter(dep.todayAttendancePct, 100, global.CtrlGraph.pctTone(dep.todayAttendancePct, d.threshold)) : '') + '</div>' +
              '<div class="ctrl-dept-m"><div class="v">' + esc(onTimeTxt) + '</div><div class="l">On-Time</div>' + (dep.onTimeMarkingPct != null ? global.CtrlGraph.meter(dep.onTimeMarkingPct, 100, global.CtrlGraph.pctTone(dep.onTimeMarkingPct, 90)) : '') + '</div>' +
              '<div class="ctrl-dept-m"><div class="v" style="color:' + pendColor + ';">' + Number(dep.pendingApprovals) + '</div><div class="l">Pending</div></div>' +
            '</div>' +
            '<div style="display:flex;justify-content:space-between;margin-top:8px;font-size:11px;color:var(--tmu);">' +
              '<span>Uncovered: <strong>' + Number(dep.uncoveredSubs) + '</strong></span>' +
              '<span>Defaulters: <strong style="color:' + defColor + ';">' + Number(dep.defaulterCount) + '</strong></span>' +
            '</div>' +
          '</button>';
        }).join('');

        grid.querySelectorAll('.ctrl-dept-card').forEach(function (card) {
          card.addEventListener('click', function () {
            var id = card.getAttribute('data-dept-id') || '';
            var cur = (document.getElementById('global-dept-select') && document.getElementById('global-dept-select').value) || '';
            selectScorecardDept(cur === id ? '' : id);
          });
        });
      })
      .catch(function (err) {
        grid.innerHTML = '<div style="font-size:12px;color:var(--tmu);">Department scorecard temporarily unavailable.</div>';
        toast('Could not load department health scorecard.', 'error', err);
      });
  }

  // ── 13. Authority & Delegation Overview (GET /api/controller/delegation-overview) ──
  function loadDelegationOverview() {
    var listEl = document.getElementById('deleg-ov-list');
    if (!listEl) return;
    if (global.CtrlSkeleton && typeof global.CtrlSkeleton.list === 'function') {
      global.CtrlSkeleton.list(listEl, 2);
    }
    httpReq('/api/controller/delegation-overview?_t=' + Date.now() + (global.selectedDeptFilter ? '&deptId=' + encodeURIComponent(global.selectedDeptFilter) : ''))
      .then(function (d) {
        var setTxt = function (id, val) { var el = document.getElementById(id); if (el) el.textContent = val; };
        setTxt('deleg-ov-active', d.activeDelegationsCount != null ? d.activeDelegationsCount : '0');
        setTxt('deleg-ov-expiring', d.expiringSoonCount != null ? d.expiringSoonCount : '0');
        setTxt('deleg-ov-access', d.pendingAccessCount != null ? d.pendingAccessCount : '0');
        setTxt('deleg-ov-holders', d.responsibilityHoldersCount != null ? d.responsibilityHoldersCount : '0');

        var delegs = d.delegations || [];
        var access = d.pendingAccess || [];
        if (!delegs.length && !access.length) {
          listEl.innerHTML = '<div style="font-size:12px;color:var(--tmu);">No active Acting HOD/Advisor delegations or pending permission escalations.</div>';
          return;
        }
        var html = '';
        delegs.slice(0, 6).forEach(function (item) {
          var roleLbl = item.role === 'hod' ? 'Acting HOD' : 'Acting Advisor';
          var badge = item.expiringSoon
            ? '<span class="ctrl-elig-pill condonation">Expires ' + esc(item.to) + '</span>'
            : '<span class="ctrl-elig-pill eligible">' + esc(item.from) + ' &rarr; ' + esc(item.to) + '</span>';
          html += '<div class="ctrl-tt-commit-row">' +
            '<div><strong>' + esc(item.holderName) + '</strong> &middot; ' + esc(roleLbl) + ' (' + esc(item.key) + ')' +
              '<div style="font-size:11px;color:var(--tmu);">Status: ' + esc(item.status) + (item.holderDept ? ' &middot; ' + esc(item.holderDept) : '') + '</div>' +
            '</div>' +
            '<div>' + badge + '</div>' +
          '</div>';
        });
        access.slice(0, 4).forEach(function (acc) {
          html += '<div class="ctrl-tt-commit-row">' +
            '<div><strong>' + esc(acc.teacherName) + '</strong> &middot; Access Request (' + esc(acc.requestId) + ')' +
              '<div style="font-size:11px;color:var(--tmu);">Requested: ' + esc((acc.pages || []).join(', ') || (acc.grantCount + ' grant(s)')) + '</div>' +
            '</div>' +
            '<div><span class="ctrl-elig-pill rescue">Pending Approval</span></div>' +
          '</div>';
        });
        listEl.innerHTML = html;
      })
      .catch(function (err) {
        listEl.innerHTML = '<div style="font-size:12px;color:var(--tmu);">Delegation overview temporarily unavailable.</div>';
        toast('Could not load authority & delegation overview.', 'error', err);
      });
  }

  // ── 14. Teacher Management Tab (Workload & Remaining Leaves Editor) ──
  var _teacherMgmtCache = [];
  function loadStaffDirectory() {
    var tbody = document.getElementById('faculty-tbody');
    if (!tbody) return Promise.resolve();
    if (global.CtrlSkeleton) global.CtrlSkeleton.tableRows('faculty-tbody', 6, 9);
    var qs = '?_t=' + Date.now() + (global.selectedDeptFilter ? '&deptId=' + encodeURIComponent(global.selectedDeptFilter) : '');
    return Promise.all([httpReq('/api/controller/faculty' + qs), httpReq('/api/controller/staff/management' + qs)])
      .then(function (res) {
        var limits = {};
        ((res[1] && res[1].staff) || []).forEach(function (t) { limits[t.trackId] = t; });
        _teacherMgmtCache = (Array.isArray(res[0]) ? res[0] : []).map(function (t) { return Object.assign({}, t, limits[t.trackId]); });
        renderStaffDirectory();
      })
      .catch(function (err) {
        tbody.innerHTML = '<tr><td colspan="9" class="text-center">Couldn’t load the staff list. Refresh to try again.</td></tr>';
        toast('Couldn’t load the staff list.', 'error', err);
      });
  }

  function staffLimits(t) {
    var own = t.workloadOverride || {};
    var week = t.weekLimits || {};
    var pick = function (a, b) { return a != null ? a : b; };
    return { min: pick(own.minPerWeek, week.min), max: pick(own.maxPerWeek, week.max), day: pick(own.maxPerDay, (t.policyWorkload || {}).maxPerDay) };
  }

  // "16 of 24 hours", marked when outside the teacher's weekly limits.
  function staffWorkload(t) {
    if (t.weeklyHours == null) return { text: '—', note: '', tone: '' };
    var lim = staffLimits(t);
    var hours = Number(t.weeklyHours);
    if (!(Number(lim.max) > 0)) return { text: hours + ' hours', note: 'No policy', tone: '' };
    var over = hours > Number(lim.max);
    var under = hours < Number(lim.min);
    return { text: hours + ' of ' + Number(lim.max) + ' hours', note: over ? 'Over the limit' : under ? 'Below ' + Number(lim.min) + ' hours' : '', tone: over ? 'is-bad' : under ? 'is-low' : '' };
  }

  function staffRoles(t) {
    return [t.isPrincipal && 'Principal', t.isHod && 'HOD', t.isTimeTableCoordinator && 'Timetable coordinator', t.isAdmin && 'Admin'].filter(Boolean);
  }

  function renderStaffDirectory() {
    var tbody = document.getElementById('faculty-tbody');
    var q = (document.getElementById('faculty-search-input')?.value || '').toLowerCase().trim();
    var rows = _teacherMgmtCache.filter(function (t) {
      return !q || [t.fullName, t.employeeNo, t.designation, t.deptCode, t.department].some(function (v) { return String(v || '').toLowerCase().indexOf(q) !== -1; });
    });
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="text-center">' + (q ? 'Nobody matches that search.' : 'No staff in this department yet.') + '</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map(function (t) {
      var load = staffWorkload(t);
      var lb = t.leaveBalance || {};
      var days = function (n) { return has && n != null ? Number(n) + (Number(n) === 1 ? ' day' : ' days') : '—'; };
      var has = Boolean(t.leaveBalance);
      return '<tr>' +
        '<td><button type="button" class="cx-link" data-staff-open="' + esc(t.trackId) + '">' + esc(t.fullName || '—') + '</button><span class="cx-note">' + esc([t.designation, (t.deptCode && t.deptCode !== '—') ? t.deptCode : t.department].filter(Boolean).join(', ')) + '</span></td>' +
        '<td>' + (esc(staffRoles(t).join(', ')) || '—') + '</td>' +
        '<td>' + (t.todayMarkingStatus === 'Marked' ? 'Marked ' + Number(t.todayPeriodsMarked) : 'Nothing marked') + '</td>' +
        '<td>' + load.text + (t.hasWorkloadOverride ? ' <span class="cx-tag">Own limit</span>' : '') + (t.weeklyHours == null ? '' : global.CtrlGraph.meter(t.weeklyHours, staffLimits(t).max, load.tone ? load.tone.slice(3) : 'ok')) + (load.note ? '<span class="cx-note ' + load.tone + '">' + load.note + '</span>' : '') + '</td>' +
        '<td>' + days(lb.annualLeaveQuota) + '</td>' +
        '<td>' + days(lb.takenDays) + (lb.waitingDays ? '<span class="cx-note">' + Number(lb.waitingDays) + ' waiting</span>' : '') + '</td>' +
        '<td><strong>' + days(lb.remainingLeaves) + '</strong>' + (t.hasLeaveOverride ? ' <span class="cx-tag">Edited</span>' : '') + (has ? global.CtrlGraph.meter(lb.remainingLeaves, lb.annualLeaveQuota, 'ok') : '') + '</td>' +
        '<td>' + (has ? [lb.casualLeave, lb.medicalLeave, lb.earnedLeave].map(function (n) { return Number(n || 0); }).join(' / ') : '—') + '</td>' +
        '<td class="cx-row-act">' + (has && global.CtrlAccess.can('editStaffLimits') ? '<button type="button" class="btn btn-sec btn-sm" data-staff-edit="' + esc(t.trackId) + '">Edit limits</button>' : '') + '</td>' +
      '</tr>';
    }).join('');
  }

  function staffMember(trackId) { return _teacherMgmtCache.find(function (t) { return String(t.trackId) === String(trackId); }) || null; }

  function openTeacherMgmtModal(trackId) {
    var t = _teacherMgmtCache.find(function (x) { return String(x.trackId) === String(trackId); });
    if (!t) return;
    var setVal = function (id, v) { var el = document.getElementById(id); if (el) el.value = (v != null && v !== '') ? String(v) : ''; };
    setVal('tm-edit-trackId', t.trackId);
    var sub = document.getElementById('tm-edit-sub');
    if (sub) sub.textContent = t.fullName + ' (' + (t.deptCode || t.department || 'Dept') + ' · ' + (t.designation || 'Faculty') + ')';

    var wl = t.workloadOverride || {};
    var pol = t.policyWorkload || {};
    setVal('tm-min-wk', wl.minPerWeek);
    setVal('tm-max-wk', wl.maxPerWeek);
    setVal('tm-max-day', wl.maxPerDay);
    setVal('tm-max-row', wl.maxInRow);

    var setField = function (id, overrideVal, autoVal) {
      var el = document.getElementById(id);
      if (!el) return;
      el.value = (overrideVal != null && overrideVal !== '') ? String(overrideVal) : '';
      el.placeholder = (autoVal != null && autoVal !== '') ? ('Auto: ' + autoVal) : 'Auto';
    };

    var lbOv = t.leaveBalanceOverride || {};
    var lb = t.leaveBalance || {};
    setField('tm-rem-total', lbOv.remainingLeaves, lb.remainingLeaves);
    setField('tm-rem-cl', lbOv.casualLeave, lb.casualLeave);
    setField('tm-rem-ml', lbOv.medicalLeave, lb.medicalLeave);
    setField('tm-rem-el', lbOv.earnedLeave, lb.earnedLeave);

    var hint = document.getElementById('tm-policy-hint');
    if (hint) {
      hint.textContent = 'Dept policy defaults: ' + pol.minPerWeek + '–' + pol.maxPerWeek + ' periods/wk, max ' + pol.maxPerDay + '/day, annual quota ' + (lb.annualLeaveQuota || 15) + 'd.';
    }

    if (typeof global.openModal === 'function') global.openModal('m-edit-teacher-mgmt');
    else {
      var m = document.getElementById('m-edit-teacher-mgmt');
      if (m) { openModal(m); }
    }
  }

  function resetTeacherMgmtDefaults() {
    var trackId = (document.getElementById('tm-edit-trackId')?.value || '').trim();
    var t = trackId ? staffMember(trackId) : null;
    var pol = (t && t.policyWorkload) || {};
    var lb = (t && t.leaveBalance) || {};
    var setVal = function (id, v) {
      var el = document.getElementById(id);
      if (el) el.value = (v != null && v !== '') ? String(v) : '';
    };
    setVal('tm-min-wk', pol.minPerWeek);
    setVal('tm-max-wk', pol.maxPerWeek);
    setVal('tm-max-day', pol.maxPerDay);
    setVal('tm-max-row', pol.maxInRow);
    setVal('tm-rem-total', lb.annualLeaveQuota != null ? lb.annualLeaveQuota : lb.remainingLeaves);
    setVal('tm-rem-cl', lb.casualLeave);
    setVal('tm-rem-ml', lb.medicalLeave);
    setVal('tm-rem-el', lb.earnedLeave);
    toast('Policy defaults loaded. Click Save Changes to apply.', 'info');
  }

  function parseOptNum(id) {
    var el = document.getElementById(id);
    if (!el) return null;
    var raw = String(el.value || '').trim();
    if (raw === '') return null;
    var n = Number(raw);
    return isNaN(n) ? null : n;
  }

  function saveTeacherMgmtModal(btn) {
    var trackId = (document.getElementById('tm-edit-trackId')?.value || '').trim();
    if (!trackId) return;
    var minW = parseOptNum('tm-min-wk');
    var maxW = parseOptNum('tm-max-wk');
    if (minW != null && maxW != null && minW > maxW) {
      toast('Min weekly workload cannot exceed Max weekly workload.', 'error');
      return;
    }
    var payload = {
      workloadOverride: {
        minPerWeek: minW,
        maxPerWeek: maxW,
        maxPerDay: parseOptNum('tm-max-day'),
        maxInRow: parseOptNum('tm-max-row')
      },
      leaveBalanceOverride: {
        remainingLeaves: parseOptNum('tm-rem-total'),
        casualLeave: parseOptNum('tm-rem-cl'),
        medicalLeave: parseOptNum('tm-rem-ml'),
        earnedLeave: parseOptNum('tm-rem-el')
      }
    };

    var run = function () {
      return httpReq('/api/controller/staff/' + encodeURIComponent(trackId) + '/management', {
        method: 'PATCH',
        body: payload
      }).then(function (res) {
        toast((res && res.message) || 'Faculty workload and leave balance updated.', 'success');
        if (typeof global.closeModal === 'function') global.closeModal('m-edit-teacher-mgmt');
        loadStaffDirectory();
      });
    };

    (btn && typeof global.withBtn === 'function'
      ? global.withBtn(btn, { busy: 'Saving…', done: 'Saved' }, run)
      : run()
    ).catch(function (err) {
      toast('Could not save changes. Please verify values and try again.', 'error', err);
    });
  }

  function boot() {
    installAlertsDigestHook();
    initPortalsFold();
    mirrorControllerNotifBadge();
    syncControllerPortalShortcuts();
    setTimeout(syncControllerPortalShortcuts, 900);
    setTimeout(syncControllerPortalShortcuts, 2400);
  }

  global.syncControllerPortalShortcuts = syncControllerPortalShortcuts;
  global.snoozeAlert = snoozeAlert;
  global.bulkAlertAction = bulkAlertAction;
  global.loadPrincipalAlertDigest = loadPrincipalAlertDigest;
  global.loadWeeklyReport = loadWeeklyReport;
  global.loadSubjectsReport = loadSubjectsReport;
  global.loadFreeRoomsForModal = loadFreeRoomsForModal;
  global.loadExamEligibility = loadExamEligibility;
  global.debounceExamEligibility = debounceExamEligibility;
  global.exportExamEligibilityCsv = exportExamEligibilityCsv;
  global.renderCommandPaletteDefaults = renderCommandPaletteDefaults;
  global.loadDepartmentScorecard = loadDepartmentScorecard;
  global.selectScorecardDept = selectScorecardDept;
  global.loadDelegationOverview = loadDelegationOverview;
  global.loadStaffDirectory = loadStaffDirectory;
  global.renderStaffDirectory = renderStaffDirectory;
  global.staffMember = staffMember;
  global.staffLimits = staffLimits;
  global.staffWorkload = staffWorkload;
  global.staffRoles = staffRoles;
  global.openTeacherMgmtModal = openTeacherMgmtModal;
  global.resetTeacherMgmtDefaults = resetTeacherMgmtDefaults;
  global.saveTeacherMgmtModal = saveTeacherMgmtModal;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
