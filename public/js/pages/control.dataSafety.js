/**
 * public/js/pages/control.dataSafety.js
 * Control Panel > Data & Safety Hub (Overview, Backups, Recover, Export, Clean up).
 * Vanilla ES6+ script (no framework, no build step).
 */
(function (window, document) {
  'use strict';

  var S = {
    activeTab: 'overview',
    overview: null,
    schedule: null,
    backupRecords: [],
    backupFilter: 'all',
    backupJobId: null,
    backupPollTimer: null,
    recoverMode: 'deleted',
    recycleItems: [],
    recycleStats: null,
    recycleSelectedId: null,
    recyclePreview: null,
    recycleCategory: 'all',
    recycleShow: 'all',
    recycleSearch: '',
    recycleSort: 'expiring',
    recycleChecked: new Set(),
    restore: {
      step: 1,
      backups: null,
      history: null,
      selectedId: null,
      file: null,
      upOpen: false,
      key: '',
      session: null,
      sessionId: null,
      cols: {},
      sel: null,
      diff: null,
      plan: null,
      dryShown: false,
      safety: { maintenance: true, notify: true },
      typed: '',
      run: null,
      pollTimer: null,
      err: ''
    },
    exportOverview: null,
    exportFormats: { students: 'xlsx', teachers: 'xlsx', attendance: 'xlsx', all: 'xlsx' },
    confirm: {
      action: null,
      scope: 'semester',
      from: '',
      to: '',
      collections: new Set(['departments', 'students', 'teachers', 'classes', 'subjects']),
      impact: null,
      holdTimer: null,
      holdStart: 0
    }
  };

  function el(id) { return document.getElementById(id); }
  function esc(v) { return typeof window.escapeHtml === 'function' ? window.escapeHtml(v === null || v === undefined ? '' : String(v)) : String(v || ''); }
  function say(msg, type) { if (typeof window.dbToast === 'function') window.dbToast(msg, type || 'info'); }
  function tok() { return sessionStorage.getItem('eams_token') || window.TOKEN || ''; }
  function isSudo() { return typeof window.isSudoAdmin === 'function' && window.isSudoAdmin(window.currentUser || (typeof window.getUser === 'function' ? window.getUser() : null)); }

  function req(method, url, body) {
    var opts = {
      method: method,
      headers: { Authorization: 'Bearer ' + tok() }
    };
    if (body !== undefined && body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return window.confirmFetch(url, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || d.error) {
          var err = new Error(d.error || d.message || ('Request failed (' + r.status + ')'));
          err.status = r.status;
          err.payload = d;
          throw err;
        }
        return d;
      });
    });
  }

  function fmtWhen(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  }

  function fmtDateShort(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  }

  function fmtAgo(iso) {
    if (!iso) return 'Never';
    var ms = Date.now() - new Date(iso).getTime();
    if (isNaN(ms) || ms < 0) return 'Just now';
    var mins = Math.floor(ms / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return mins + ' min ago';
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + ' h ago';
    var days = Math.floor(hrs / 24);
    return days + ' day' + (days === 1 ? '' : 's') + ' ago';
  }

  function fmtDuration(ms) {
    var sec = Math.max(1, Math.round((Number(ms) || 0) / 1000));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ' m ' + String(s).padStart(2, '0') + ' s';
  }

  var SINGULAR_COLS = {
    classes: 'Class',
    batches: 'Batch',
    students: 'Student',
    teachers: 'Teacher',
    subjects: 'Subject',
    departments: 'Department',
    grievances: 'Grievance',
    notifications: 'Notification',
    exams: 'Exam',
    timetables: 'Timetable',
    leaverequests: 'Leave Request',
    odrequests: 'OD Request'
  };

  function singularCol(name) {
    var raw = String(name || 'item').trim();
    var mapped = SINGULAR_COLS[raw.toLowerCase()];
    if (mapped) return mapped;
    return raw.replace(/ies$/i, 'y').replace(/(xes|ses|ches|shes)$/i, function (m) { return m.slice(0, -2); }).replace(/s$/i, '');
  }

  var HEADER_COPY = {
    overview: { title: 'Data & Safety', sub: 'Protect, recover, export and clean up, in one place', mode: 'backup' },
    backups: { title: 'Backups', sub: 'Full encrypted snapshots, uploaded to Google Drive', mode: 'backup' },
    recover: { title: 'Recover', sub: 'Deleted items stay for 10 days. Backups go back further.', mode: 'recover' },
    export: { title: 'Export', sub: 'Download data as a protected file', mode: 'none' },
    cleanup: { title: 'Clean up', sub: 'Delete safely, in three levels of risk', mode: 'none' }
  };

  function updateHeader(tab) {
    var cfg = HEADER_COPY[tab] || HEADER_COPY.overview;
    var t = el('ds-title');
    var s = el('ds-sub');
    var acts = el('ds-head-actions');
    if (t) t.textContent = cfg.title;
    if (s) s.textContent = cfg.sub;
    if (!acts) return;
    if (cfg.mode === 'backup') {
      acts.innerHTML =
        '<button type="button" class="ds-btn lt" id="ds-hdr-restore-btn">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5M4 4v4.5h4.5M12 8v4.5l3 2"/></svg>' +
        '<span>Restore</span></button>' +
        '<button type="button" class="ds-btn pri" id="ds-hdr-backup-btn">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z"/></svg>' +
        '<span>Back up now</span></button>';
      el('ds-hdr-restore-btn').addEventListener('click', function () {
        (window.dsLoadTab || dsLoadTab)('recover', { mode: 'backup' });
      });
      el('ds-hdr-backup-btn').addEventListener('click', function () {
        dsStartBackup(this);
      });
    } else if (cfg.mode === 'recover') {
      var hasBin = S.recycleItems.length > 0 && S.recoverMode === 'deleted';
      acts.innerHTML =
        '<button type="button" class="ds-btn lt" id="ds-hdr-rec-refresh">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5"/></svg>' +
        '<span>Refresh</span></button>' +
        (hasBin ? '<button type="button" class="ds-btn pri" id="ds-hdr-rec-all"><span>Restore all</span></button>' : '') +
        (hasBin ? '<button type="button" class="ds-btn dgl" id="ds-hdr-rec-empty"><span>Empty bin</span></button>' : '');
      el('ds-hdr-rec-refresh').addEventListener('click', function () {
        if (S.recoverMode === 'backup') loadRestoreBackups();
        else loadRecycleBinPage();
      });
      if (el('ds-hdr-rec-all')) el('ds-hdr-rec-all').addEventListener('click', confirmRestoreAll);
      if (el('ds-hdr-rec-empty')) el('ds-hdr-rec-empty').addEventListener('click', confirmEmptyRecycleBin);
    } else {
      acts.innerHTML = '';
    }
  }

  function updateDsTabIndicator(animate) {
    var switcher = el('ds-subtab-bar');
    var ind = el('ds-subtab-ind');
    if (!switcher || !ind) return;
    var actBtn = switcher.querySelector('.exec-tab-btn.act') || switcher.querySelector('.exec-tab-btn.on');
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

  function dsLoadTab(tab, opts) {
    var valid = ['overview', 'backups', 'recover', 'export', 'cleanup'];
    if (valid.indexOf(tab) === -1) tab = 'overview';
    S.activeTab = tab;

    document.querySelectorAll('#ds-subtab-bar [data-ds-tab]').forEach(function (b) {
      var on = b.getAttribute('data-ds-tab') === tab;
      b.classList.toggle('act', on);
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('#pg-data-safety .ds-panel').forEach(function (p) {
      p.classList.toggle('act', p.id === 'ds-panel-' + tab);
    });

    updateDsTabIndicator(true);
    requestAnimationFrame(function () {
      updateDsTabIndicator(true);
    });

    updateHeader(tab);

    if (tab === 'overview') loadOverviewTab();
    else if (tab === 'backups') loadBackupsTab();
    else if (tab === 'recover') {
      var targetMode = (opts && opts.mode) ? opts.mode : S.recoverMode;
      setRecoverMode(targetMode, opts);
    } else if (tab === 'export') loadExportTab();
    else if (tab === 'cleanup') loadCleanupTab();
  }

  // ── TAB 1: OVERVIEW ──
  function overviewSkeletonHtml() {
    var rows = [
      [48, 68],
      [56, 62],
      [44, 72],
      [52, 58],
      [40, 64]
    ];
    return '<div class="ds-ov-skel-list" aria-hidden="true">' + rows.map(function (w) {
      return '<div class="ds-ov-chk-row ds-ov-skel-row">' +
        '<span class="ds-ov-skel ds-ov-skel-dot"></span>' +
        '<div class="ds-ov-skel-copy">' +
          '<span class="ds-ov-skel" style="width:' + w[0] + '%;height:13px;"></span>' +
          '<span class="ds-ov-skel" style="width:' + w[1] + '%;height:10px;"></span>' +
        '</div>' +
      '</div>';
    }).join('') + '</div>';
  }

  function setOverviewLoading(loading) {
    var hero = el('ds-ov-hero');
    var checksEl = el('ds-ov-checks');
    if (hero) hero.classList.toggle('is-loading', Boolean(loading));
    if (checksEl) {
      if (loading) {
        checksEl.setAttribute('aria-busy', 'true');
        checksEl.setAttribute('aria-label', 'Loading safety checklist');
        checksEl.innerHTML = overviewSkeletonHtml();
      } else {
        checksEl.removeAttribute('aria-busy');
        checksEl.removeAttribute('aria-label');
      }
    }
  }

  function loadOverviewTab() {
    setOverviewLoading(true);
    req('GET', '/api/system/data-safety/overview').then(function (res) {
      var d = res.data || {};
      S.overview = d;
      renderOverview(d);
    }).catch(function () {
      setOverviewLoading(false);
      var box = el('ds-ov-checks');
      if (box) box.innerHTML = '<div style="color:#fecaca;font-size:13px;padding:16px 0;">Unable to load Data &amp; Safety overview right now. Please try again.</div>';
    });
  }

  function renderOverview(d) {
    setOverviewLoading(false);
    var score = Number(d.score || 0);
    var total = Number(d.totalChecks || 5);
    var circ = 314.16;
    var dash = ((score / Math.max(1, total)) * circ).toFixed(1);
    var ring = el('ds-ov-ring');
    var scEl = el('ds-ov-score');
    var head = el('ds-ov-headline');
    var sub = el('ds-ov-subline');
    if (ring) ring.setAttribute('stroke-dasharray', dash + ' ' + circ);
    if (scEl) scEl.textContent = score + '/' + total;
    // BUG-023: Never call data "protected" when there is no recent good backup
    var recentCheck = (d.checks || []).find(function (c) { return c.key === 'recentBackup'; });
    var recentOk = !recentCheck || Boolean(recentCheck.ok);
    if (head) {
      head.textContent = !recentOk
        ? 'Backup overdue'
        : (score === total ? 'Your data is protected' : (score >= 3 ? 'Mostly protected' : 'Needs attention'));
    }
    var failed = (d.checks || []).filter(function (c) { return !c.ok; });
    if (sub) {
      sub.textContent = failed.length === 0
        ? 'All ' + total + ' safety checks passed.'
        : (failed.length === 1 ? 'One thing to fix: ' + failed[0].title.toLowerCase() + '.' : failed.length + ' checks need attention.');
    }

    var checksEl = el('ds-ov-checks');
    if (checksEl) {
      checksEl.innerHTML = (d.checks || []).map(function (c) {
        var iconHtml = c.ok
          ? '<span class="ds-chk-circle ok"><svg width="13" height="13" viewBox="0 0 24 24" style="stroke-width:3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>'
          : '<span class="ds-chk-circle warn"><svg width="13" height="13" viewBox="0 0 24 24" style="stroke-width:3"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2v.1"/></svg></span>';
        var ctaHtml = (!c.ok && c.key === 'restoreTest')
          ? '<button type="button" class="ds-btn sm" data-ov-rtest="1" style="background:#f5c04a;color:#3b2a05;">Run test</button>'
          : '';
        return '<div class="ds-ov-chk-row">' + iconHtml +
          '<div style="flex:1;line-height:1.4;"><b>' + escapeHtml(c.title) + '</b><div class="ds-ov-chk-sub">' + escapeHtml(c.detail || '') + '</div></div>' +
          ctaHtml + '</div>';
      }).join('');
      var rtestBtn = checksEl.querySelector('[data-ov-rtest]');
      if (rtestBtn) rtestBtn.addEventListener('click', function () { triggerRestoreTest('latest'); });
    }

    renderTimeline(d.timeline || {});

    var sum = d.summary || {};
    var bk = sum.backups || {};
    var rec = sum.recover || {};
    var exp = sum.export || {};
    if (el('ds-sum-bk-val')) el('ds-sum-bk-val').textContent = bk.lastAt ? fmtAgo(bk.lastAt) : 'No backups';
    if (el('ds-sum-bk-sub')) el('ds-sum-bk-sub').textContent = (bk.count || 0) + ' stored' + (bk.lastSizeMB ? ' · ' + bk.lastSizeMB + ' MB' : '');
    var binCount = Number(rec.count || 0);
    if (el('ds-sum-rec-val')) el('ds-sum-rec-val').textContent = binCount + ' item' + (binCount === 1 ? '' : 's');
    if (el('ds-sum-rec-sub')) {
      if (binCount === 0) el('ds-sum-rec-sub').textContent = 'Recycle bin is empty';
      else if (rec.nextExpiryAt) {
        var days = Math.max(0, Math.ceil((new Date(rec.nextExpiryAt).getTime() - Date.now()) / 86400000));
        el('ds-sum-rec-sub').textContent = 'Expires in ' + days + ' day' + (days === 1 ? '' : 's');
      }
    }
    if (el('ds-sum-exp-val')) el('ds-sum-exp-val').textContent = exp.lastAt ? fmtAgo(exp.lastAt) : 'None yet';
    if (el('ds-sum-exp-sub')) el('ds-sum-exp-sub').textContent = exp.lastAt ? (String(exp.dataset || 'Data') + (exp.rows !== null ? ', ' + Number(exp.rows).toLocaleString('en-IN') + ' rows' : '')) : 'Protected JSON or CSV';

    updateRecycleBadges(binCount);

    var actEl = el('ds-ov-activity');
    if (actEl) {
      var list = (d.recentActivity || []).slice(0, 5);
      if (!list.length) {
        actEl.innerHTML = '<div style="padding:18px 0;font-size:13px;color:var(--ds-mut);">No recent Data &amp; Safety activity.</div>';
      } else {
        var dotColor = function (st) {
          if (st === 'backup' || st === 'restore-test') return '#43a047';
          if (st === 'export') return '#3b82f6';
          if (st === 'danger' || st === 'cleanup' || st === 'recycle-permanent-delete' || st === 'recycle-empty') return '#c62828';
          return '#e0a21b';
        };
        actEl.innerHTML = list.map(function (a) {
          return '<div class="ds-act-row" title="' + escapeHtml(a.details || a.userName || '') + '">' +
            '<span class="ds-act-dot" style="background:' + dotColor(a.subType) + ';"></span>' +
            '<div style="flex:1;line-height:1.4;min-width:0;">' +
            '<b style="font-weight:600;font-size:13.5px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(a.action || '') + '</b>' +
            '<div style="font-size:12px;color:var(--ds-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(a.details || a.userName || '') + '</div>' +
            '</div>' +
            '<span style="font-size:12px;color:var(--ds-mut);white-space:nowrap;">' + escapeHtml(fmtAgo(a.time)) + '</span>' +
            '</div>';
        }).join('');
      }
    }
  }

  function renderTimeline(tl) {
    var host = el('ds-ov-timeline');
    if (!host) return;
    var daysBack = 11;
    var daysAhead = 7;
    var totalSlots = daysBack + 1 + daysAhead; // 19 slots
    var todayMid = new Date();
    todayMid.setHours(0, 0, 0, 0);
    var dayKey = function (dt) {
      var d = new Date(dt);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };

    var backupsByDay = {};
    (tl.backups || []).forEach(function (b) {
      var k = dayKey(b.createdAt);
      if (!backupsByDay[k]) backupsByDay[k] = [];
      backupsByDay[k].push(b);
    });
    var delByDay = {};
    (tl.binItems || []).forEach(function (it) {
      var k = dayKey(it.createdAt);
      if (!delByDay[k]) delByDay[k] = [];
      delByDay[k].push(it);
    });

    var slotPct = function (idx) {
      return (2.63 + (idx / (totalSlots - 1)) * 94.74).toFixed(2) + '%';
    };

    var html = '';
    var binItems = tl.binItems || [];
    if (binItems.length) {
      var earliestMs = Math.min.apply(null, binItems.map(function (it) { return new Date(it.createdAt).getTime(); }));
      var latestExpMs = Math.max.apply(null, binItems.map(function (it) { return it.expiresAt ? new Date(it.expiresAt).getTime() : (Date.now() + 10 * 86400000); }));
      var startOff = Math.max(0, Math.min(totalSlots - 2, Math.floor((earliestMs - todayMid.getTime()) / 86400000) + daysBack));
      var endOff = Math.max(startOff + 1, Math.min(totalSlots - 1, Math.ceil((latestExpMs - todayMid.getTime()) / 86400000) + daysBack));
      var leftP = 2.63 + (startOff / (totalSlots - 1)) * 94.74;
      var widthP = Math.max(12, ((endOff - startOff) / (totalSlots - 1)) * 94.74);
      var firstItem = binItems[0];
      html += '<div class="ds-tl-bar" style="left:' + leftP.toFixed(2) + '%;width:' + widthP.toFixed(2) + '%;">Recycle bin keeps ' +
        binItems.length + ' item' + (binItems.length === 1 ? '' : 's') + ' until ' + escapeHtml(fmtDateShort(firstItem.expiresAt || latestExpMs)) + '</div>';
    }

    html += '<div style="position:absolute;left:0;right:0;top:58px;height:2px;background:#dbe5da;"></div>';

    var lastMonth = '';
    for (var i = 0; i < totalSlots; i++) {
      var d = new Date(todayMid.getTime() + (i - daysBack) * 86400000);
      var k = dayKey(d);
      var left = slotPct(i);
      var isToday = i === daysBack;
      var isTomorrow = i === daysBack + 1;
      var list = backupsByDay[k] || [];
      if (list.length) {
        var hasFail = list.some(function (b) { return b.status === 'failed'; });
        var hasOk = list.some(function (b) { return b.status !== 'failed'; });
        if (hasOk) {
          html += '<span title="Backup on ' + escapeHtml(fmtDateShort(d)) + '" style="position:absolute;left:' + left + ';top:48px;width:22px;height:22px;margin-left:-11px;">' +
            '<span class="ds-chk-circle ok"><svg width="13" height="13" viewBox="0 0 24 24" style="stroke-width:3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span></span>';
        } else if (hasFail) {
          html += '<span title="Failed backup on ' + escapeHtml(fmtDateShort(d)) + '" style="position:absolute;left:' + left + ';top:48px;width:22px;height:22px;margin-left:-11px;">' +
            '<span class="ds-chk-circle fail"><svg width="13" height="13" viewBox="0 0 24 24" style="stroke-width:3"><path d="M6 6l12 12M18 6L6 18"/></svg></span></span>';
        }
      } else if (isTomorrow) {
        html += '<span title="Next scheduled backup" style="position:absolute;left:' + left + ';top:49px;width:20px;height:20px;margin-left:-10px;border-radius:50%;border:2px dashed #43a047;background:#fff;"></span>';
      }

      if (delByDay[k] && delByDay[k].length) {
        html += '<span title="' + escapeHtml(delByDay[k].length + ' deleted item(s)') + '" style="position:absolute;left:' + left + ';top:80px;margin-left:-6px;width:12px;height:12px;border-radius:50%;background:#c62828;"></span>';
      }

      if (isToday) {
        html += '<div style="position:absolute;left:' + left + ';top:34px;bottom:30px;width:2px;background:var(--ds-ink);"></div>';
      }
      html += '<div style="position:absolute;left:' + left + ';transform:translateX(-50%);top:104px;font-size:11.5px;color:' + (isToday ? 'var(--ds-ink)' : 'var(--ds-mut)') + ';font-weight:' + (isToday ? '700' : '500') + ';">' + d.getDate() + '</div>';

      var mon = d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase();
      if (i === 0 || mon !== lastMonth) {
        lastMonth = mon;
        html += '<div style="position:absolute;left:' + left + ';top:122px;transform:translateX(-50%);font-size:10.5px;font-weight:700;color:var(--ds-mut);">' + escapeHtml(mon) + '</div>';
      }
      if (isToday) {
        html += '<div style="position:absolute;left:' + left + ';top:122px;transform:translateX(-50%);font-size:11px;font-weight:700;color:var(--ds-ink);">Today</div>';
      }
    }
    host.innerHTML = html;
  }

  // ── TAB 2: BACKUPS ──
  function loadBackupsTab(triggerBtn) {
    var recordsFailed = false;
    var run = function () {
      return Promise.all([
        req('GET', '/api/system/backup/schedule').catch(function () { return { data: {} }; }),
        req('GET', '/api/system/backups/records?type=' + encodeURIComponent(S.backupFilter)).catch(function () {
          recordsFailed = true;
          return { data: { records: [] } };
        }),
        req('GET', '/api/system/data-safety/overview').catch(function () { return { data: {} }; })
      ]).then(function (arr) {
        S.schedule = arr[0].data || {};
        S.backupRecords = (arr[1].data && arr[1].data.records) || [];
        var ov = arr[2].data || {};
        renderScheduleForm(S.schedule);
        renderBackupSecurityCard(ov);
        renderBackupHistory(S.backupRecords);
        if (recordsFailed) throw new Error('Backup history failed');
      });
    };
    var onErr = function () {
      if (typeof window.dbToast === 'function') window.dbToast('Unable to load the backup history right now. Wait a few seconds and try again.', 'error');
    };
    if (triggerBtn && typeof window.withBtn === 'function') {
      return withBtn(triggerBtn, { busy: 'Refreshing…', done: 'Refreshed' }, run).catch(onErr);
    }
    return run().catch(onErr);
  }

  function renderScheduleForm(cfg) {
    var enBtn = el('ds-sched-enabled');
    var timeEl = el('ds-sched-time');
    var keepEl = el('ds-sched-keep');
    var bdBtn = el('ds-sched-before-del');
    var emBtn = el('ds-sched-email');
    var setSwitch = function (btn, on) {
      if (!btn) return;
      btn.classList.toggle('off', !on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    };
    setSwitch(enBtn, cfg.scheduleEnabled !== false);
    if (timeEl && cfg.time) timeEl.value = cfg.time;
    if (keepEl && cfg.keepLast) keepEl.value = String(cfg.keepLast);
    setSwitch(bdBtn, cfg.backupBeforeDelete !== false);
    setSwitch(emBtn, cfg.emailReport !== false);
    var mailWarn = el('ds-sched-mail-warn');
    if (mailWarn) mailWarn.hidden = !(cfg.emailReport !== false && cfg.mailEnabled === false);
    var driveWarn = el('ds-sched-drive-warn');
    if (driveWarn) driveWarn.hidden = !(cfg.scheduleEnabled !== false && cfg.driveUpload === false);
    var devWarn = el('ds-sched-dev-warn');
    if (devWarn) devWarn.hidden = !cfg.isDev;
  }

  function saveSchedulePatch(patch) {
    var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
    withBtn(btn, {
      busy: 'Saving Schedule…',
      done: 'Schedule Saved'
    }, function() {
      return req('PUT', '/api/system/backup/schedule', patch).then(function (res) {
        S.schedule = res.data || Object.assign({}, S.schedule, patch);
        renderScheduleForm(S.schedule);
        if (S.activeTab === 'overview') loadOverviewTab();
        return res;
      });
    }).catch(function (_dbErr) {
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t save the backup schedule', 'error', _dbErr);
    });
  }

  function renderBackupSecurityCard(ov) {
    var drv = ov.drive || {};
    var drvDot = el('ds-bk-drive-dot');
    var drvSub = el('ds-bk-drive-sub');
    var manageBtn = el('ds-bk-manage-drive');
    if (drvDot) drvDot.className = 'ds-chk-circle ' + (drv.connected ? 'ok' : 'warn');
    if (drvSub) {
      drvSub.textContent = drv.connected
        ? ('Connected' + (drv.freeGB !== null ? ' · ' + drv.freeGB + ' GB free' : ''))
        : (drv.disabled ? 'Turned off in Settings › Google Drive Sync' : 'Not connected · check Drive credentials');
    }
    if (manageBtn) manageBtn.style.display = isSudo() ? 'inline-flex' : 'none';

    var enc = ov.encryption || {};
    var encDot = el('ds-bk-enc-dot');
    var encSub = el('ds-bk-enc-sub');
    if (encDot) encDot.className = 'ds-chk-circle ' + (enc.keyConfigured !== false ? 'ok' : 'warn');
    if (encSub) encSub.textContent = enc.keyConfigured !== false ? 'Key is set. Each file has its own password.' : 'Encryption key missing in server environment.';

    var rtCheck = (ov.checks || []).find(function (c) { return c.key === 'restoreTest'; });
    var rtDot = el('ds-bk-rtest-dot');
    var rtSub = el('ds-bk-rtest-sub');
    if (rtDot && rtCheck) rtDot.className = 'ds-chk-circle ' + (rtCheck.ok ? 'ok' : 'warn');
    if (rtSub && rtCheck) {
      rtSub.textContent = rtCheck.ok
        ? ('Last passed: ' + rtCheck.detail)
        : 'Never run. Restores the latest backup into a temporary copy, checks the counts, then throws it away.';
    }
  }

  function renderBackupHistory(records) {
    var body = el('ds-bk-history-body');
    if (!body) return;
    if (!records.length) {
      body.innerHTML = '<div style="padding:28px;text-align:center;color:var(--ds-mut);font-size:13px;">No backups recorded for this filter yet.</div>';
      return;
    }
    body.innerHTML = records.map(function (r) {
      var typeKey = String(r.type || (r.kind === 'Scheduled' ? 'scheduled' : r.kind === 'Safety' ? 'safety' : 'manual')).toLowerCase();
      var typeLbl = typeKey === 'scheduled' ? 'Scheduled' : typeKey === 'safety' ? 'Safety' : 'Manual';
      var tagStyle = typeKey === 'manual'
        ? 'background:var(--ds-gLt);color:var(--ds-g2);'
        : typeKey === 'safety'
          ? 'background:var(--ds-amBg);color:var(--ds-amD);'
          : 'background:var(--ds-bg);color:var(--ds-mut);';
      var failed = r.status === 'failed';
      var chkHtml = failed
        ? '<span style="display:flex;align-items:center;gap:8px;"><span class="ds-chk-circle fail" style="width:18px;height:18px;"><svg width="9" height="9" viewBox="0 0 24 24" style="stroke-width:3"><path d="M6 6l12 12M18 6L6 18"/></svg></span><span style="color:var(--ds-rd);">' + escapeHtml(r.error || 'Failed') + '</span></span>'
        : '<span style="display:flex;align-items:center;gap:8px;"><span class="ds-chk-circle ok" style="width:18px;height:18px;"><svg width="9" height="9" viewBox="0 0 24 24" style="stroke-width:3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span><span>' + (r.restoreTestStatus === 'passed' ? 'Restore tested' : r.verifiedAt ? 'Verified' : 'Completed') + '</span></span>';

      var actHtml = failed
        ? '<button type="button" class="ds-btn lt sm" data-bk-retry="1">Retry</button>'
        : (isSudo()
          ? '<button type="button" class="ds-btn lt sm" data-bk-restore="' + escapeHtml(r.backupId) + '">Restore</button>' +
            '<button type="button" class="ds-btn lt sm" data-bk-test="' + escapeHtml(r.backupId) + '" title="Run temporary DB restore test">Test</button>'
          : '');
      var driveBtn = (!failed && r.driveUrl)
        ? '<a href="' + escapeHtml(typeof safeHref === 'function' ? safeHref(r.driveUrl) : '#') + '" target="_blank" rel="noopener noreferrer" class="ds-btn lt sm" aria-label="Open in Google Drive" style="width:32px;padding:0;" title="Open in Drive">↗</a>'
        : '';

      return '<div class="ds-th ds-trw" style="grid-template-columns:1.5fr 1fr .8fr .9fr .8fr 1.2fr 1fr 170px;">' +
        '<b style="font-weight:600;">' + escapeHtml(fmtWhen(r.createdAt)) + '</b>' +
        '<span><span class="ds-tag" style="' + tagStyle + '">' + escapeHtml(typeLbl) + '</span></span>' +
        '<span>' + escapeHtml(failed ? '—' : ((r.sizeMB || 0) + ' MB')) + '</span>' +
        '<span>' + escapeHtml(failed ? '—' : Number(r.totalDocs || 0).toLocaleString('en-IN')) + '</span>' +
        '<span style="color:var(--ds-mut);">' + escapeHtml(r.durationMs ? fmtDuration(r.durationMs) : '—') + '</span>' +
        chkHtml +
        '<span style="color:var(--ds-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(r.by || 'System') + '</span>' +
        '<span style="display:flex;gap:6px;justify-content:flex-end;">' + actHtml + driveBtn + '</span>' +
        '</div>';
    }).join('');

    body.querySelectorAll('[data-bk-retry]').forEach(function (b) {
      b.addEventListener('click', function () { dsStartBackup(b); });
    });
    body.querySelectorAll('[data-bk-restore]').forEach(function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-bk-restore');
        dsLoadTab('recover', { mode: 'backup', backupId: id });
      });
    });
    body.querySelectorAll('[data-bk-test]').forEach(function (b) {
      b.addEventListener('click', function () {
        triggerRestoreTest(b.getAttribute('data-bk-test'));
      });
    });
  }

  function renderBackupStepper(p) {
    var host = el('ds-bk-stepper');
    if (!host) return;
    var step = Number(p.step || 1);
    var steps = [
      { n: 1, title: 'Compile', sub: p.compileDetail || 'Collecting documents' },
      { n: 2, title: 'Encrypt', sub: p.encryptDetail || 'AES-256-GCM' },
      { n: 3, title: 'Upload', sub: p.uploadDetail || 'Google Drive' },
      { n: 4, title: 'Verify', sub: p.verifyDetail || 'Download and check' },
      { n: 5, title: 'Notify', sub: p.notifyDetail || 'Email the report' }
    ];
    host.innerHTML = steps.map(function (st, i) {
      var done = p.status === 'completed' || st.n < step;
      var cur = p.status === 'running' && st.n === step;
      var dotCls = 'ds-bk-step-dot' + (done ? ' done' : cur ? ' cur' : '');
      var dotInner = done
        ? '<svg width="18" height="18" viewBox="0 0 24 24" style="stroke-width:3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
        : (cur ? '' : String(st.n));
      var line = i < steps.length - 1
        ? '<span class="ds-bk-step-line' + (done ? ' done' : '') + '"></span>'
        : '';
      return '<div class="ds-bk-step">' +
        '<div style="position:relative;z-index:1;"><span class="' + dotCls + '">' + dotInner + '</span></div>' +
        line +
        '<b style="display:block;margin-top:10px;font-size:14px;font-weight:600;">' + st.title + '</b>' +
        '<div style="font-size:12.5px;color:var(--ds-mut);">' + escapeHtml(st.sub) + '</div>' +
        '</div>';
    }).join('');

    if (el('ds-bk-run-sub')) el('ds-bk-run-sub').textContent = 'Manual backup started by ' + (p.startedBy || 'Admin') + ' · step ' + Math.min(5, step) + ' of 5';
    if (el('ds-bk-run-pct')) el('ds-bk-run-pct').textContent = (p.pct || 0) + '%';
    if (el('ds-bk-run-bar')) el('ds-bk-run-bar').style.width = (p.pct || 0) + '%';
    if (el('ds-bk-run-eta')) el('ds-bk-run-eta').textContent = p.etaText || '';
  }

  function dsStartBackup(triggerBtn) {
    if (S.activeTab !== 'backups') dsLoadTab('backups');
    var runCard = el('ds-bk-running-card');
    var resCard = el('ds-bk-result-card');
    if (resCard) resCard.style.display = 'none';
    if (runCard) runCard.style.display = 'block';
    renderBackupStepper({ status: 'running', step: 1, pct: 5, startedBy: (window.currentUser && window.currentUser.name) || 'Admin' });

    var clientDeviceInfo = {
      screen: window.screen ? (window.screen.width + 'x' + window.screen.height) : '',
      os: (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '',
      browser: navigator.userAgent || ''
    };
    var btn = triggerBtn || ((typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null);
    withBtn(btn, { busy: 'Starting…', done: 'Started' }, function () {
      return req('POST', '/api/system/backup/run', { clientDeviceInfo: clientDeviceInfo }).then(function (res) {
        S.backupJobId = res.jobId || (res.data && res.data.jobId);
        if (S.backupPollTimer) clearInterval(S.backupPollTimer);
        S.backupPollTimer = setInterval(pollBackupJob, 700);
        return res;
      });
    }).catch(function (_dbErr) {
      if (runCard) runCard.style.display = 'none';
      if (typeof window.dbToast === 'function') window.dbToast('Something went wrong while creating the backup', 'error', _dbErr);
    });
  }

  function pollBackupJob() {
    if (!S.backupJobId) return;
    req('GET', '/api/system/backup/progress/' + encodeURIComponent(S.backupJobId)).then(function (p) {
      renderBackupStepper(p);
      if (p.status === 'completed') {
        clearInterval(S.backupPollTimer);
        S.backupPollTimer = null;
        var r = p.result || {};
        setTimeout(function () {
          if (el('ds-bk-running-card')) el('ds-bk-running-card').style.display = 'none';
          var resCard = el('ds-bk-result-card');
          if (resCard) resCard.style.display = 'block';
          if (el('ds-bk-res-det')) {
            var mailPart = r.emailDispatched
              ? (' · Report mailed to ' + (r.adminEmail || 'Sudo Admin'))
              : (r.emailDisabled ? ' · Email report skipped (off in Settings)' : ' · Report logged');
            el('ds-bk-res-det').textContent = (r.backupId || '') + ' · ' + Number(r.totalDocs || 0).toLocaleString('en-IN') + ' docs · ' + (r.zipSizeMB || '0') + ' MB' + mailPart;
          }
          if (el('ds-bk-res-drive')) {
            if (r.driveUrl) { el('ds-bk-res-drive').href = (typeof safeHref === 'function' ? safeHref(r.driveUrl) : '#'); el('ds-bk-res-drive').style.display = 'inline-flex'; }
            else el('ds-bk-res-drive').style.display = 'none';
          }
          if (el('ds-bk-res-restore')) {
            el('ds-bk-res-restore').onclick = function () { dsLoadTab('recover', { mode: 'backup', backupId: r.backupId }); };
          }
          loadBackupsTab();
          if (S.activeTab === 'overview') loadOverviewTab();
        }, 450);
      } else if (p.status === 'failed' || p.status === 'cancelled') {
        clearInterval(S.backupPollTimer);
        S.backupPollTimer = null;
        if (el('ds-bk-running-card')) el('ds-bk-running-card').style.display = 'none';
        if (p.status !== 'cancelled' && typeof window.dbToast === 'function') {
          window.dbToast('Something went wrong while creating the backup. Give it another try.', 'error');
        }
        loadBackupsTab();
      }
    }).catch(function () {});
  }

  var _pendingRestoreTestId = 'latest';
  function triggerRestoreTest(backupId, password) {
    _pendingRestoreTestId = backupId || 'latest';
    var btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector('[data-bk-test]');
    withBtn(btn, {
      busy: 'Testing Restore…',
      done: 'Test Passed'
    }, function() {
      return req('POST', '/api/system/backups/' + encodeURIComponent(_pendingRestoreTestId) + '/restore-test', password ? { backupPassword: password } : {})
        .then(function (res) {
          var km = el('ds-restore-key-modal');
          if (km && typeof window.closeModal === 'function') window.closeModal(km);
          loadOverviewTab();
          if (S.activeTab === 'backups') loadBackupsTab();
          return res;
        });
    }).catch(function (err) {
      if (err && err.payload && err.payload.needsKey) {
        var km = el('ds-restore-key-modal');
        if (el('ds-rk-input')) el('ds-rk-input').value = '';
        if (el('ds-rk-err')) el('ds-rk-err').style.display = 'none';
        if (km && typeof window.openModal === 'function') window.openModal(km);
        return;
      }
      if (typeof window.dbToast === 'function') window.dbToast('The restore test couldn’t be completed. Please try again.', 'error');
      var errBox = el('ds-rk-err');
      if (errBox && el('ds-restore-key-modal') && el('ds-restore-key-modal').classList.contains('open')) {
        errBox.textContent = 'The backup key wasn’t accepted. Check it and try again.';
        errBox.style.display = 'block';
      }
    });
  }

  // ── TAB 3: RECOVER ──
  function setRecoverMode(mode, opts) {
    S.recoverMode = mode === 'backup' ? 'backup' : 'deleted';
    var mDel = el('ds-rec-mode-deleted');
    var mBk = el('ds-rec-mode-backup');
    if (mDel) { mDel.classList.toggle('on', S.recoverMode === 'deleted'); mDel.setAttribute('aria-selected', S.recoverMode === 'deleted' ? 'true' : 'false'); }
    if (mBk) { mBk.classList.toggle('on', S.recoverMode === 'backup'); mBk.setAttribute('aria-selected', S.recoverMode === 'backup' ? 'true' : 'false'); }
    if (el('ds-rec-deleted-view')) el('ds-rec-deleted-view').style.display = S.recoverMode === 'deleted' ? 'block' : 'none';
    if (el('ds-rec-backup-view')) el('ds-rec-backup-view').style.display = S.recoverMode === 'backup' ? 'block' : 'none';
    updateHeader('recover');
    if (S.recoverMode === 'deleted') {
      loadRecycleBinPage();
    } else {
      if (opts && opts.backupId) S.restore.selectedId = opts.backupId;
      loadRestoreBackups();
    }
  }

  function updateRecycleBadges(count) {
    var c = Number(count || 0);
    var sb = el('sb-recycle-badge');
    if (sb) {
      sb.textContent = c > 99 ? '99+' : String(c);
      sb.style.display = c > 0 ? 'inline-block' : 'none';
    }
    var tb = el('ds-recover-tab-badge');
    if (tb) {
      tb.textContent = c > 99 ? '99+' : String(c);
      tb.style.display = c > 0 ? 'inline-block' : 'none';
    }
    var delCnt = el('ds-rec-cnt-deleted');
    if (delCnt) delCnt.textContent = String(c);
    requestAnimationFrame(function () {
      updateDsTabIndicator(false);
    });
  }

  function loadRecycleBinPage() {
    var list = el('recycle-bin-list');
    if (list) list.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.list(4) : '<div style="color:var(--ds-mut);font-size:13px;text-align:center;padding:30px 0;">Loading deleted items…</div>';
    Promise.all([
      req('GET', '/api/recycle-bin'),
      isSudo() ? req('GET', '/api/system/backups').catch(function () { return { backups: [] }; }) : Promise.resolve({ backups: [] })
    ]).then(function (arr) {
      var data = arr[0];
      S.recycleItems = Array.isArray(data) ? data : (data.items || []);
      S.recycleStats = data.stats || null;
      var bkList = (arr[1].backups || (arr[1].data && arr[1].data.backups) || []);
      if (el('ds-rec-cnt-backup')) el('ds-rec-cnt-backup').textContent = String(bkList.length);
      S.recycleChecked.clear();
      updateRecycleBadges(S.recycleStats ? S.recycleStats.total : S.recycleItems.length);
      renderRecycleView();
      updateHeader('recover');
    }).catch(function () {
      if (list) list.innerHTML = '<div style="color:var(--ds-rd);font-size:13px;text-align:center;padding:24px 0;">We couldn’t load the recycle bin just now. Give it another try.</div>';
      if (typeof window.dbToast === 'function') window.dbToast('We couldn’t load the recycle bin just now. Give it another try.', 'error');
    });
  }

  function bucketOfCol(col) {
    var c = String(col || '').toLowerCase();
    if (c.indexOf('class') === 0) return 'classes';
    if (c.indexOf('student') === 0) return 'students';
    if (c.indexOf('subj') === 0) return 'subjects';
    if (c.indexOf('dept') === 0 || c.indexOf('department') === 0) return 'departments';
    if (c.indexOf('teacher') === 0) return 'teachers';
    if (c.indexOf('exam') === 0) return 'exams';
    if (c.indexOf('time') === 0 || c.indexOf('room') === 0) return 'timetable';
    if (c.indexOf('user') === 0) return 'users';
    if (c.indexOf('year') === 0) return 'years';
    if (c.indexOf('assign') === 0) return 'assignments';
    return 'other';
  }

  function getFilteredRecycle() {
    var now = Date.now();
    return S.recycleItems.filter(function (x) {
      var b = bucketOfCol(x.collectionName);
      if (S.recycleCategory !== 'all' && b !== S.recycleCategory) return false;
      if (S.recycleShow === 'expiring') {
        var exp = x.expiresAt ? new Date(x.expiresAt).getTime() : now + 864000000;
        if (exp - now > 2 * 86400000) return false;
      }
      if (S.recycleSearch) {
        var q = S.recycleSearch.toLowerCase();
        var hay = [x.label, x.deletedBy, x.collectionName, x._id].join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
  }

  function renderRecycleView() {
    var counts = { all: S.recycleItems.length, classes: 0, students: 0, subjects: 0, departments: 0, teachers: 0, exams: 0, timetable: 0, users: 0, years: 0, assignments: 0, other: 0 };
    S.recycleItems.forEach(function (x) { counts[bucketOfCol(x.collectionName)]++; });
    var typesMeta = [
      ['all', 'All'], ['classes', 'Classes'], ['students', 'Students'], ['subjects', 'Subjects'],
      ['departments', 'Departments'], ['teachers', 'Teachers'], ['exams', 'Exams'], ['timetable', 'Timetable'],
      ['users', 'Users'], ['years', 'Academic Years'], ['assignments', 'Assignments'], ['other', 'Other']
    ];
    var rail = el('ds-rb-type-list');
    if (rail) {
      rail.innerHTML = typesMeta.filter(function (m) {
        return m[0] === 'all' || ['classes', 'students', 'subjects', 'departments', 'teachers', 'exams', 'timetable'].indexOf(m[0]) !== -1 || counts[m[0]] > 0;
      }).map(function (m) {
        return '<button type="button" class="ds-rb-type-btn' + (S.recycleCategory === m[0] ? ' on' : '') + '" data-rb-cat="' + m[0] + '">' +
          '<span>' + m[1] + '</span><span style="font-size:12px;font-weight:600;">' + counts[m[0]] + '</span></button>';
      }).join('');
      rail.querySelectorAll('[data-rb-cat]').forEach(function (b) {
        b.addEventListener('click', function () {
          S.recycleCategory = b.getAttribute('data-rb-cat');
          renderRecycleView();
        });
      });
    }

    var items = getFilteredRecycle().slice();
    var now = Date.now();
    items.sort(function (a, b) {
      if (S.recycleSort === 'oldest') return new Date(a.createdAt) - new Date(b.createdAt);
      if (S.recycleSort === 'newest') return new Date(b.createdAt) - new Date(a.createdAt);
      if (S.recycleSort === 'name') return String(a.label || '').localeCompare(String(b.label || ''));
      var eA = a.expiresAt ? new Date(a.expiresAt).getTime() : now + 864000000;
      var eB = b.expiresAt ? new Date(b.expiresAt).getTime() : now + 864000000;
      return eA - eB;
    });

    if (el('ds-rb-list-meta')) {
      var sortWord = { expiring: 'expiry', newest: 'newest', oldest: 'oldest', name: 'name' }[S.recycleSort] || 'expiry';
      el('ds-rb-list-meta').textContent = items.length + ' item' + (items.length === 1 ? '' : 's') + ' · sorted by ' + sortWord;
    }

    var bulkBar = el('rb-bulk-bar');
    if (bulkBar) bulkBar.style.display = S.recycleChecked.size > 0 ? 'flex' : 'none';
    if (el('rb-selected-count')) el('rb-selected-count').textContent = S.recycleChecked.size + ' item' + (S.recycleChecked.size === 1 ? '' : 's') + ' selected';
    var selAll = el('rb-select-all-cb');
    if (selAll) selAll.checked = items.length > 0 && items.every(function (it) { return S.recycleChecked.has(String(it._id)); });

    var list = el('recycle-bin-list');
    if (!list) return;
    if (!items.length) {
      list.innerHTML = '<div class="ds-card" style="padding:36px 24px;text-align:center;color:var(--ds-mut);">' +
        '<b style="display:block;font-size:15px;color:var(--ds-ink);margin-bottom:4px;">No deleted items</b>' +
        '<div>' + (S.recycleItems.length === 0 ? 'Deleted records appear here for 10 days before being permanently removed.' : 'No items match your current search or filter.') + '</div></div>';
      renderRecyclePreview(null);
      return;
    }

    if (!S.recycleSelectedId || !items.some(function (it) { return String(it._id) === S.recycleSelectedId; })) {
      selectRecycleItem(String(items[0]._id));
    }

    var badgeColors = {
      subjects: 'background:#eef4ff;color:#1d4ed8;',
      classes: 'background:#f3efff;color:#6d28d9;',
      students: 'background:#e0f7fa;color:#0e7490;',
      departments: 'background:#fff1d6;color:#9a5b06;',
      teachers: 'background:#e8f5e9;color:#1b5e20;'
    };

    list.innerHTML = items.map(function (it) {
      var id = String(it._id);
      var b = bucketOfCol(it.collectionName);
      var expMs = it.expiresAt ? new Date(it.expiresAt).getTime() : (now + 10 * 86400000);
      var daysLeft = Math.max(0, Math.ceil((expMs - now) / 86400000));
      var expTag = daysLeft <= 2
        ? 'background:var(--ds-amBg);color:var(--ds-amD);'
        : 'background:var(--ds-gLt);color:var(--ds-g2);';
      var active = S.recycleSelectedId === id;
      var checked = S.recycleChecked.has(id);
      var tagTxt = singularCol(it.collectionName).toUpperCase();
      return '<div class="ds-rb-item' + (active ? ' active' : '') + '" data-rb-id="' + escapeHtml(id) + '">' +
        '<input type="checkbox" class="ds-rb-chk" data-rb-chk="' + escapeHtml(id) + '"' + (checked ? ' checked' : '') + ' style="width:17px;height:17px;cursor:pointer;flex:none;" aria-label="Select item">' +
        '<div style="flex:1;min-width:0;line-height:1.4;">' +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
        '<span class="ds-tag" style="' + (badgeColors[b] || 'background:var(--ds-bg);color:var(--ds-mut);') + 'height:22px;font-size:10.5px;letter-spacing:.05em;">' + escapeHtml(tagTxt) + '</span>' +
        '<span class="ds-tag" style="' + expTag + 'height:22px;">' + daysLeft + ' day' + (daysLeft === 1 ? '' : 's') + ' left</span>' +
        '</div>' +
        '<b style="font-size:15px;font-weight:600;display:block;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(it.label || 'Deleted Record') + '</b>' +
        '<div style="font-size:12px;color:var(--ds-mut);">Deleted by ' + escapeHtml(it.deletedBy || 'admin') + ' · ' + escapeHtml(fmtWhen(it.createdAt)) + ' · ID ' + escapeHtml(id.slice(-6)) + '</div>' +
        '</div>' +
        '<button type="button" class="ds-btn pri sm" data-rb-restore="' + escapeHtml(id) + '">Restore</button>' +
        '</div>';
    }).join('');

    list.querySelectorAll('.ds-rb-item').forEach(function (card) {
      card.addEventListener('click', function (e) {
        if (e.target.closest('input[type="checkbox"]') || e.target.closest('[data-rb-restore]')) return;
        selectRecycleItem(card.getAttribute('data-rb-id'));
      });
    });
    list.querySelectorAll('[data-rb-chk]').forEach(function (cb) {
      cb.addEventListener('change', function () {
        var id = cb.getAttribute('data-rb-chk');
        if (cb.checked) S.recycleChecked.add(id);
        else S.recycleChecked.delete(id);
        renderRecycleView();
      });
    });
    list.querySelectorAll('[data-rb-restore]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-rb-restore');
        var item = S.recycleItems.find(function (x) { return String(x._id) === id; });
        doRestoreRecycleItem(id, item ? item.label : 'Record');
      });
    });
  }

  function selectRecycleItem(id) {
    S.recycleSelectedId = id;
    document.querySelectorAll('#recycle-bin-list .ds-rb-item').forEach(function (card) {
      card.classList.toggle('active', card.getAttribute('data-rb-id') === id);
    });
    var previewEl = el('ds-rec-preview');
    if (previewEl) previewEl.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.modal(4) : '<div style="padding:28px 10px;text-align:center;color:var(--ds-mut);font-size:13px;">Loading restore preview…</div>';
    req('GET', '/api/recycle-bin/' + encodeURIComponent(id) + '/preview').then(function (res) {
      if (S.recycleSelectedId !== id) return;
      S.recyclePreview = res.data;
      renderRecyclePreview(res.data);
    }).catch(function () {
      var item = S.recycleItems.find(function (x) { return String(x._id) === id; });
      renderRecyclePreview(item ? { id: id, label: item.label, collectionName: item.collectionName, daysLeft: 10, expiresAt: item.expiresAt, linkedCount: 0, linkedRecords: [], checks: [] } : null);
    });
  }

  function renderRecyclePreview(pv) {
    var box = el('ds-rec-preview');
    if (!box) return;
    if (!pv) {
      box.innerHTML = '<div style="padding:28px 10px;text-align:center;color:var(--ds-mut);font-size:13px;">Select a deleted item to preview what comes back with it and check for conflicts.</div>';
      return;
    }
    var days = Math.max(0, Math.min(10, Number(pv.daysLeft || 0)));
    var circ = 163.36;
    var dash = ((days / 10) * circ).toFixed(1);
    var noun = singularCol(pv.collectionName).toLowerCase();
    var linkedN = Number(pv.linkedCount || 0);
    var ctaLabel = linkedN > 0
      ? ('Restore ' + noun + ' and ' + linkedN + ' linked record' + (linkedN === 1 ? '' : 's'))
      : ('Restore ' + noun);

    var linkedHtml = (pv.linkedRecords || []).map(function (r) {
      return '<div class="ds-pv-row">' +
        '<span class="ds-chk-circle ok" style="width:20px;height:20px;"><svg width="11" height="11" viewBox="0 0 24 24" style="stroke-width:3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>' +
        '<span style="flex:1;">' + escapeHtml(r.label) + '</span>' +
        '<b style="font-weight:600;">' + escapeHtml(r.countLabel) + '</b></div>';
    }).join('');

    var checksHtml = (pv.checks || []).map(function (c) {
      var cls = c.status === 'conflict' ? 'fail' : c.status === 'warn' ? 'warn' : 'ok';
      var ic = c.status === 'conflict'
        ? '<svg width="11" height="11" viewBox="0 0 24 24" style="stroke-width:3"><path d="M6 6l12 12M18 6L6 18"/></svg>'
        : '<svg width="11" height="11" viewBox="0 0 24 24" style="stroke-width:3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
      return '<div class="ds-pv-row">' +
        '<span class="ds-chk-circle ' + cls + '" style="width:20px;height:20px;">' + ic + '</span>' +
        '<span style="flex:1;">' + escapeHtml(c.label) + '</span>' +
        '<b style="font-weight:600;color:' + (c.status === 'conflict' ? 'var(--ds-rd)' : 'inherit') + ';">' + escapeHtml(c.detail) + '</b></div>';
    }).join('');

    box.innerHTML =
      '<div style="display:flex;gap:14px;align-items:center;">' +
      '<svg width="64" height="64" viewBox="0 0 64 64" style="stroke-width:7;flex:none;">' +
      '<circle cx="32" cy="32" r="26" style="stroke:#e6ede5;fill:none;"></circle>' +
      '<circle cx="32" cy="32" r="26" transform="rotate(-90 32 32)" style="stroke:' + (days <= 2 ? '#e0a21b' : '#43a047') + ';fill:none;" stroke-dasharray="' + dash + ' ' + circ + '" stroke-linecap="round"></circle>' +
      '<text x="32" y="37" text-anchor="middle" style="fill:#1a2e1a;stroke:none;font:700 17px Poppins,sans-serif">' + days + '</text></svg>' +
      '<div style="line-height:1.4;min-width:0;">' +
      '<div class="ds-lb">Selected</div>' +
      '<b style="font-size:17px;font-weight:700;display:block;word-break:break-word;">' + escapeHtml(pv.label || 'Record') + '</b>' +
      '<div style="font-size:12px;color:var(--ds-mut);">' + days + ' day' + (days === 1 ? '' : 's') + ' left · purged ' + escapeHtml(fmtDateShort(pv.expiresAt)) + '</div>' +
      '</div></div>' +
      (linkedHtml ? '<div class="ds-lb" style="margin:20px 0 4px;">What comes back with it</div>' + linkedHtml : '') +
      (checksHtml ? '<div class="ds-lb" style="margin:18px 0 4px;">Checks</div>' + checksHtml : '') +
      '<button type="button" class="ds-btn pri" id="ds-pv-restore-btn" style="width:100%;height:48px;margin-top:20px;">' +
      '<svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5M4 4v4.5h4.5M12 8v4.5l3 2"/></svg>' +
      '<span>' + escapeHtml(ctaLabel) + '</span></button>' +
      '<div style="display:flex;gap:8px;margin-top:10px;">' +
      '<button type="button" class="ds-btn lt" id="ds-pv-inspect-btn" style="flex:1;">' +
      '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg><span>Inspect data</span></button>' +
      '<button type="button" class="ds-btn dgl" id="ds-pv-del-btn" style="flex:1;">' +
      '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg><span>Delete now</span></button>' +
      '</div>';

    el('ds-pv-restore-btn').addEventListener('click', function () { doRestoreRecycleItem(pv.id, pv.label); });
    el('ds-pv-inspect-btn').addEventListener('click', function () { openRecycleInspectModal(pv.id); });
    el('ds-pv-del-btn').addEventListener('click', function () { doPermanentDeleteRecycleItem(pv.id, pv.label); });
  }

  // Global recycle-bin actions (preserved for backward compatibility & route popups)
  function doRestoreRecycleItem(id, label) {
    if (typeof window.openConfirmEx !== 'function') return;
    window.openConfirmEx({
      icon: '<re-icon icon="check-circle"></re-icon>',
      title: 'Restore Record?',
      body: 'Re-insert "' + (label || 'this record') + '" back into the active database?',
      btn: 'Restore Record',
      cls: 'btn-pri',
      requireText: false,
      onConfirm: function () {
        if (typeof window.showProgress === 'function') window.showProgress('Restoring record…', 45);
        return req('POST', '/api/recycle-bin/' + encodeURIComponent(id) + '/restore', {}).then(function () {
          if (typeof window.showProgress === 'function') window.showProgress('Done!', 100);
          setTimeout(function () {
            if (typeof window.closeConfirm === 'function') window.closeConfirm();
            loadRecycleBinPage();
          }, 300);
        }).catch(function (err) {
          if (typeof window.closeConfirm === 'function') window.closeConfirm();
          if (typeof window.dbToast === 'function') window.dbToast('Couldn’t restore the record', 'error', err);
          if (err) err._handledToast = true;
          throw err;
        });
      }
    });
  }

  function doPermanentDeleteRecycleItem(id, label) {
    if (typeof window.openConfirmEx !== 'function') return;
    window.openConfirmEx({
      icon: '<re-icon icon="trash2"></re-icon>',
      title: 'Permanently Delete Record?',
      body: 'Permanently purging "' + (label || 'this record') + '" cannot be undone.',
      btn: 'Delete Permanently',
      cls: 'btn-danger',
      requireText: false,
      onConfirm: function () {
        if (typeof window.showProgress === 'function') window.showProgress('Permanently deleting…', 55);
        return req('DELETE', '/api/recycle-bin/' + encodeURIComponent(id)).then(function () {
          if (typeof window.showProgress === 'function') window.showProgress('Done!', 100);
          setTimeout(function () {
            if (typeof window.closeConfirm === 'function') window.closeConfirm();
            loadRecycleBinPage();
          }, 300);
        }).catch(function (err) {
          if (typeof window.closeConfirm === 'function') window.closeConfirm();
          if (typeof window.dbToast === 'function') window.dbToast('Couldn’t delete the record', 'error', err);
          if (err) err._handledToast = true;
          throw err;
        });
      }
    });
  }

  function bulkRestoreSelected() {
    var ids = Array.from(S.recycleChecked);
    if (!ids.length || typeof window.openConfirmEx !== 'function') return;
    window.openConfirmEx({
      icon: '<re-icon icon="check-circle"></re-icon>',
      title: 'Restore Selected Records?',
      body: 'Re-insert ' + ids.length + ' selected record(s) back into active collections?',
      btn: 'Restore ' + ids.length + ' Records',
      cls: 'btn-pri',
      requireText: false,
      onConfirm: function () {
        if (typeof window.showProgress === 'function') window.showProgress('Restoring records…', 40);
        return req('POST', '/api/recycle-bin/bulk-restore', { ids: ids }).then(function () {
          if (typeof window.showProgress === 'function') window.showProgress('Done!', 100);
          setTimeout(function () {
            if (typeof window.closeConfirm === 'function') window.closeConfirm();
            loadRecycleBinPage();
          }, 300);
        }).catch(function (err) {
          if (typeof window.closeConfirm === 'function') window.closeConfirm();
          if (typeof window.dbToast === 'function') window.dbToast('Unable to restore the records right now', 'error', err);
          if (err) err._handledToast = true;
          throw err;
        });
      }
    });
  }

  function bulkDeleteSelectedPermanently() {
    var ids = Array.from(S.recycleChecked);
    if (!ids.length || typeof window.openConfirmEx !== 'function') return;
    window.openConfirmEx({
      icon: '<re-icon icon="trash2"></re-icon>',
      title: 'Permanently Delete Selected?',
      body: 'This will permanently erase ' + ids.length + ' selected record(s). This cannot be undone.',
      btn: 'Permanently Delete (' + ids.length + ')',
      cls: 'btn-danger',
      requireText: false,
      onConfirm: function () {
        if (typeof window.showProgress === 'function') window.showProgress('Purging records…', 45);
        return req('POST', '/api/recycle-bin/bulk-delete', { ids: ids }).then(function () {
          if (typeof window.showProgress === 'function') window.showProgress('Done!', 100);
          setTimeout(function () {
            if (typeof window.closeConfirm === 'function') window.closeConfirm();
            loadRecycleBinPage();
          }, 300);
        }).catch(function (err) {
          if (typeof window.closeConfirm === 'function') window.closeConfirm();
          if (typeof window.dbToast === 'function') window.dbToast('Couldn’t delete the records', 'error', err);
          if (err) err._handledToast = true;
          throw err;
        });
      }
    });
  }

  function confirmRestoreAll() {
    var visible = getFilteredRecycle();
    if (!visible.length || typeof window.openConfirmEx !== 'function') return;
    var ids = visible.map(function (x) { return x._id; });
    window.openConfirmEx({
      icon: '<re-icon icon="check-circle"></re-icon>',
      title: 'Restore All Records in View?',
      body: 'Re-insert all ' + ids.length + ' record(s) back into active collections?',
      btn: 'Restore All (' + ids.length + ')',
      cls: 'btn-pri',
      requireText: false,
      onConfirm: function () {
        if (typeof window.showProgress === 'function') window.showProgress('Restoring all…', 40);
        return req('POST', '/api/recycle-bin/bulk-restore', { ids: ids }).then(function () {
          if (typeof window.showProgress === 'function') window.showProgress('Done!', 100);
          setTimeout(function () {
            if (typeof window.closeConfirm === 'function') window.closeConfirm();
            loadRecycleBinPage();
          }, 300);
        }).catch(function (err) {
          if (typeof window.closeConfirm === 'function') window.closeConfirm();
          if (typeof window.dbToast === 'function') window.dbToast('The records weren’t restored', 'error', err);
          if (err) err._handledToast = true;
          throw err;
        });
      }
    });
  }

  function confirmEmptyRecycleBin() {
    var count = S.recycleItems.length;
    if (!count || typeof window.openConfirmEx !== 'function') return;
    window.openConfirmEx({
      icon: '<re-icon icon="trash2"></re-icon>',
      title: 'Empty Entire Recycle Bin?',
      body: 'This will permanently purge all ' + count + ' record(s) currently in the Recycle Bin. Type CONFIRM below to proceed.',
      btn: 'Empty Recycle Bin Permanently',
      cls: 'btn-danger',
      requireText: true,
      onConfirm: function () {
        if (typeof window.showProgress === 'function') window.showProgress('Emptying Recycle Bin…', 45);
        return req('DELETE', '/api/recycle-bin/empty').then(function () {
          if (typeof window.showProgress === 'function') window.showProgress('Done!', 100);
          setTimeout(function () {
            if (typeof window.closeConfirm === 'function') window.closeConfirm();
            loadRecycleBinPage();
          }, 300);
        }).catch(function (err) {
          if (typeof window.closeConfirm === 'function') window.closeConfirm();
          if (typeof window.dbToast === 'function') window.dbToast('Something went wrong while emptying the recycle bin', 'error', err);
          if (err) err._handledToast = true;
          throw err;
        });
      }
    });
  }

  var _inspectEntry = null;
  function openRecycleInspectModal(id) {
    var entry = S.recycleItems.find(function (x) { return String(x._id) === String(id); });
    if (!entry) return;
    _inspectEntry = entry;
    var modal = el('recycle-inspect-modal');
    if (el('rb-inspect-title')) el('rb-inspect-title').textContent = entry.label || 'Deleted Record';
    if (el('rb-inspect-sub')) el('rb-inspect-sub').textContent = 'Collection: ' + (entry.collectionName || 'unknown') + ' · Deleted by ' + (entry.deletedBy || 'admin');
    if (el('rb-inspect-meta')) {
      el('rb-inspect-meta').innerHTML =
        '<div><b>Collection</b><div>' + escapeHtml(entry.collectionName || '—') + '</div></div>' +
        '<div><b>Deleted By</b><div>' + escapeHtml(entry.deletedBy || 'admin') + '</div></div>' +
        '<div><b>Deleted Date</b><div>' + escapeHtml(fmtWhen(entry.createdAt)) + '</div></div>' +
        '<div><b>Auto-Purge</b><div>' + escapeHtml(fmtDateShort(entry.expiresAt)) + '</div></div>';
    }
    if (el('rb-inspect-json')) el('rb-inspect-json').textContent = JSON.stringify(entry.snapshot || {}, null, 2);
    if (el('rb-inspect-del-btn')) el('rb-inspect-del-btn').onclick = function () { closeRecycleInspectModal(); doPermanentDeleteRecycleItem(entry._id, entry.label); };
    if (el('rb-inspect-restore-btn')) el('rb-inspect-restore-btn').onclick = function () { closeRecycleInspectModal(); doRestoreRecycleItem(entry._id, entry.label); };
    if (modal && typeof window.openModal === 'function') window.openModal(modal);
  }

  function closeRecycleInspectModal() {
    var modal = el('recycle-inspect-modal');
    if (modal && typeof window.closeModal === 'function') window.closeModal(modal);
    _inspectEntry = null;
  }

  function copyRecycleInspectJson() {
    if (!_inspectEntry) return;
    navigator.clipboard.writeText(JSON.stringify(_inspectEntry.snapshot || {}, null, 2)).then(function () {
      say('Snapshot JSON copied', 'success');
    }).catch(function () { say('Could not copy JSON', 'warn'); });
  }

  // ── RECOVER SUB-VIEW B: FROM A BACKUP (Sudo Admin) ──
  function loadRestoreBackups() {
    var host = el('ds-rec-backup-host');
    if (!host) return;
    if (!isSudo()) {
      host.innerHTML = '<section class="ds-card" style="padding:36px 28px;text-align:center;">' +
        '<b style="font-size:16px;display:block;margin-bottom:6px;">Only Sudo Admins can restore from a backup</b>' +
        '<div style="font-size:13px;color:var(--ds-mut);">Ask a Sudo Admin if a full database or collection restore is needed.</div></section>';
      return;
    }
    if (S.restore.backups === null) {
      req('GET', '/api/system/backups').then(function (res) {
        S.restore.backups = res.backups || (res.data && res.data.backups) || [];
        if (el('ds-rec-cnt-backup')) el('ds-rec-cnt-backup').textContent = String(S.restore.backups.length);
        if (!S.restore.selectedId && S.restore.backups.length) {
          var firstDrive = S.restore.backups.find(function (b) { return b.fromDrive; });
          if (firstDrive) S.restore.selectedId = firstDrive.id;
        }
        renderRestoreWizard();
      }).catch(function () {
        S.restore.backups = [];
        S.restore.err = 'Unable to load backups right now. Please try again.';
        renderRestoreWizard();
      });
    }
    if (S.restore.history === null) {
      req('GET', '/api/system/restore/history').then(function (res) {
        S.restore.history = res.history || (res.data && res.data.history) || [];
        renderRestoreWizard();
      }).catch(function () { S.restore.history = []; });
    }
    renderRestoreWizard();
  }

  function renderRestoreWizard() {
    var host = el('ds-rec-backup-host');
    if (!host || !isSudo()) return;
    var r = S.restore;

    if (r.step === 1) {
      var listHtml = '';
      if (r.backups === null) {
        listHtml = window.MusterSkeleton ? window.MusterSkeleton.list(3) : '<div style="padding:24px;color:var(--ds-mut);font-size:13px;">Loading Drive backups…</div>';
      } else if (!r.backups.length) {
        listHtml = '<div style="padding:24px;color:var(--ds-mut);font-size:13px;">No Drive backups listed yet. Upload a .zip backup instead.</div>';
      } else {
        listHtml = r.backups.map(function (b) {
          var sel = r.selectedId === b.id && !r.file;
          return '<button type="button" class="ds-rb-item' + (sel ? ' active' : '') + '" style="width:100%;margin-top:10px;text-align:left;" data-rs-pick="' + escapeHtml(b.id) + '"' + (b.fromDrive ? '' : ' disabled') + '>' +
            '<div style="flex:1;min-width:0;">' +
            '<b style="font-size:14px;font-weight:600;display:block;">' + escapeHtml(fmtWhen(b.when)) + '</b>' +
            '<div style="font-size:12px;color:var(--ds-mut);">' + escapeHtml((b.kind || 'Backup') + ' · by ' + (b.by || 'System') + ' · ' + (b.sizeMB || 0) + ' MB' + (b.fromDrive ? '' : ' · not in Drive')) + '</div>' +
            '</div>' +
            '<span class="ds-tag" style="background:var(--ds-gLt);color:var(--ds-g2);">' + escapeHtml((b.collections || 0) + ' collections') + '</span>' +
            '</button>';
        }).join('');
      }

      host.innerHTML =
        '<div class="ds-bk-Wizard-grid">' +
        '<section class="ds-card" style="padding:22px 24px;">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
        '<div><h2 style="margin:0;font-size:16px;font-weight:700;">Choose a backup</h2><div style="font-size:12.5px;color:var(--ds-mut);">From Google Drive, newest first</div></div>' +
        '<label class="ds-btn lt sm" style="cursor:pointer;"><span>' + escapeHtml(r.file ? r.file.name : 'Upload .zip instead') + '</span><input type="file" id="ds-rs-file" accept=".zip" hidden></label>' +
        '</div>' +
        '<div style="margin-top:8px;">' + listHtml + '</div>' +
        '</section>' +
        '<section class="ds-card" style="padding:22px 24px;">' +
        '<h2 style="margin:0 0 6px;font-size:16px;font-weight:700;">Open and compare</h2>' +
        '<p style="margin:0 0 14px;font-size:12.5px;color:var(--ds-mut);">Checks seal, hashes and compares every collection with today before writing anything.</p>' +
        '<label class="ds-lb" for="ds-rs-key">Key from the backup email (optional)</label>' +
        '<input type="text" class="ds-fld-ctrl ds-mono" id="ds-rs-key" value="' + escapeHtml(r.key) + '" placeholder="Backup key" autocomplete="off" style="width:100%;margin-top:6px;">' +
        (r.err ? '<div style="margin-top:12px;padding:10px 14px;border-radius:10px;background:var(--ds-rdBg);color:var(--ds-rd);font-size:12.5px;font-weight:600;">' + escapeHtml(r.err) + '</div>' : '') +
        '<button type="button" class="ds-btn pri" id="ds-rs-inspect-btn" style="width:100%;margin-top:16px;"' + ((r.selectedId || r.file) ? '' : ' disabled') + '>Compare with today</button>' +
        '<div style="margin-top:18px;border-top:1px solid var(--ds-line);padding-top:14px;">' +
        '<div class="ds-lb" style="margin-bottom:8px;">Recent restores</div>' +
        ((r.history && r.history.length)
          ? r.history.slice(0, 4).map(function (h) {
              return '<div style="padding:8px 0;border-top:1px solid var(--ds-line);font-size:12.5px;">' +
                '<b>' + escapeHtml(fmtWhen(h.when)) + '</b> · ' + escapeHtml(h.by || '') +
                '<div style="color:var(--ds-mut);">' + escapeHtml(h.status) + (h.canUndo ? ' · Undo available' : '') + '</div></div>';
            }).join('')
          : '<div style="font-size:12.5px;color:var(--ds-mut);">No restores run yet.</div>') +
        '</div>' +
        '</section></div>';

      host.querySelectorAll('[data-rs-pick]').forEach(function (b) {
        b.addEventListener('click', function () {
          r.selectedId = b.getAttribute('data-rs-pick');
          r.file = null;
          r.err = '';
          renderRestoreWizard();
        });
      });
      if (el('ds-rs-file')) {
        el('ds-rs-file').addEventListener('change', function (e) {
          var f = e.target.files && e.target.files[0];
          if (f) { r.file = f; r.selectedId = null; r.err = ''; renderRestoreWizard(); }
        });
      }
      if (el('ds-rs-key')) {
        el('ds-rs-key').addEventListener('input', function (e) { r.key = e.target.value; });
      }
      if (el('ds-rs-inspect-btn')) {
        el('ds-rs-inspect-btn').addEventListener('click', function () { inspectRestoreBackup(); });
      }
      return;
    }

    if (r.step === 2 && r.session) {
      var cols = r.session.collections || [];
      var pickedKeys = Object.keys(r.cols).filter(function (k) { return r.cols[k] && r.cols[k].on; });
      host.innerHTML =
        '<section class="ds-card" style="padding:22px 24px;">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;">' +
        '<div><h2 style="margin:0;font-size:17px;font-weight:700;">Step 2 · Choose collections to restore</h2><div style="font-size:12.5px;color:var(--ds-mut);">' + cols.length + ' collections compared · ' + pickedKeys.length + ' selected</div></div>' +
        '<div style="display:flex;gap:8px;"><button type="button" class="ds-btn lt sm" id="ds-rs-back1">Back</button>' +
        '<button type="button" class="ds-btn pri sm" id="ds-rs-plan-btn"' + (pickedKeys.length ? '' : ' disabled') + '>Check plan</button></div>' +
        '</div>' +
        '<div style="max-height:420px;overflow:auto;border:1px solid var(--ds-line);border-radius:14px;">' +
        cols.map(function (c) {
          var st = r.cols[c.key] || { on: false, strategy: 'overwrite' };
          return '<div style="display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid var(--ds-line);font-size:13px;">' +
            '<input type="checkbox" data-rs-col="' + escapeHtml(c.key) + '"' + (st.on ? ' checked' : '') + (c.inBackup === null ? ' disabled' : '') + ' style="width:16px;height:16px;">' +
            '<b style="flex:1;">' + escapeHtml(c.label) + '</b>' +
            '<span style="color:var(--ds-mut);">Backup: ' + escapeHtml(c.inBackup === null ? '—' : c.inBackup) + ' · Today: ' + escapeHtml(c.today) + ' · Differ: ' + escapeHtml(c.differ === null ? '?' : c.differ) + '</span>' +
            '<select class="ds-fld-ctrl" data-rs-strat="' + escapeHtml(c.key) + '" style="height:32px;font-size:12px;padding:0 10px;">' +
            '<option value="overwrite"' + (st.strategy === 'overwrite' ? ' selected' : '') + '>Use backup</option>' +
            '<option value="skip"' + (st.strategy === 'skip' ? ' selected' : '') + '>Keep today’s</option>' +
            '<option value="clean"' + (st.strategy === 'clean' ? ' selected' : '') + '>Wipe &amp; restore</option>' +
            '</select></div>';
        }).join('') +
        '</div>' +
        (r.err ? '<div style="margin-top:12px;color:var(--ds-rd);font-size:12.5px;font-weight:600;">' + escapeHtml(r.err) + '</div>' : '') +
        '</section>';

      host.querySelectorAll('[data-rs-col]').forEach(function (cb) {
        cb.addEventListener('change', function () {
          var k = cb.getAttribute('data-rs-col');
          r.cols[k] = Object.assign({ strategy: 'overwrite' }, r.cols[k] || {}, { on: cb.checked });
          renderRestoreWizard();
        });
      });
      host.querySelectorAll('[data-rs-strat]').forEach(function (sel) {
        sel.addEventListener('change', function () {
          var k = sel.getAttribute('data-rs-strat');
          r.cols[k] = Object.assign({ on: true }, r.cols[k] || {}, { strategy: sel.value, on: true });
        });
      });
      el('ds-rs-back1').addEventListener('click', function () { r.step = 1; renderRestoreWizard(); });
      el('ds-rs-plan-btn').addEventListener('click', function () { runRestorePlan(); });
      return;
    }

    if (r.step === 3 && r.plan) {
      var dr = r.plan.dryRun || {};
      var tot = dr.totals || {};
      host.innerHTML =
        '<section class="ds-card" style="padding:22px 24px;">' +
        '<h2 style="margin:0 0 6px;font-size:17px;font-weight:700;">Step 3 · Review dry run and confirm</h2>' +
        '<div style="padding:14px 16px;border-radius:14px;background:var(--ds-gLt);border:1px solid var(--ds-pill);margin:14px 0;font-size:13.5px;">' +
        '<b>' + escapeHtml((tot.back || 0) + ' records back · ' + (tot.changed || 0) + ' changed · ' + (tot.removed || 0) + ' removed') + '</b>' +
        '<div style="font-size:12px;color:var(--ds-mut);margin-top:2px;">A safety snapshot is taken automatically first and can be undone for 24 hours.</div>' +
        '</div>' +
        (dr.needsTyped ? '<div style="margin:12px 0;"><label class="ds-lb" for="ds-rs-typed">Type RESTORE to confirm wipe &amp; restore</label><input type="text" class="ds-fld-ctrl" id="ds-rs-typed" value="' + escapeHtml(r.typed) + '" style="width:260px;margin-top:6px;"></div>' : '') +
        (r.err ? '<div style="margin-top:10px;color:var(--ds-rd);font-size:12.5px;font-weight:600;">' + escapeHtml(r.err) + '</div>' : '') +
        '<div style="display:flex;gap:10px;margin-top:18px;">' +
        '<button type="button" class="ds-btn lt" id="ds-rs-back2">Back</button>' +
        '<button type="button" class="ds-btn pri" id="ds-rs-exec-btn"' + (dr.needsTyped && r.typed.trim() !== 'RESTORE' ? ' disabled' : '') + '>Restore now</button>' +
        '</div></section>';
      el('ds-rs-back2').addEventListener('click', function () { r.step = 2; renderRestoreWizard(); });
      if (el('ds-rs-typed')) {
        el('ds-rs-typed').addEventListener('input', function (e) {
          r.typed = e.target.value;
          if (el('ds-rs-exec-btn')) el('ds-rs-exec-btn').disabled = r.typed.trim() !== 'RESTORE';
        });
      }
      el('ds-rs-exec-btn').addEventListener('click', function () { executeRestoreBackup(); });
      return;
    }

    if (r.step === 4) {
      var run = r.run || {};
      host.innerHTML =
        '<section class="ds-card" style="padding:24px;">' +
        '<h2 style="margin:0 0 8px;font-size:18px;font-weight:700;">' + (run.status === 'done' ? 'Restore complete' : run.status === 'failed' ? 'Restore stopped' : 'Restoring backup…') + '</h2>' +
        '<div style="font-size:13px;color:var(--ds-mut);margin-bottom:14px;">' + escapeHtml(run.error || ('Progress: ' + (run.pct || 0) + '%')) + '</div>' +
        '<div class="ds-prog-track"><div class="ds-prog-fill" style="width:' + (run.pct || 0) + '%;"></div></div>' +
        '<div style="margin-top:18px;display:flex;gap:10px;"><button type="button" class="ds-btn lt" id="ds-rs-reset">Restore another backup</button></div>' +
        '</section>';
      el('ds-rs-reset').addEventListener('click', function () {
        r.step = 1; r.session = null; r.plan = null; r.run = null; r.err = '';
        renderRestoreWizard();
      });
    }
  }

  function inspectRestoreBackup() {
    var r = S.restore;
    r.err = '';
    var btn = el('ds-rs-inspect-btn');
    withBtn(btn, { busy: 'Comparing…', done: 'Ready' }, function () {
      var p;
      if (r.file) {
        var fd = new FormData();
        fd.append('backupFile', r.file);
        if (r.key.trim()) fd.append('backupPassword', r.key.trim());
        p = fetch('/api/system/restore/inspect', { method: 'POST', headers: { Authorization: 'Bearer ' + tok() }, body: fd }).then(function (resp) {
          return resp.json().then(function (d) { if (!resp.ok || d.error) throw new Error(d.error || 'Inspect failed'); return d; });
        });
      } else {
        p = req('POST', '/api/system/restore/inspect', { backupId: r.selectedId, backupPassword: r.key.trim() || undefined });
      }
      return p.then(function (res) {
        r.session = res.data || res;
        r.sessionId = r.session.sessionId;
        r.cols = {};
        (r.session.collections || []).forEach(function (c) {
          if (c.inBackup !== null && (c.differ || c.onlyBackup)) {
            r.cols[c.key] = { on: true, strategy: 'overwrite' };
          }
        });
        r.step = 2;
        renderRestoreWizard();
        return res;
      });
    }).catch(function (_dbErr) {
      r.err = 'Could not open that backup. Check the backup key and try again.';
      renderRestoreWizard();
      if (typeof window.dbToast === 'function') window.dbToast('Could not open that backup. Check the backup key and', 'error', _dbErr);
    });
  }

  function runRestorePlan() {
    var r = S.restore;
    var collections = {};
    Object.keys(r.cols).forEach(function (k) {
      if (r.cols[k] && r.cols[k].on) collections[k] = { strategy: r.cols[k].strategy || 'overwrite', recordChoices: {} };
    });
    var btn = el('ds-rs-plan-btn');
    withBtn(btn, { busy: 'Checking…', done: 'Checked' }, function () {
      return req('POST', '/api/system/restore/' + encodeURIComponent(r.sessionId) + '/plan', { collections: collections }).then(function (res) {
        r.plan = res.data || res;
        r.step = 3;
        r.err = '';
        renderRestoreWizard();
        return res;
      });
    }).catch(function (_dbErr) {
      r.err = 'Unable to check the restore plan right now. Please try again.';
      renderRestoreWizard();
      if (typeof window.dbToast === 'function') window.dbToast('Unable to check the restore plan right now', 'error', _dbErr);
    });
  }

  function executeRestoreBackup() {
    var r = S.restore;
    var btn = el('ds-rs-exec-btn');
    withBtn(btn, { busy: 'Starting…', done: 'Started' }, function () {
      return req('POST', '/api/system/restore/' + encodeURIComponent(r.sessionId) + '/execute', {
        maintenance: true,
        notify: true,
        typed: r.typed.trim()
      }).then(function (res) {
        r.step = 4;
        r.run = { status: 'running', pct: 5 };
        renderRestoreWizard();
        if (r.pollTimer) clearInterval(r.pollTimer);
        r.pollTimer = setInterval(function () {
          req('GET', '/api/system/restore/' + encodeURIComponent(r.sessionId) + '/progress').then(function (p) {
            r.run = p;
            renderRestoreWizard();
            if (p.status === 'done' || p.status === 'failed') {
              clearInterval(r.pollTimer);
              r.pollTimer = null;
            }
          }).catch(function () {});
        }, 1200);
        return res;
      });
    }).catch(function (_dbErr) {
      r.err = 'Unable to start the restore right now. Please try again.';
      renderRestoreWizard();
      if (typeof window.dbToast === 'function') window.dbToast('Unable to start the restore right now', 'error', _dbErr);
    });
  }

  // ── TAB 4: EXPORT ──
  function exportHistorySkeletonHtml() {
    var rows = [
      ['72%', '58%', '46%', '64%', '74%'],
      ['56%', '66%', '40%', '58%', '68%'],
      ['68%', '52%', '48%', '62%', '74%'],
      ['60%', '62%', '42%', '56%', '66%']
    ];
    return '<div class="ds-exp-hist-skel" aria-hidden="true">' + rows.map(function (w) {
      return '<div class="ds-exp-hist-skel-row">' +
        '<span class="ui-skeleton" style="width:' + w[0] + ';"></span>' +
        '<span class="ui-skeleton" style="width:' + w[1] + ';"></span>' +
        '<span class="ui-skeleton" style="width:' + w[2] + ';"></span>' +
        '<span class="ui-skeleton" style="width:' + w[3] + ';"></span>' +
        '<span class="ui-skeleton" style="width:' + w[4] + ';height:20px;border-radius:999px;"></span>' +
      '</div>';
    }).join('') + '</div>';
  }

  function setExportLoading(loading) {
    document.querySelectorAll('#ds-panel-export .ds-exp-card').forEach(function (card) {
      card.classList.toggle('is-loading', Boolean(loading));
    });
    if (loading) {
      if (el('ds-exp-cnt-students')) el('ds-exp-cnt-students').innerHTML = '<span class="ui-skeleton ds-exp-cnt-skel" aria-label="Loading count"></span>';
      if (el('ds-exp-cnt-teachers')) el('ds-exp-cnt-teachers').innerHTML = '<span class="ui-skeleton ds-exp-cnt-skel" aria-label="Loading count"></span>';
      if (el('ds-exp-cnt-attendance')) el('ds-exp-cnt-attendance').innerHTML = '<span class="ui-skeleton ds-exp-cnt-skel" aria-label="Loading count"></span>';
      if (el('ds-exp-cnt-all')) el('ds-exp-cnt-all').innerHTML = '<span class="ds-ov-skel ds-exp-cnt-skel" aria-label="Loading count"></span>';
    }
    var hist = el('ds-exp-history-body');
    if (hist) {
      if (loading) {
        hist.setAttribute('aria-busy', 'true');
        hist.setAttribute('aria-label', 'Loading export history');
        hist.innerHTML = exportHistorySkeletonHtml();
      } else {
        hist.removeAttribute('aria-busy');
        hist.removeAttribute('aria-label');
      }
    }
  }

  function loadExportTab() {
    setExportLoading(true);
    req('GET', '/api/system/export/overview').then(function (res) {
      setExportLoading(false);
      var d = res.data || {};
      S.exportOverview = d;
      var cnt = d.counts || {};
      if (el('ds-exp-cnt-students')) el('ds-exp-cnt-students').textContent = Number(cnt.students || 0).toLocaleString('en-IN') + ' in the database · counted just now';
      if (el('ds-exp-cnt-teachers')) el('ds-exp-cnt-teachers').textContent = Number(cnt.teachers || 0).toLocaleString('en-IN') + ' accounts';
      if (el('ds-exp-cnt-attendance')) el('ds-exp-cnt-attendance').textContent = Number(cnt.attendance || 0).toLocaleString('en-IN') + ' records';
      if (el('ds-exp-cnt-all')) el('ds-exp-cnt-all').textContent = 'All collections · about ' + Number(cnt.all || 0).toLocaleString('en-IN') + ' documents';

      var f = d.filters || {};
      var progDepts = Array.isArray(f.programmeDepartments) ? f.programmeDepartments : (f.departments || []);
      fillSelect(el('ds-exp-stu-dept'), 'All departments', progDepts.map(function (x) { return [x.name, x.name]; }));
      fillSelect(el('ds-exp-tch-dept'), 'All departments', (f.departments || []).map(function (x) { return [x.name, x.name]; }));
      fillSelect(el('ds-exp-stu-batch'), 'All batches', (f.batches || []).map(function (x) { return [x, x]; }));
      fillSelect(el('ds-exp-tch-desig'), 'All designations', (f.designations || []).map(function (x) { return [x, x]; }));
      fillSelect(el('ds-exp-att-class'), 'All classes', (f.classes || []).map(function (x) { return [x.id, x.name]; }));

      renderExportHistory(d.recentExports || []);
    }).catch(function (_dbErr) {
      setExportLoading(false);
      if (el('ds-exp-cnt-students')) el('ds-exp-cnt-students').textContent = '— in the database';
      if (el('ds-exp-cnt-teachers')) el('ds-exp-cnt-teachers').textContent = '— accounts';
      if (el('ds-exp-cnt-attendance')) el('ds-exp-cnt-attendance').textContent = '— records';
      if (el('ds-exp-cnt-all')) el('ds-exp-cnt-all').textContent = 'All collections';
      var hist = el('ds-exp-history-body');
      if (hist) hist.innerHTML = '<div style="padding:24px;text-align:center;color:var(--ds-mut);font-size:13px;">Could not load export history right now.</div>';
      if (typeof window.dbToast === 'function') window.dbToast('Couldn’t load export overview', 'error', _dbErr);
    });
  }

  function fillSelect(sel, allLabel, pairs) {
    if (!sel) return;
    var cur = sel.value;
    sel.innerHTML = '<option value="">' + escapeHtml(allLabel) + '</option>' +
      pairs.map(function (p) { return '<option value="' + escapeHtml(p[0]) + '">' + escapeHtml(p[1]) + '</option>'; }).join('');
    if (cur) sel.value = cur;
  }

  function renderExportHistory(rows) {
    var body = el('ds-exp-history-body');
    if (!body) return;
    if (!rows.length) {
      body.innerHTML = '<div style="padding:24px;text-align:center;color:var(--ds-mut);font-size:13px;">No recent exports recorded yet.</div>';
      return;
    }
    body.innerHTML = rows.map(function (r) {
      var sizeStr = r.rows !== null && r.rows !== undefined ? (Number(r.rows).toLocaleString('en-IN') + ' rows') : '—';
      return '<div class="ds-th ds-trw" style="grid-template-columns:1.4fr 1.2fr .8fr 1fr 1fr;">' +
        '<b style="font-weight:600;">' + escapeHtml(r.what || 'Export') + '</b>' +
        '<span style="color:var(--ds-mut);">' + escapeHtml(r.by || 'Admin') + '</span>' +
        '<span>' + escapeHtml(sizeStr) + '</span>' +
        '<span>' + escapeHtml(fmtWhen(r.when)) + '</span>' +
        '<span style="display:flex;align-items:center;gap:8px;">' +
        '<span class="ds-chk-circle ok" style="width:18px;height:18px;"><svg width="9" height="9" viewBox="0 0 24 24" style="stroke-width:3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>' +
        '<span>' + escapeHtml(r.status || 'Password sent') + '</span></span>' +
        '</div>';
    }).join('');
  }

  function runProtectedExport(type, clickedBtn) {
    var format = S.exportFormats[type] === 'json' ? 'json' : 'xlsx';
    var body = { type: type, format: format };
    if (type === 'students') {
      if (el('ds-exp-stu-dept') && el('ds-exp-stu-dept').value) body.dept = el('ds-exp-stu-dept').value;
      if (el('ds-exp-stu-batch') && el('ds-exp-stu-batch').value) body.batch = el('ds-exp-stu-batch').value;
    } else if (type === 'teachers') {
      if (el('ds-exp-tch-dept') && el('ds-exp-tch-dept').value) body.dept = el('ds-exp-tch-dept').value;
      if (el('ds-exp-tch-desig') && el('ds-exp-tch-desig').value) body.designation = el('ds-exp-tch-desig').value;
    } else if (type === 'attendance') {
      if (el('ds-exp-att-from') && el('ds-exp-att-from').value) body.from = el('ds-exp-att-from').value;
      if (el('ds-exp-att-to') && el('ds-exp-att-to').value) body.to = el('ds-exp-att-to').value;
      if (el('ds-exp-att-class') && el('ds-exp-att-class').value) body.classId = el('ds-exp-att-class').value;
    }

    var btn = clickedBtn || ((typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null) || document.querySelector('[data-exp-run="' + type + '"]');
    if (!window.MusterExport || typeof window.MusterExport.trigger !== 'function') {
      if (typeof window.dbToast === 'function') window.dbToast('Export authorization service is unavailable.', 'error');
      return;
    }
    window.MusterExport.trigger({
      button: btn,
      reportType: 'control-system-export',
      format: format,
      sourcePortal: 'control',
      sourcePage: window.location.pathname,
      title: 'System Export (' + type + ' · ' + format.toUpperCase() + ')',
      options: body
    }).catch(function () {
      var errMap = {
        students: 'We couldn’t prepare the export just now. Please try again.',
        teachers: 'Preparing the export didn’t work. Please try again in a moment.',
        attendance: 'The export wasn’t prepared. Give it another try.',
        all: 'Something went wrong while preparing the export. Wait a few seconds and try again.'
      };
      if (typeof window.dbToast === 'function') window.dbToast(errMap[type] || 'Something went wrong while preparing the export. Wait a few seconds and try again.', 'error');
    });
  }

  // ── TAB 5: CLEAN UP & DS-6 CONFIRM DIALOG ──
  function formatBytesLabel(bytes) {
    if (!bytes) return '0 KB';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function updateCleanupCacheStats() {
    var totalBytes = 0;
    var filterBytes = 0;
    var ttBytes = 0;
    try {
      [window.localStorage, window.sessionStorage].forEach(function (st) {
        if (!st) return;
        for (var i = 0; i < st.length; i++) {
          var k = st.key(i) || '';
          var v = st.getItem(k) || '';
          var sz = (k.length + v.length) * 2;
          totalBytes += sz;
          if (/filter/i.test(k)) filterBytes += sz;
          if (/tt_|timetable/i.test(k)) ttBytes += sz;
        }
      });
    } catch (_) {}
    if (el('ds-cu-kv-storage')) el('ds-cu-kv-storage').textContent = formatBytesLabel(totalBytes);
    if (el('ds-cu-kv-filters')) el('ds-cu-kv-filters').textContent = formatBytesLabel(filterBytes);
    if (el('ds-cu-kv-tt')) el('ds-cu-kv-tt').textContent = formatBytesLabel(ttBytes);
  }

  function renderCleanupMetadata(ov) {
    var d = ov || S.overview || {};
    var sum = d.summary || {};
    var rec = sum.recover || {};
    var binCount = Number(rec.count || 0);
    if (el('ds-cu-bin-count')) el('ds-cu-bin-count').textContent = binCount + ' item' + (binCount === 1 ? '' : 's');
    if (el('ds-cu-bin-sub')) {
      if (binCount === 0) el('ds-cu-bin-sub').textContent = 'Recycle bin is empty';
      else if (rec.nextExpiryAt) {
        var days = Math.max(0, Math.ceil((new Date(rec.nextExpiryAt).getTime() - Date.now()) / 86400000));
        el('ds-cu-bin-sub').textContent = 'Expires in ' + days + ' day' + (days === 1 ? '' : 's');
      } else {
        el('ds-cu-bin-sub').textContent = 'Waiting in Recycle Bin';
      }
    }

    var recentEl = el('ds-cu-recent-list');
    if (recentEl) {
      var list = (d.recentActivity || []).filter(function (a) {
        var act = String(a.action || '') + ' ' + String(a.subType || '');
        return /cache|clean|delete|recycle|clear/i.test(act);
      }).slice(0, 3);
      if (!list.length) {
        recentEl.innerHTML = '<div class="ds-cu-recent-empty">No recent clean ups logged.</div>';
      } else {
        recentEl.innerHTML = list.map(function (a) {
          var label = (a.action || 'Clean up') + (a.userName ? ' · ' + a.userName : '');
          return '<div class="ds-cu-recent-row">' +
            '<span class="ds-cu-recent-dot"></span>' +
            '<span class="ds-cu-recent-txt" title="' + escapeHtml(a.details || label) + '">' + escapeHtml(label) + '</span>' +
            '<span class="ds-cu-recent-time">' + escapeHtml(fmtAgo(a.time)) + '</span>' +
            '</div>';
        }).join('');
      }
    }
  }

  function loadCleanupTab() {
    updateCleanupCacheStats();
    renderCleanupMetadata(S.overview);
    var openRecBtn = el('ds-cu-open-recover-btn');
    if (openRecBtn && !openRecBtn.dataset.bound) {
      openRecBtn.dataset.bound = '1';
      openRecBtn.addEventListener('click', function () { dsLoadTab('recover'); });
    }
    if (!S.overview) {
      req('GET', '/api/system/data-safety/overview').then(function (res) {
        S.overview = res.data || {};
        renderCleanupMetadata(S.overview);
      }).catch(function () {});
    }
    req('GET', '/api/system/cleanup/impact?action=attendance&scope=semester').then(function (res) {
      var d = res.data || {};
      var hint = el('ds-cu-att-hint');
      if (hint && d.total !== undefined) {
        hint.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.01"/></svg>' +
          '<span>Last semester: ' + Number(d.total || 0).toLocaleString('en-IN') + ' records in ' + (d.classesCount || 0) + ' classes.</span>';
      }
    }).catch(function () {});
  }

  var CLEANUP_CONFIG = {
    attendance: {
      title: 'Clear attendance records',
      sub: 'This can’t be restored from the Recycle Bin.',
      phrase: 'CLEAR ATTENDANCE',
      btnVerb: 'Hold to delete'
    },
    logs: {
      title: 'Clear activity logs',
      sub: 'Removes login session logs while keeping audit records intact.',
      phrase: 'CLEAR LOGS',
      btnVerb: 'Hold to delete'
    },
    clearall: {
      title: 'Clear entire database',
      sub: 'Wipes every collection except the Sudo Admin account.',
      phrase: 'CLEAR DATABASE',
      btnVerb: 'Hold to clear database'
    },
    deleteByType: {
      title: 'Delete by type',
      sub: 'Moves selected collections to the Recycle Bin for 10 days.',
      phrase: 'DELETE SELECTED',
      btnVerb: 'Move to Recycle Bin'
    }
  };

  function openCleanupConfirm(action) {
    S.confirm.action = action;
    S.confirm.scope = action === 'logs' ? 'recent30' : (action === 'attendance' ? 'custom' : 'all');
    if (action === 'attendance' && !S.confirm.from) {
      S.confirm.from = collegeTime(Date.now() - 180 * 86400000).slice(0, 10);
      S.confirm.to = collegeTime().slice(0, 10);
    }

    var cfg = CLEANUP_CONFIG[action] || CLEANUP_CONFIG.attendance;
    if (el('ds-cm-title')) el('ds-cm-title').textContent = cfg.title;
    if (el('ds-cm-sub')) el('ds-cm-sub').textContent = cfg.sub;
    if (el('ds-cm-password')) el('ds-cm-password').value = '';
    if (el('ds-cm-phrase')) {
      el('ds-cm-phrase').value = '';
      el('ds-cm-phrase').placeholder = cfg.phrase;
    }
    if (el('ds-cm-phrase-lbl')) el('ds-cm-phrase-lbl').textContent = 'Type ' + cfg.phrase + ' to continue';
    if (el('ds-cm-err')) el('ds-cm-err').style.display = 'none';
    if (el('ds-cm-hold-fill')) el('ds-cm-hold-fill').style.width = '0%';

    renderCleanupScopeControls();
    refreshCleanupImpact();
    var modal = el('ds-confirm-modal');
    if (modal && typeof window.openModal === 'function') window.openModal(modal);
  }

  function renderCleanupScopeControls() {
    var wrap = el('ds-cm-scope-wrap');
    if (!wrap) return;
    var action = S.confirm.action;

    if (action === 'attendance') {
      wrap.innerHTML =
        '<div class="ds-lb">Which records</div>' +
        '<div style="display:flex;gap:8px;margin-top:8px;" id="ds-cm-scope-chips">' +
        '<button type="button" class="ds-chip' + (S.confirm.scope === 'semester' ? ' on' : '') + '" data-cm-scope="semester">Last semester</button>' +
        '<button type="button" class="ds-chip' + (S.confirm.scope === 'custom' ? ' on' : '') + '" data-cm-scope="custom">Custom range</button>' +
        '<button type="button" class="ds-chip' + (S.confirm.scope === 'all' ? ' on' : '') + '" data-cm-scope="all">All time</button>' +
        '</div>' +
        '<div id="ds-cm-dates" style="display:' + (S.confirm.scope === 'custom' ? 'flex' : 'none') + ';gap:10px;margin-top:10px;">' +
        '<input type="date" class="ds-fld-ctrl" id="ds-cm-from" value="' + escapeHtml(S.confirm.from) + '" style="flex:1;height:42px;">' +
        '<input type="date" class="ds-fld-ctrl" id="ds-cm-to" value="' + escapeHtml(S.confirm.to) + '" style="flex:1;height:42px;">' +
        '</div>';
      wrap.querySelectorAll('[data-cm-scope]').forEach(function (b) {
        b.addEventListener('click', function () {
          S.confirm.scope = b.getAttribute('data-cm-scope');
          renderCleanupScopeControls();
          refreshCleanupImpact();
        });
      });
      if (el('ds-cm-from')) el('ds-cm-from').addEventListener('change', function (e) { S.confirm.from = e.target.value; refreshCleanupImpact(); });
      if (el('ds-cm-to')) el('ds-cm-to').addEventListener('change', function (e) { S.confirm.to = e.target.value; refreshCleanupImpact(); });
      return;
    }

    if (action === 'logs') {
      wrap.innerHTML =
        '<div class="ds-lb">Which session logs</div>' +
        '<div style="display:flex;gap:8px;margin-top:8px;">' +
        '<button type="button" class="ds-chip' + (S.confirm.scope === 'recent30' ? ' on' : '') + '" data-cm-scope="recent30">Older than 30 days</button>' +
        '<button type="button" class="ds-chip' + (S.confirm.scope === 'all' ? ' on' : '') + '" data-cm-scope="all">All session logs</button>' +
        '</div>';
      wrap.querySelectorAll('[data-cm-scope]').forEach(function (b) {
        b.addEventListener('click', function () {
          S.confirm.scope = b.getAttribute('data-cm-scope');
          renderCleanupScopeControls();
          refreshCleanupImpact();
        });
      });
      return;
    }

    if (action === 'deleteByType') {
      var opts = [
        ['departments', 'Departments'],
        ['students', 'Students'],
        ['teachers', 'Teachers'],
        ['classes', 'Classes'],
        ['subjects', 'Subjects']
      ];
      wrap.innerHTML =
        '<div class="ds-lb" style="margin-bottom:8px;">Select types to move to Recycle Bin</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">' +
        opts.map(function (o) {
          var on = S.confirm.collections.has(o[0]);
          return '<label class="ds-type-chk-row"><input type="checkbox" data-cm-col="' + o[0] + '"' + (on ? ' checked' : '') + ' style="width:16px;height:16px;"><span>' + o[1] + '</span></label>';
        }).join('') +
        '</div>';
      wrap.querySelectorAll('[data-cm-col]').forEach(function (cb) {
        cb.addEventListener('change', function () {
          var c = cb.getAttribute('data-cm-col');
          if (cb.checked) S.confirm.collections.add(c);
          else S.confirm.collections.delete(c);
          refreshCleanupImpact();
        });
      });
      return;
    }

    wrap.innerHTML = '';
  }

  function refreshCleanupImpact() {
    var action = S.confirm.action;
    if (!action) return;
    var impactBox = el('ds-cm-impact-box');
    var safetyBox = el('ds-cm-safety-box');
    var submitLbl = el('ds-cm-submit-lbl');
    var cfg = CLEANUP_CONFIG[action] || CLEANUP_CONFIG.attendance;

    var qs = 'action=' + encodeURIComponent(action) + '&scope=' + encodeURIComponent(S.confirm.scope || '');
    if (action === 'attendance' && S.confirm.scope === 'custom') {
      qs += '&from=' + encodeURIComponent(S.confirm.from || '') + '&to=' + encodeURIComponent(S.confirm.to || '');
    }
    if (action === 'deleteByType') {
      qs += '&collections=' + encodeURIComponent(Array.from(S.confirm.collections).join(','));
    }

    req('GET', '/api/system/cleanup/impact?' + qs).then(function (res) {
      var d = res.data || {};
      S.confirm.impact = d;
      if (impactBox) impactBox.textContent = d.summary || 'Ready to calculate impact.';
      if (submitLbl) {
        submitLbl.textContent = d.total !== undefined
          ? (cfg.btnVerb + ' ' + Number(d.total).toLocaleString('en-IN') + ' record' + (d.total === 1 ? '' : 's'))
          : cfg.btnVerb;
      }

      if (safetyBox) {
        var sb = d.safetyBackup;
        if (sb) {
          safetyBox.className = 'ds-safety-box';
          safetyBox.innerHTML =
            '<span class="ds-chk-circle ok" style="width:24px;height:24px;"><svg width="14" height="14" viewBox="0 0 24 24" style="stroke-width:3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>' +
            '<div style="flex:1;line-height:1.4;"><b style="font-weight:600;display:block;">Safety backup ready</b>' +
            '<div style="color:var(--ds-mut);font-size:12px;">' + escapeHtml(sb.backupId + ' · taken ' + fmtAgo(sb.createdAt) + ' · verified') + '</div></div>';
        } else if (action === 'deleteByType') {
          safetyBox.className = 'ds-safety-box';
          safetyBox.innerHTML =
            '<span class="ds-chk-circle ok" style="width:24px;height:24px;"><svg width="14" height="14" viewBox="0 0 24 24" style="stroke-width:3"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>' +
            '<div style="flex:1;line-height:1.4;"><b style="font-weight:600;display:block;">Reversible via Recycle Bin</b>' +
            '<div style="color:var(--ds-mut);font-size:12px;">Items stay recoverable for 10 days under Recover.</div></div>';
        } else {
          safetyBox.className = 'ds-safety-box missing';
          safetyBox.innerHTML =
            '<span class="ds-chk-circle warn" style="width:24px;height:24px;"><svg width="14" height="14" viewBox="0 0 24 24" style="stroke-width:3"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2v.1"/></svg></span>' +
            '<div style="flex:1;line-height:1.4;"><b style="font-weight:600;display:block;">' + (action === 'clearall' ? 'Verified backup required (last 1 hour)' : 'Safety backup will run first') + '</b>' +
            '<div style="font-size:12px;">' + (action === 'clearall' ? 'Take a verified safety backup before wiping the database.' : 'Or run one right now before confirming.') + '</div></div>' +
            '<button type="button" class="ds-btn lt sm" id="ds-cm-run-safety-btn">Back up now</button>';
          var sbtn = el('ds-cm-run-safety-btn');
          if (sbtn) {
            sbtn.addEventListener('click', function () {
              withBtn(sbtn, { busy: 'Running…', done: 'Verified' }, function () {
                return req('POST', '/api/system/cleanup/safety-backup', {}).then(function (res) {
                  refreshCleanupImpact();
                  return res;
                });
              }).catch(function (_dbErr) {
                if (typeof window.dbToast === 'function') window.dbToast('Something went wrong while creating the safety backup', 'error', _dbErr);
              });
            });
          }
        }
      }
    }).catch(function () {
      if (impactBox) impactBox.textContent = 'Could not preview impact right now.';
    });
  }

  function executeCleanupConfirm() {
    var action = S.confirm.action;
    if (!action) return;
    var cfg = CLEANUP_CONFIG[action] || CLEANUP_CONFIG.attendance;
    var pw = el('ds-cm-password') ? el('ds-cm-password').value : '';
    var phrase = el('ds-cm-phrase') ? el('ds-cm-phrase').value.trim().toUpperCase() : '';
    var errBox = el('ds-cm-err');
    var showErr = function (m) {
      if (errBox) { errBox.textContent = m; errBox.style.display = 'block'; }
    };
    if (errBox) errBox.style.display = 'none';
    if (!pw) return showErr('Enter your password.');
    if (phrase !== cfg.phrase) return showErr('Type "' + cfg.phrase + '" exactly to continue.');

    var btn = el('ds-cm-submit');
    var task = function () {
      if (action === 'deleteByType') {
        var cols = Array.from(S.confirm.collections);
        if (!cols.length) {
          var vErr = new Error('Select at least one type to delete.');
          vErr._validationMsg = 'Select at least one type to delete.';
          return Promise.reject(vErr);
        }
        return req('POST', '/api/system/delete-adder', { collections: cols, password: pw });
      }
      return req('POST', '/api/system/cleanup/execute', {
        action: action,
        scope: S.confirm.scope,
        from: S.confirm.from || undefined,
        to: S.confirm.to || undefined,
        password: pw,
        typedPhrase: phrase
      });
    };

    withBtn(btn, {
      busy: 'Working…',
      done: 'Done',
      doneMs: 600,
      onDone: function () {
        var modal = el('ds-confirm-modal');
        if (modal && typeof window.closeModal === 'function') window.closeModal(modal);
      }
    }, function () {
      return task().then(function (d) {
        loadCleanupTab();
        updateRecycleCountBadgeOnly();
        return d;
      });
    }).catch(function (err) {
      if (err && err._validationMsg) {
        showErr(err._validationMsg);
        return;
      }
      if (err && err.payload && (err.payload.code === 'WRONG_PASSWORD' || err.payload.code === 'TOO_MANY')) return showErr(err.message);
      showErr('We couldn’t complete that cleanup action. Please try again.');
      if (typeof window.dbToast === 'function') window.dbToast('We couldn’t complete that cleanup action. Please try again.', 'error');
    });
  }

  function updateRecycleCountBadgeOnly() {
    req('GET', '/api/recycle-bin').then(function (data) {
      var count = Array.isArray(data) ? data.length : (data && data.stats ? data.stats.total : (data.items ? data.items.length : 0));
      updateRecycleBadges(count);
    }).catch(function () {});
  }

  // ── BOOT & EVENT BINDINGS ──
  function bindEvents() {
    document.querySelectorAll('#ds-subtab-bar [data-ds-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        (window.dsLoadTab || dsLoadTab)(b.getAttribute('data-ds-tab'));
      });
    });

    window.addEventListener('resize', function () {
      updateDsTabIndicator(false);
    });
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        updateDsTabIndicator(false);
      });
    }

    document.querySelectorAll('[data-ds-jump]').forEach(function (tile) {
      tile.addEventListener('click', function () {
        (window.dsLoadTab || dsLoadTab)(tile.getAttribute('data-ds-jump'));
      });
    });

    if (el('ds-ov-backup-btn')) el('ds-ov-backup-btn').addEventListener('click', function () { dsStartBackup(this); });
    if (el('ds-bk-run-cancel')) {
      el('ds-bk-run-cancel').addEventListener('click', function () {
        if (!S.backupJobId) return;
        withBtn(this, { busy: 'Cancelling…', done: 'Cancelled' }, function () {
          return req('POST', '/api/system/backup/cancel/' + encodeURIComponent(S.backupJobId), {}).then(function (res) {
            if (S.backupPollTimer) clearInterval(S.backupPollTimer);
            if (el('ds-bk-running-card')) el('ds-bk-running-card').style.display = 'none';
            return res;
          });
        }).catch(function (_dbErr) {
          if (typeof window.dbToast === 'function') window.dbToast('Couldn’t cancel the backup', 'error', _dbErr);
        });
      });
    }

    if (el('ds-sched-enabled')) el('ds-sched-enabled').addEventListener('click', function () {
      var next = !(S.schedule && S.schedule.scheduleEnabled !== false);
      saveSchedulePatch({ scheduleEnabled: next });
    });
    if (el('ds-sched-before-del')) el('ds-sched-before-del').addEventListener('click', function () {
      var next = !(S.schedule && S.schedule.backupBeforeDelete !== false);
      saveSchedulePatch({ backupBeforeDelete: next });
    });
    if (el('ds-sched-email')) el('ds-sched-email').addEventListener('click', function () {
      var next = !(S.schedule && S.schedule.emailReport !== false);
      saveSchedulePatch({ emailReport: next });
    });
    if (el('ds-sched-time')) el('ds-sched-time').addEventListener('change', function (e) {
      if (e.target.value) saveSchedulePatch({ time: e.target.value });
    });
    if (el('ds-sched-keep')) el('ds-sched-keep').addEventListener('change', function (e) {
      saveSchedulePatch({ keepLast: Number(e.target.value) || 14 });
    });
    if (el('ds-bk-manage-drive')) el('ds-bk-manage-drive').addEventListener('click', function () {
      if (typeof window.nav === 'function') window.nav('drive');
    });
    if (el('ds-bk-rtest-btn')) el('ds-bk-rtest-btn').addEventListener('click', function () { triggerRestoreTest('latest'); });
    if (el('ds-bk-hist-refresh')) el('ds-bk-hist-refresh').addEventListener('click', function () { loadBackupsTab(this); });

    document.querySelectorAll('#ds-bk-filter-chips [data-bk-type]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        S.backupFilter = chip.getAttribute('data-bk-type');
        document.querySelectorAll('#ds-bk-filter-chips [data-bk-type]').forEach(function (c) { c.classList.toggle('on', c === chip); });
        loadBackupsTab();
      });
    });

    if (el('ds-rec-mode-deleted')) el('ds-rec-mode-deleted').addEventListener('click', function () { setRecoverMode('deleted'); });
    if (el('ds-rec-mode-backup')) el('ds-rec-mode-backup').addEventListener('click', function () { setRecoverMode('backup'); });

    if (el('rb-search-input')) {
      el('rb-search-input').addEventListener('input', function (e) {
        S.recycleSearch = (e.target.value || '').trim();
        if (el('rb-search-clear')) el('rb-search-clear').style.display = S.recycleSearch ? 'inline-block' : 'none';
        renderRecycleView();
      });
    }
    if (el('rb-search-clear')) {
      el('rb-search-clear').addEventListener('click', function () {
        if (el('rb-search-input')) el('rb-search-input').value = '';
        S.recycleSearch = '';
        el('rb-search-clear').style.display = 'none';
        renderRecycleView();
      });
    }
    if (el('rb-sort-select')) {
      el('rb-sort-select').addEventListener('change', function (e) {
        S.recycleSort = e.target.value || 'expiring';
        renderRecycleView();
      });
    }
    document.querySelectorAll('#ds-rb-show-chips [data-rb-show]').forEach(function (c) {
      c.addEventListener('click', function () {
        S.recycleShow = c.getAttribute('data-rb-show');
        document.querySelectorAll('#ds-rb-show-chips [data-rb-show]').forEach(function (x) { x.classList.toggle('on', x === c); });
        renderRecycleView();
      });
    });
    if (el('rb-select-all-cb')) {
      el('rb-select-all-cb').addEventListener('change', function (e) {
        var visible = getFilteredRecycle();
        if (e.target.checked) visible.forEach(function (it) { S.recycleChecked.add(String(it._id)); });
        else S.recycleChecked.clear();
        renderRecycleView();
      });
    }
    if (el('ds-rb-bulk-restore')) el('ds-rb-bulk-restore').addEventListener('click', bulkRestoreSelected);
    if (el('ds-rb-bulk-delete')) el('ds-rb-bulk-delete').addEventListener('click', bulkDeleteSelectedPermanently);

    document.querySelectorAll('[data-exp-fmt]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var parts = chip.getAttribute('data-exp-fmt').split(':');
        S.exportFormats[parts[0]] = parts[1];
        var parent = chip.closest('.ds-exp-foot');
        if (parent) {
          parent.querySelectorAll('[data-exp-fmt]').forEach(function (c) { c.classList.toggle('on', c === chip); });
        }
      });
    });
    document.querySelectorAll('[data-exp-run]').forEach(function (btn) {
      btn.addEventListener('click', function () { runProtectedExport(btn.getAttribute('data-exp-run'), btn); });
    });

    if (el('ds-cu-cache-btn')) el('ds-cu-cache-btn').addEventListener('click', function () { if (typeof window.openClearStorageModal === 'function') window.openClearStorageModal(); });
    if (el('ds-cu-type-btn')) el('ds-cu-type-btn').addEventListener('click', function () { openCleanupConfirm('deleteByType'); });
    if (el('ds-cu-att-btn')) el('ds-cu-att-btn').addEventListener('click', function () { openCleanupConfirm('attendance'); });
    if (el('ds-cu-logs-btn')) el('ds-cu-logs-btn').addEventListener('click', function () { openCleanupConfirm('logs'); });
    if (el('ds-cu-all-btn')) el('ds-cu-all-btn').addEventListener('click', function () { openCleanupConfirm('clearall'); });

    if (el('ds-cm-cancel')) el('ds-cm-cancel').addEventListener('click', function () {
      var modal = el('ds-confirm-modal');
      if (modal && typeof window.closeModal === 'function') window.closeModal(modal);
    });

    // Hold-to-delete (with instant click fallback if Delete by Type, and 1.1s press-and-hold or Enter/Space for permanent deletes)
    var submitBtn = el('ds-cm-submit');
    if (submitBtn) {
      var startHold = function () {
        if (submitBtn.disabled) return;
        if (S.confirm.action === 'deleteByType') {
          executeCleanupConfirm();
          return;
        }
        var fill = el('ds-cm-hold-fill');
        S.confirm.holdStart = Date.now();
        clearInterval(S.confirm.holdTimer);
        S.confirm.holdTimer = setInterval(function () {
          var pct = Math.min(100, ((Date.now() - S.confirm.holdStart) / 950) * 100);
          if (fill) fill.style.width = pct + '%';
          if (pct >= 100) {
            clearInterval(S.confirm.holdTimer);
            S.confirm.holdTimer = null;
            if (fill) fill.style.width = '0%';
            executeCleanupConfirm();
          }
        }, 30);
      };
      var stopHold = function () {
        if (S.confirm.holdTimer) {
          clearInterval(S.confirm.holdTimer);
          S.confirm.holdTimer = null;
          if (el('ds-cm-hold-fill')) el('ds-cm-hold-fill').style.width = '0%';
        }
      };
      submitBtn.addEventListener('mousedown', startHold);
      submitBtn.addEventListener('mouseup', stopHold);
      submitBtn.addEventListener('mouseleave', stopHold);
      submitBtn.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          executeCleanupConfirm();
        }
      });
    }

    if (el('ds-rk-cancel')) el('ds-rk-cancel').addEventListener('click', function () {
      var km = el('ds-restore-key-modal');
      if (km && typeof window.closeModal === 'function') window.closeModal(km);
    });
    if (el('ds-rk-run')) el('ds-rk-run').addEventListener('click', function () {
      var key = el('ds-rk-input') ? el('ds-rk-input').value.trim() : '';
      if (!key) {
        if (el('ds-rk-err')) { el('ds-rk-err').textContent = 'Enter the backup key from your email.'; el('ds-rk-err').style.display = 'block'; }
        return;
      }
      triggerRestoreTest(_pendingRestoreTestId, key);
    });
  }

  document.addEventListener('DOMContentLoaded', bindEvents);

  window.dsLoadTab = dsLoadTab;
  window.dsOpenCleanupConfirm = openCleanupConfirm;
  window.loadBackupPage = function () { dsLoadTab('backups'); };
  window.loadRecycleBinPage = loadRecycleBinPage;
  window.loadUndoPage = loadRecycleBinPage;
  window.updateRecycleBadge = updateRecycleBadges;
  window.openRecycleInspectModal = openRecycleInspectModal;
  window.closeRecycleInspectModal = closeRecycleInspectModal;
  window.copyRecycleInspectJson = copyRecycleInspectJson;
  window.doRestoreRecycleItem = doRestoreRecycleItem;
  window.doPermanentDeleteRecycleItem = doPermanentDeleteRecycleItem;
  window.bulkRestoreSelected = bulkRestoreSelected;
  window.bulkDeleteSelectedPermanently = bulkDeleteSelectedPermanently;
  window.confirmRestoreAll = confirmRestoreAll;
  window.confirmEmptyRecycleBin = confirmEmptyRecycleBin;
  window.exportDataSecure = function (type) { runProtectedExport(type || 'all'); };
  window.exportData = window.exportDataSecure;
  window.refreshExportCount = function () {};
  window.openAttendanceDateModal = function () { openCleanupConfirm('attendance'); };
  window.openDeleteAdderModal = function () { openCleanupConfirm('deleteByType'); };
})(window, document);
