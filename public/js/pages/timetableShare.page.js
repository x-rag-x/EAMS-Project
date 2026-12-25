'use strict';

(function () {
  var DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var STATE = {
    mode: 'loading', // 'index' | 'workspace' | 'error'
    route: null,
    payload: null,
    activeClassId: null,
    selectedSlotKey: '',
    comments: [],
    countsBySlot: {},
    commentsOpen: false,
    ws: null,
    wsConnected: false
  };

  function el(id) {
    return document.getElementById(id);
  }

  function esc(val) {
    if (typeof escapeHtml === 'function') return escapeHtml(val);
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function decodeEntities(val) {
    return String(val == null ? '' : val)
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&amp;/g, '&');
  }

  function formatDateShort(iso) {
    if (!iso) return 'No expiry';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return 'No expiry';
      return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    } catch (_) {
      return 'No expiry';
    }
  }

  function formatDateTime(iso) {
    if (!iso) return '';
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    } catch (_) {
      return '';
    }
  }

  function parseShareRoute() {
    var path = window.location.pathname || '/timetable/share';
    var params = new URLSearchParams(window.location.search || '');
    var qCode = params.get('shareCode') || params.get('code') || '';
    var parts = path.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);

    // Expect: ['timetable', 'share', ...]
    var segs = parts[0] === 'timetable' && parts[1] === 'share' ? parts.slice(2) : [];
    if (!segs.length) {
      if (qCode) return { kind: 'code', shareCode: qCode };
      return { kind: 'index', shareCode: '' };
    }

    var first = decodeURIComponent(segs[0]);
    if (first === 'workspace' || first === 'workpace') {
      return {
        kind: 'workspace',
        refId: segs[1] ? decodeURIComponent(segs[1]) : '',
        shareCode: segs[2] ? decodeURIComponent(segs[2]) : qCode
      };
    }
    if (first === 'class') {
      return {
        kind: 'class',
        refId: segs[1] ? decodeURIComponent(segs[1]) : '',
        shareCode: segs[2] ? decodeURIComponent(segs[2]) : qCode
      };
    }
    return {
      kind: 'code',
      shareCode: first
    };
  }

  function setView(mode) {
    STATE.mode = mode;
    if (mode !== 'loading' && window.MusterLoader) window.MusterLoader.done();
    el('ts-loading-view').hidden = mode !== 'loading';
    el('ts-error-view').hidden = mode !== 'error';
    el('ts-index-view').hidden = mode !== 'index';
    el('ts-workspace-view').hidden = mode !== 'workspace';
  }

  function showError(title, message) {
    setView('error');
    el('ts-error-title').textContent = title || 'Access Unavailable';
    el('ts-error-desc').textContent = message || 'You do not have access to this shared timetable.';
    el('ts-access-pill').textContent = 'Access Denied';
    el('ts-all-shares-btn').hidden = false;
  }

  function getTimingColumns(classObj) {
    var code = (classObj && classObj.timingSetCode) || 'SET_1';
    var sets = (STATE.payload && STATE.payload.timingSets) || [];
    var matched = sets.find(function (s) { return s && s.code === code; });
    if (matched && Array.isArray(matched.periods) && matched.periods.length) {
      return matched.periods;
    }
    if (window.TTTime && window.TTTime.TIMING_SETS && window.TTTime.TIMING_SETS[code]) {
      return window.TTTime.TIMING_SETS[code].periods;
    }
    return [
      { periodNumber: 1, label: 'Period 1', start: '08:30', end: '09:15', isBreak: false },
      { periodNumber: 2, label: 'Period 2', start: '09:15', end: '10:00', isBreak: false },
      { periodNumber: 0, label: 'Morning Break', start: '10:00', end: '10:15', isBreak: true },
      { periodNumber: 3, label: 'Period 3', start: '10:15', end: '11:00', isBreak: false },
      { periodNumber: 4, label: 'Period 4', start: '11:00', end: '11:45', isBreak: false },
      { periodNumber: 5, label: 'Period 5', start: '11:45', end: '12:30', isBreak: false },
      { periodNumber: 0, label: 'Lunch Break', start: '12:30', end: '13:15', isBreak: true },
      { periodNumber: 6, label: 'Period 6', start: '13:15', end: '14:00', isBreak: false },
      { periodNumber: 7, label: 'Period 7', start: '14:00', end: '14:45', isBreak: false },
      { periodNumber: 0, label: 'Tea Break', start: '14:45', end: '15:00', isBreak: true },
      { periodNumber: 8, label: 'Period 8', start: '15:00', end: '15:45', isBreak: false },
      { periodNumber: 9, label: 'Period 9', start: '15:45', end: '16:30', isBreak: false }
    ];
  }

  function getActiveClass() {
    var classes = (STATE.payload && STATE.payload.classes) || [];
    return classes.find(function (c) { return String(c._id) === String(STATE.activeClassId); }) || classes[0] || null;
  }

  function getCommentCount(classId, slotKey) {
    var key = String(classId || 'workspace') + ':' + String(slotKey || '');
    var entry = STATE.countsBySlot && STATE.countsBySlot[key];
    return entry ? Number(entry.total || 0) : 0;
  }

  function getOpenCommentCount(classId, slotKey) {
    var key = String(classId || 'workspace') + ':' + String(slotKey || '');
    var entry = STATE.countsBySlot && STATE.countsBySlot[key];
    return entry ? Number(entry.open || 0) : 0;
  }

  function getTotalCommentsForWorkspace() {
    var total = 0;
    var counts = STATE.countsBySlot || {};
    Object.keys(counts).forEach(function (k) {
      total += Number((counts[k] && counts[k].open) || 0);
    });
    return total;
  }

  function renderHeaderAndMeta() {
    var p = STATE.payload;
    if (!p) return;
    var ws = p.workspace || {};
    var access = p.access || {};
    var share = p.share || {};

    el('ts-page-title').textContent = ws.name || 'Shared Timetable';
    el('ts-page-subtitle').textContent = [ws.deptName, ws.academicYear, ws.semester ? 'Sem ' + ws.semester : ''].filter(Boolean).join(' · ') || 'Shared Workspace';

    var pill = el('ts-access-pill');
    pill.className = 'ts-pill ts-pill-role';
    if (access.canEdit) {
      pill.textContent = 'Edit Share (Read-Only Here)';
      pill.classList.add('is-edit');
    } else if (access.canComment) {
      pill.textContent = 'Can Comment';
      pill.classList.add('is-comment');
    } else {
      pill.textContent = 'View Only';
    }

    el('ts-all-shares-btn').hidden = false;
    el('ts-open-main-btn').hidden = !(access.isCoordinator || access.canEdit);
    if (access.canEdit && !access.isCoordinator) {
      el('ts-open-main-btn').href = '/timetable/grid';
      el('ts-open-main-btn').textContent = 'Open Matrix Editor';
    } else if (ws.trackId) {
      el('ts-open-main-btn').href = '/timetable/workspace/' + encodeURIComponent(ws.trackId);
      el('ts-open-main-btn').textContent = 'Open in Timetable';
    }

    el('ts-dept-badge').textContent = ws.deptName || 'Department';
    el('ts-term-badge').textContent = [ws.academicYear, ws.semester ? 'Sem ' + ws.semester : ''].filter(Boolean).join(' · ') || 'Active Draft';
    el('ts-readonly-badge').textContent = access.canComment ? 'Read-Only Matrix + Live Comments' : 'Read-Only Matrix';

    var metaParts = [];
    if (share.sharedBy && share.sharedBy.name) metaParts.push('Shared by ' + share.sharedBy.name);
    if (share.expiresAt) metaParts.push('Expires ' + formatDateShort(share.expiresAt));
    if (share.note) metaParts.push('Note: ' + share.note);
    el('ts-shared-meta').textContent = metaParts.join(' · ') || 'Personal verified share link';

    el('ts-total-comments-count').textContent = String(getTotalCommentsForWorkspace());
  }

  function renderClassBar() {
    var classes = (STATE.payload && STATE.payload.classes) || [];
    var bar = el('ts-class-bar');
    if (classes.length <= 1) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    bar.hidden = false;
    bar.innerHTML = classes.map(function (c) {
      var active = String(c._id) === String(STATE.activeClassId);
      return '<button type="button" class="ts-class-tab' + (active ? ' active' : '') + '" data-class-id="' + esc(c._id) + '">' + esc(c.name || c.trackId || 'Class') + '</button>';
    }).join('');
  }

  function renderMatrix() {
    var cls = getActiveClass();
    var thead = el('ts-matrix-thead');
    var tbody = el('ts-matrix-tbody');
    if (!cls) {
      el('ts-active-class-name').textContent = 'No classes in scope';
      thead.innerHTML = '';
      tbody.innerHTML = '<tr><td class="ts-comment-empty">No shared classes found in this workspace.</td></tr>';
      return;
    }

    el('ts-active-class-name').textContent = cls.name + (cls.trackId ? ' (' + cls.trackId + ')' : '');
    var access = (STATE.payload && STATE.payload.access) || {};
    el('ts-matrix-hint').textContent = access.canComment
      ? 'Click any slot to view or post linked comments synced with the Timetable Matrix.'
      : 'Read-only timetable view. Click a slot to view existing comments.';

    var cols = getTimingColumns(cls);
    var headHtml = '<tr><th class="ts-day-col">Day</th>' + cols.map(function (col) {
      if (col.isBreak) {
        return '<th class="ts-break-hdr">' + esc(col.label || 'Break') + '<span class="ts-period-time">' + esc((col.start || '') + '–' + (col.end || '')) + '</span></th>';
      }
      var pNum = col.periodNumber || col.number || '';
      return '<th>P' + esc(pNum) + '<span class="ts-period-time">' + esc((col.start || '') + '–' + (col.end || '')) + '</span></th>';
    }).join('') + '</tr>';
    thead.innerHTML = headHtml;

    var slots = cls.slots || {};
    var bodyHtml = '';

    DAYS.forEach(function (day, dayIdx) {
      var rowHtml = '<tr><th class="ts-day-col">' + esc(day) + '</th>';
      var skipCount = 0;

      for (var i = 0; i < cols.length; i++) {
        var col = cols[i];
        if (col.isBreak) {
          if (dayIdx === 0) {
            rowHtml += '<td class="ts-break-cell" rowspan="' + DAYS.length + '">' + esc(col.label || 'Break') + '</td>';
          }
          continue;
        }
        if (skipCount > 0) {
          skipCount -= 1;
          continue;
        }

        var pNum = Number(col.periodNumber || col.number || 0);
        var slotKey = day + '_' + pNum;
        var slot = slots[slotKey];

        // Avoid double-rendering continuation cells if present in slots map
        if (slot && (slot._continuation || slot.isContinuation)) {
          continue;
        }

        var colspan = 1;
        if (slot && Number(slot.span) > 1) {
          var remainingTeaching = 0;
          for (var j = i + 1; j < cols.length; j++) {
            if (cols[j].isBreak) break; // do not visually span past break
            remainingTeaching += 1;
            if (remainingTeaching + 1 >= Number(slot.span)) break;
          }
          colspan = 1 + remainingTeaching;
          skipCount = remainingTeaching;
        }

        var totalC = getCommentCount(cls._id, slotKey);
        var openC = getOpenCommentCount(cls._id, slotKey);
        var selectedCls = STATE.selectedSlotKey === slotKey ? ' is-selected' : '';
        var badgeHtml = totalC > 0
          ? '<span class="ts-comment-badge" title="' + esc(openC + ' open / ' + totalC + ' total comments') + '">' + esc(openC || totalC) + '</span>'
          : '';

        if (!slot || (!slot.subjectName && !slot.subjectCode && !slot.subjectId && !slot.title)) {
          rowHtml += '<td class="ts-slot-cell is-empty' + selectedCls + '" data-slot-key="' + esc(slotKey) + '">—' + badgeHtml + '</td>';
        } else {
          var isLab = String(slot.type || slot.subjectType || '').toLowerCase() === 'lab' || Number(slot.span) > 1;
          var subjLabel = slot.subjectCode ? (slot.subjectCode + (slot.subjectName ? ' · ' + slot.subjectName : '')) : (slot.subjectName || slot.title || 'Class');
          var metaLines = [slot.teacherName || slot.teacher || '', slot.roomName || slot.room || ''].filter(Boolean).join(' · ');
          rowHtml += '<td class="ts-slot-cell' + selectedCls + '" colspan="' + colspan + '" data-slot-key="' + esc(slotKey) + '">' +
            '<div class="ts-slot-card' + (isLab ? ' is-lab' : '') + '">' +
              badgeHtml +
              '<div class="ts-slot-subj">' + esc(subjLabel) + '</div>' +
              '<div class="ts-slot-meta">' + esc(metaLines || (isLab ? 'Lab Block' : 'Scheduled')) + '</div>' +
            '</div>' +
          '</td>';
        }
      }

      rowHtml += '</tr>';
      bodyHtml += rowHtml;
    });

    tbody.innerHTML = bodyHtml;
  }

  function renderCommentsPanel() {
    var panel = el('ts-comments-panel');
    var layout = el('ts-layout');
    var access = (STATE.payload && STATE.payload.access) || {};

    panel.hidden = !STATE.commentsOpen;
    layout.classList.toggle('has-comments', Boolean(STATE.commentsOpen));
    if (!STATE.commentsOpen) return;

    var cls = getActiveClass();
    el('ts-active-anchor-label').textContent = STATE.selectedSlotKey
      ? ((cls ? cls.name + ' · ' : '') + STATE.selectedSlotKey.replace('_', ' Period '))
      : (cls ? cls.name + ' (All Comments)' : 'Entire Workspace');
    el('ts-clear-slot-filter-btn').hidden = !STATE.selectedSlotKey;

    el('ts-comment-composer').hidden = !access.canComment;
    el('ts-comment-ro-note').hidden = Boolean(access.canComment);

    var list = el('ts-comments-list');
    if (!STATE.comments.length) {
      list.innerHTML = '<div class="ts-comment-empty">No comments yet' + (STATE.selectedSlotKey ? ' on this slot' : '') + '.</div>';
      return;
    }

    list.innerHTML = STATE.comments.map(function (c) {
      var isResolved = c.status === 'resolved';
      var anchorLabel = (c.anchor && c.anchor.slotKey)
        ? c.anchor.slotKey.replace('_', ' P')
        : 'Class / Workspace';
      var bodyText = decodeEntities(c.body || '');
      var resolveBtn = access.canComment
        ? '<button type="button" class="ts-resolve-btn" data-resolve-id="' + esc(c._id) + '">' + (isResolved ? 'Reopen' : 'Resolve') + '</button>'
        : '<span>' + (isResolved ? 'Resolved' : 'Open') + '</span>';

      return '<div class="ts-comment-item' + (isResolved ? ' is-resolved' : '') + '">' +
        '<div class="ts-comment-item-top">' +
          '<span class="ts-comment-author">' + esc(c.authorName || 'Muster User') + '</span>' +
          '<span class="ts-comment-anchor">' + esc(anchorLabel) + '</span>' +
        '</div>' +
        '<div class="ts-comment-body">' + esc(bodyText) + '</div>' +
        '<div class="ts-comment-foot">' +
          '<span>' + esc(formatDateTime(c.createdAt)) + '</span>' +
          resolveBtn +
        '</div>' +
      '</div>';
    }).join('');
  }

  async function loadComments() {
    if (!STATE.payload || !STATE.payload.workspace) return;
    var wsId = STATE.payload.workspace._id;
    var shareCode = (STATE.payload.share && STATE.payload.share.shareCode) || STATE.route.shareCode || '';
    var qs = new URLSearchParams({ workspaceId: wsId });
    if (STATE.activeClassId) qs.set('classId', STATE.activeClassId);
    if (STATE.selectedSlotKey) qs.set('slotKey', STATE.selectedSlotKey);
    if (shareCode) qs.set('shareCode', shareCode);

    try {
      var data = await api('GET', '/api/timetable/share/comments?' + qs.toString(), null, { cache: false });
      if (data && data.ok) {
        STATE.comments = Array.isArray(data.comments) ? data.comments : [];
        if (data.countsBySlot) {
          STATE.countsBySlot = data.countsBySlot;
          el('ts-total-comments-count').textContent = String(getTotalCommentsForWorkspace());
        }
        renderMatrix();
        renderCommentsPanel();
      }
    } catch (_) {}
  }

  async function submitComment() {
    var input = el('ts-comment-input');
    var body = (input.value || '').trim();
    if (!body || !STATE.payload || !STATE.payload.workspace) return;
    var btn = el('ts-submit-comment-btn');
    btn.disabled = true;

    try {
      var wsId = STATE.payload.workspace._id;
      var shareCode = (STATE.payload.share && STATE.payload.share.shareCode) || STATE.route.shareCode || '';
      var anchorType = STATE.selectedSlotKey ? 'slot' : (STATE.activeClassId ? 'class' : 'workspace');
      var res = await api('POST', '/api/timetable/share/comments', {
        workspaceId: wsId,
        classId: STATE.activeClassId || null,
        slotKey: STATE.selectedSlotKey || '',
        anchor: {
          type: anchorType,
          classId: STATE.activeClassId || null,
          slotKey: STATE.selectedSlotKey || ''
        },
        body: body,
        shareCode: shareCode
      }, { throwOnError: true });

      if (res && res.ok) {
        input.value = '';
        if (typeof dbToast === 'function') dbToast('Comment posted and synced to Matrix.', 'success');
        await loadComments();
      }
    } catch (err) {
      if (typeof dbToast === 'function') dbToast((err && err.message) || 'Could not post comment', 'danger');
    } finally {
      btn.disabled = false;
    }
  }

  async function toggleResolveComment(commentId) {
    if (!commentId || !STATE.payload || !STATE.payload.workspace) return;
    try {
      var shareCode = (STATE.payload.share && STATE.payload.share.shareCode) || STATE.route.shareCode || '';
      var res = await api('PATCH', '/api/timetable/share/comments/' + encodeURIComponent(commentId) + '/resolve', {
        workspaceId: STATE.payload.workspace._id,
        shareCode: shareCode
      }, { throwOnError: true });
      if (res && res.ok) {
        await loadComments();
      }
    } catch (err) {
      if (typeof dbToast === 'function') dbToast((err && err.message) || 'Failed to update comment status', 'danger');
    }
  }

  function connectLiveSync() {
    if (!STATE.payload || !STATE.payload.workspace || !window.WebSocket) return;
    var tok = '';
    try { tok = sessionStorage.getItem('eams_token') || ''; } catch (_) {}
    if (!tok) return;

    if (STATE.ws) {
      try { STATE.ws.close(); } catch (_) {}
    }

    var proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = proto + '//' + window.location.host + '/ws/timetable';
    var wsId = STATE.payload.workspace._id;

    try {
      var ws = new WebSocket(url, ['bearer.' + tok]);
      STATE.ws = ws;
      ws.addEventListener('open', function () {
        STATE.wsConnected = true;
        var syncPill = el('ts-sync-pill');
        if (syncPill) syncPill.hidden = false;
        try {
          ws.send(JSON.stringify({ type: 'JOIN_DRAFT', workspaceId: wsId, draftId: wsId }));
        } catch (_) {}
      });
      ws.addEventListener('message', function (ev) {
        var msg = null;
        try { msg = JSON.parse(ev.data); } catch (_) { return; }
        if (!msg || !msg.type) return;
        if (msg.type === 'COMMENT_ADDED' || msg.type === 'COMMENT_RESOLVED') {
          loadComments();
        } else if (msg.type === 'OP_BROADCAST' || msg.type === 'SNAPSHOT_APPLIED') {
          loadShareTarget(STATE.route, { silent: true });
        } else if (msg.type === 'ACCESS_REVOKED') {
          showError('Share Access Revoked', (msg && msg.reason) || 'Your share link has been revoked.');
        }
      });
      ws.addEventListener('close', function () {
        STATE.wsConnected = false;
        var syncPill = el('ts-sync-pill');
        if (syncPill) syncPill.hidden = true;
      });
    } catch (_) {}
  }

  function renderIndex(shares) {
    setView('index');
    el('ts-page-title').textContent = 'Shared Timetables';
    el('ts-page-subtitle').textContent = 'Workspaces & classes shared with your Muster account';
    el('ts-access-pill').textContent = (shares && shares.length ? shares.length + ' Active' : '0 Active');
    el('ts-all-shares-btn').hidden = true;

    var grid = el('ts-index-grid');
    if (!shares || !shares.length) {
      grid.innerHTML = '<div class="ts-state-card" style="grid-column:1/-1;margin:16px auto;">' +
        '<h3 class="ts-state-title">No Shared Timetables Yet</h3>' +
        '<p class="ts-state-desc">When a Timetable Coordinator shares a workspace or class with you, your personal share links appear here.</p>' +
      '</div>';
      return;
    }

    grid.innerHTML = shares.map(function (s) {
      var clsNames = (s.classes || []).map(function (c) { return c.name || c.trackId; }).filter(Boolean);
      var scopeText = s.scope === 'workspace' ? 'Entire Workspace' : ('Classes: ' + (clsNames.join(', ') || 'Selected'));
      var lvlLabel = s.level === 'edit' ? 'Edit (Matrix)' : (s.level === 'comment' ? 'Comment (Linked)' : 'View Only');
      return '<article class="ts-share-card">' +
        '<div class="ts-share-card-top">' +
          '<div class="ts-share-card-title">' + esc((s.workspace && s.workspace.name) || 'Shared Workspace') + '</div>' +
          '<span class="ts-badge ts-badge-dept">' + esc(lvlLabel) + '</span>' +
        '</div>' +
        '<div class="ts-share-card-meta">' +
          esc([(s.workspace && s.workspace.deptName), scopeText].filter(Boolean).join(' · ')) +
          '<br>Shared by ' + esc((s.sharedBy && s.sharedBy.name) || 'Coordinator') + ' · Expires ' + esc(formatDateShort(s.expiresAt)) +
        '</div>' +
        '<div>' +
          '<a class="ts-btn ts-btn-primary" href="' + esc(typeof safeHref === 'function' ? safeHref(s.shareUrl || '/timetable/share') : '/timetable/share') + '">Open Timetable</a>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  async function loadShareTarget(route, opts) {
    opts = opts || {};
    if (!opts.silent) setView('loading');
    var shareCode = route.shareCode || '';
    var url = '';

    if (route.kind === 'index') {
      url = '/api/timetable/share/mine';
    } else if (route.kind === 'workspace') {
      url = '/api/timetable/share/workspace/' + encodeURIComponent(route.refId) + (shareCode ? '?shareCode=' + encodeURIComponent(shareCode) : '');
    } else if (route.kind === 'class') {
      url = '/api/timetable/share/class/' + encodeURIComponent(route.refId) + (shareCode ? '?shareCode=' + encodeURIComponent(shareCode) : '');
    } else {
      url = '/api/timetable/share/code/' + encodeURIComponent(shareCode);
    }

    try {
      var data = await api('GET', url, null, { cache: false, throwOnError: true });
      if (route.kind === 'index') {
        renderIndex((data && data.shares) || []);
        return;
      }

      STATE.payload = data;
      STATE.countsBySlot = (data && data.commentCounts) || {};
      if (!STATE.activeClassId || !(data.classes || []).some(function (c) { return String(c._id) === String(STATE.activeClassId); })) {
        STATE.activeClassId = data.selectedClassId || (data.classes && data.classes[0] && data.classes[0]._id) || null;
      }

      setView('workspace');
      renderHeaderAndMeta();
      renderClassBar();
      renderMatrix();

      if (data.access && data.access.canComment && !opts.silent) {
        STATE.commentsOpen = true;
      }
      await loadComments();
      if (!opts.silent) connectLiveSync();
    } catch (err) {
      var msg = (err && err.message) || 'You do not have permission to open this share link.';
      showError('Shared Timetable Unavailable', msg);
    }
  }

  function bindEvents() {
    el('ts-class-bar').addEventListener('click', function (ev) {
      var btn = ev.target.closest('[data-class-id]');
      if (!btn) return;
      STATE.activeClassId = btn.getAttribute('data-class-id');
      STATE.selectedSlotKey = '';
      renderClassBar();
      renderMatrix();
      if (STATE.commentsOpen) loadComments();
    });

    el('ts-matrix-tbody').addEventListener('click', function (ev) {
      var cell = ev.target.closest('[data-slot-key]');
      if (!cell) return;
      STATE.selectedSlotKey = cell.getAttribute('data-slot-key') || '';
      STATE.commentsOpen = true;
      renderMatrix();
      loadComments();
    });

    el('ts-toggle-comments-btn').addEventListener('click', function () {
      STATE.commentsOpen = !STATE.commentsOpen;
      if (STATE.commentsOpen) loadComments();
      else renderCommentsPanel();
    });

    el('ts-close-comments-btn').addEventListener('click', function () {
      STATE.commentsOpen = false;
      renderCommentsPanel();
    });

    el('ts-clear-slot-filter-btn').addEventListener('click', function () {
      STATE.selectedSlotKey = '';
      renderMatrix();
      loadComments();
    });

    el('ts-refresh-btn').addEventListener('click', function () {
      if (STATE.route) loadShareTarget(STATE.route);
    });

    el('ts-submit-comment-btn').addEventListener('click', submitComment);

    el('ts-comments-list').addEventListener('click', function (ev) {
      var btn = ev.target.closest('[data-resolve-id]');
      if (!btn) return;
      toggleResolveComment(btn.getAttribute('data-resolve-id'));
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var tok = '';
    try { tok = sessionStorage.getItem('eams_token') || ''; } catch (_) {}
    if (!tok) {
      var back = window.MusterRoute && window.MusterRoute.safeReturn
        ? window.MusterRoute.safeReturn(window.location.pathname + window.location.search)
        : (window.location.pathname + window.location.search);
      window.location.replace('/' + (back ? '?next=' + encodeURIComponent(back) : ''));
      return;
    }

    bindEvents();
    STATE.route = parseShareRoute();
    loadShareTarget(STATE.route);
  });
})();
