(function (global) {
  'use strict';

  const VERSION_TTL_MS = 20 * 24 * 60 * 60 * 1000;

  const state = {
    isOpen: false,
    loading: false,
    error: '',
    workspaceId: null,
    workspaceHint: null,
    isMain: false,
    focusClassId: '',
    focusClassName: '',
    tab: 'details', // 'details' | 'history' | 'versions'
    clashFilter: 'all', // 'all' | 'faculty' | 'room' | 'other'
    clashScopeAll: false,
    historyClassId: '',
    historyQuery: '',
    selectedVersionIds: [],
    compareClassId: '',
    data: null,
    callbacks: {},
    keyHandlerBound: false
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function initialsOf(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function formatDateTime(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
  }

  function formatShortDate(val) {
    if (!val) return '';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }

  function formatTimeOnly(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  }

  function formatMinutes(min) {
    const n = Number(min);
    if (!Number.isFinite(n) || n < 0) return '';
    const h24 = Math.floor(n / 60);
    const m = n % 60;
    const ampm = h24 >= 12 ? 'PM' : 'AM';
    const h12 = (h24 % 12) || 12;
    return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
  }

  function notifyUser(msg, type = 'info') {
    if (typeof global.showToast === 'function') {
      global.showToast(msg, type);
    } else if (typeof global.notify === 'function') {
      global.notify(msg, type);
    }
  }

  async function requestJson(method, path, body) {
    const url = path.startsWith('/api') ? path : `/api${path.startsWith('/') ? '' : '/'}${path}`;
    if (typeof global.apiCall === 'function') {
      return global.apiCall(method, url.replace(/^\/api/, ''), body, { silent: true });
    }
    const headers = { 'Content-Type': 'application/json' };
    const tok = typeof global.getToken === 'function' ? global.getToken() : '';
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin'
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json?.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = json?.code;
      throw err;
    }
    return json;
  }

  function confirmDialog({ title, eyebrow, message, hint = '', confirmText = 'Confirm', danger = false }) {
    return new Promise(resolve => {
      const bg = document.createElement('div');
      bg.className = 'modal-bg open tt-wsd-submodal';
      bg.innerHTML = `
        <div class="modal tt-hub-dialog" style="max-width:440px;">
          <div class="modal-hd">
            <div class="tt-hub-dialog-head">
              <div class="tt-hub-dialog-ico ${danger ? 'is-danger' : ''}">
                <re-icon icon="${danger ? 'alert-triangle' : 'info-circle'}" size="20"></re-icon>
              </div>
              <div>
                <span class="modal-eyebrow">${esc(eyebrow || 'CONFIRM')}</span>
                <h2 class="modal-title">${esc(title || 'Confirm action')}</h2>
              </div>
            </div>
            <button type="button" class="modal-close" data-wsd-cancel aria-label="Close">&times;</button>
          </div>
          <div class="modal-body">
            <p class="tt-hub-dialog-msg">${esc(message)}</p>
            ${hint ? `<p class="tt-hub-dialog-hint">${esc(hint)}</p>` : ''}
          </div>
          <div class="modal-ft">
            <button type="button" class="btn-out" data-wsd-cancel>Cancel</button>
            <button type="button" class="${danger ? 'btn-dan' : 'btn-pri'}" data-wsd-ok>${esc(confirmText)}</button>
          </div>
        </div>`;
      const finish = val => {
        document.removeEventListener('keydown', onKey);
        bg.remove();
        resolve(val);
      };
      const onKey = e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          finish(false);
        }
      };
      bg.addEventListener('click', e => {
        if (e.target === bg || e.target.closest('[data-wsd-cancel]')) return finish(false);
        if (e.target.closest('[data-wsd-ok]')) return finish(true);
      });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(bg);
    });
  }

  function versionLabel(v) {
    if (v?.label) return v.label;
    const d = v?.startedAt ? new Date(v.startedAt) : null;
    if (!d || Number.isNaN(d.getTime())) return 'Snapshot';
    return `${d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })} snapshot`;
  }

  function versionStatsText(v) {
    const st = v?.stats || {};
    const parts = [];
    if (st.added) parts.push(`+${st.added} added`);
    if (st.changed) parts.push(`${st.changed} changed`);
    if (st.moved) parts.push(`${st.moved} moved`);
    if (st.removed) parts.push(`${st.removed} removed`);
    if (st.comments) parts.push(`${st.comments} comment${st.comments === 1 ? '' : 's'}`);
    if (st.autogen) parts.push(`${st.autogen} autogen`);
    return parts.length ? parts.join(' · ') : `${v?.opCount || 0} action${v?.opCount === 1 ? '' : 's'}`;
  }

  function versionExpiryText(v) {
    if (v && (v.pinned || v.isPermanent)) return 'Saved permanently';
    const expMs = v?.expiresAt
      ? new Date(v.expiresAt).getTime()
      : (v?.startedAt ? new Date(v.startedAt).getTime() + VERSION_TTL_MS : 0);
    if (!expMs) return 'Expires in 20d';
    const diffMs = expMs - Date.now();
    if (diffMs <= 0) return 'Expiring soon';
    const days = Math.ceil(diffMs / 86400000);
    if (days > 1) return `Expires in ${days}d`;
    const hrs = Math.max(1, Math.ceil(diffMs / 3600000));
    return `Expires in ${hrs}h`;
  }

  function clashKindGroup(c) {
    const k = String(c?.kind || c?.type || '').toLowerCase();
    if (k.includes('faculty') || k.includes('teacher') || k.includes('unavail')) return 'faculty';
    if (k.includes('room')) return 'room';
    return 'other';
  }

  function clashKindLabel(c) {
    const k = String(c?.kind || c?.type || '').toLowerCase();
    if (k === 'faculty' || k === 'teacher') return 'Faculty Clash';
    if (k === 'room') return 'Room Clash';
    if (k === 'unregistered_room') return 'Unregistered Room';
    if (k === 'room_ineligible' || k === 'room_type') return 'Room Type Mismatch';
    if (k === 'room_capacity') return 'Capacity Exceeded';
    if (k === 'teacher_unavailable') return 'Faculty Unavailable';
    if (k === 'span_overlap' || k === 'span') return 'Span / Timing Clash';
    if (k === 'unresolved') return 'Unresolved Reference';
    return 'Schedule Conflict';
  }

  function historyTypeBadge(h) {
    const t = String(h?.type || h?.entryType || 'edit').toLowerCase();
    const k = String(h?.kind || '').toLowerCase();
    if (h?.entryType === 'commit') return { label: 'Commit', cls: 'is-commit' };
    if (h?.entryType === 'checkpoint') return { label: 'Checkpoint', cls: 'is-checkpoint' };
    if (k === 'undo') return { label: 'Undo', cls: 'is-undo' };
    if (k === 'redo') return { label: 'Redo', cls: 'is-redo' };
    if (t === 'restore') return { label: 'Restore', cls: 'is-restore' };
    if (t.startsWith('autogen')) return { label: 'AutoGen', cls: 'is-autogen' };
    if (t === 'move') return { label: 'Move', cls: 'is-move' };
    if (t === 'delete' || t === 'clear') return { label: 'Delete', cls: 'is-danger' };
    if (t === 'comment') return { label: 'Comment', cls: 'is-warn' };
    return { label: 'Edit', cls: 'is-edit' };
  }

  function ensureShell() {
    let backdrop = document.getElementById('tt-wsd-backdrop');
    if (backdrop) return backdrop;

    backdrop = document.createElement('div');
    backdrop.id = 'tt-wsd-backdrop';
    backdrop.className = 'tt-wsd-backdrop';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <aside id="tt-wsd-drawer" class="tt-wsd-drawer" role="dialog" aria-modal="true" aria-labelledby="tt-wsd-title">
        <div id="tt-wsd-content" class="tt-wsd-shell"></div>
      </aside>`;

    document.body.appendChild(backdrop);

    backdrop.addEventListener('click', e => {
      if (e.target === backdrop) close();
    });

    const drawer = backdrop.querySelector('#tt-wsd-drawer');
    drawer.addEventListener('click', onDrawerClick);
    drawer.addEventListener('change', onDrawerChange);
    drawer.addEventListener('input', onDrawerInput);

    if (!state.keyHandlerBound) {
      state.keyHandlerBound = true;
      document.addEventListener('keydown', e => {
        if (!state.isOpen || e.key !== 'Escape') return;
        // Let any top-level submodal / share modal handle Escape first
        if (document.querySelector('.tt-wsd-submodal') || document.querySelector('#tt-share-modal-bg.open, #tt-share-modal-bg:not([hidden])')) {
          return;
        }
        close();
      });
    }

    return backdrop;
  }

  function renderHeader(ws) {
    const name = state.isMain ? 'Default Workspace' : (ws?.name || state.workspaceHint?.name || 'Workspace');
    const trackId = ws?.trackId || state.workspaceHint?.trackId || '';
    const statusText = state.isMain
      ? 'Main Default'
      : (ws?.status === 'archived' ? 'Archived' : (ws?.isAutogenOnly ? 'AutoGen Option' : 'Open'));
    const focusName = state.focusClassName || (state.data?.classes || []).find(c => String(c.classId) === String(state.focusClassId))?.className || '';

    return `
      <header class="tt-wsd-hd">
        <div class="tt-wsd-hd-main">
          <div class="tt-wsd-ico" aria-hidden="true">
            <re-icon icon="${state.isMain ? 'layers' : 'folder'}" size="18"></re-icon>
          </div>
          <div class="tt-wsd-hd-txt">
            <h2 id="tt-wsd-title" class="tt-wsd-title" title="${esc(name)}">${esc(name)}</h2>
            <div class="tt-wsd-sub">
              ${trackId ? `<code class="tt-wsd-track">${esc(trackId)}</code>` : ''}
              <span class="tt-wsd-status ${state.isMain ? 'is-main' : ''}">${esc(statusText)}</span>
            </div>
          </div>
        </div>
        <div class="tt-wsd-hd-btns">
          <button type="button" class="tt-wsd-icon-btn" data-wsd-action="refresh" title="Refresh details" aria-label="Refresh details" ${state.loading ? 'disabled' : ''}>
            <re-icon icon="refresh" size="15"></re-icon>
          </button>
          <button type="button" class="tt-wsd-icon-btn" data-wsd-action="close" title="Close details" aria-label="Close details">
            <re-icon icon="x" size="16"></re-icon>
          </button>
        </div>
      </header>
      ${state.focusClassId && focusName ? `
        <div class="tt-wsd-focus-bar">
          <span><re-icon icon="info-circle" size="13"></re-icon> Class focus: <b>${esc(focusName)}</b></span>
          <button type="button" class="tt-wsd-link-btn" data-wsd-action="clear-focus">Show whole workspace</button>
        </div>
      ` : ''}`;
  }

  function renderTabs() {
    const d = state.data || {};
    const clashesCount = Number(d.clashSummary?.total ?? (d.clashes || []).length ?? 0);
    const historyCount = (d.history || []).length;
    const versionsCount = (d.versions || []).length;
    const canViewVersions = d.capabilities ? d.capabilities.canViewVersions !== false : true;
    const activeTab = state.tab;

    return `
      <nav class="tt-wsd-tabs" role="tablist" aria-label="Workspace details sections">
        <button type="button" role="tab" aria-selected="${activeTab === 'details'}" class="tt-wsd-tab ${activeTab === 'details' ? 'is-active' : ''}" data-wsd-tab="details">
          <span>Details</span>
          ${clashesCount > 0 ? `<span class="tt-wsd-tab-badge is-alert">${clashesCount}</span>` : ''}
        </button>
        <button type="button" role="tab" aria-selected="${activeTab === 'history'}" class="tt-wsd-tab ${activeTab === 'history' ? 'is-active' : ''}" data-wsd-tab="history">
          <span>History</span>
          ${historyCount > 0 ? `<span class="tt-wsd-tab-badge">${historyCount}</span>` : ''}
        </button>
        ${canViewVersions ? `
          <button type="button" role="tab" aria-selected="${activeTab === 'versions'}" class="tt-wsd-tab ${activeTab === 'versions' ? 'is-active' : ''}" data-wsd-tab="versions">
            <span>Versions</span>
            ${versionsCount > 0 ? `<span class="tt-wsd-tab-badge">${versionsCount}</span>` : ''}
          </button>
        ` : ''}
      </nav>`;
  }

  function renderDetailsTab() {
    const d = state.data || {};
    const ws = d.workspace || {};
    const summary = d.summary || {};
    const allClashes = d.clashes || [];
    const caps = d.capabilities || {};
    const sharedUsers = d.sharedUsers || [];
    const pendingCount = Number(d.pendingRequestsCount || 0);

    // Filter clashes if focused class active & user hasn't clicked "Show all workspace clashes"
    const scopedClashes = (state.focusClassId && !state.clashScopeAll)
      ? allClashes.filter(c => String(c.classId || '') === String(state.focusClassId) || String(c.otherClassId || '') === String(state.focusClassId))
      : allClashes;

    const facCount = scopedClashes.filter(c => clashKindGroup(c) === 'faculty').length;
    const roomCount = scopedClashes.filter(c => clashKindGroup(c) === 'room').length;
    const otherCount = scopedClashes.length - facCount - roomCount;

    const visibleClashes = state.clashFilter === 'all'
      ? scopedClashes
      : scopedClashes.filter(c => clashKindGroup(c) === state.clashFilter);

    const hardCount = scopedClashes.filter(c => c.severity === 'hard').length;
    const softWarnCount = scopedClashes.length - hardCount;
    const classesMap = new Map((d.classes || []).map(c => [String(c.classId), c]));

    // Overview card (light green/neutral health card inspired by Drive Details card header)
    const healthOk = scopedClashes.length === 0;
    const overviewHtml = `
      <section class="tt-wsd-sec tt-wsd-overview-sec">
        <div class="tt-wsd-overview ${healthOk ? 'is-clean' : (hardCount > 0 ? 'is-hard' : 'is-warn')}">
          <div class="tt-wsd-overview-top">
            <span class="tt-wsd-health-pill ${healthOk ? 'is-clean' : (hardCount > 0 ? 'is-hard' : 'is-warn')}">
              <re-icon icon="${healthOk ? 'check-circle' : 'alert-triangle'}" size="14"></re-icon>
              <span>${healthOk ? 'No Clashes Detected' : `${hardCount > 0 ? `${hardCount} Hard` : ''}${hardCount > 0 && softWarnCount > 0 ? ' · ' : ''}${softWarnCount > 0 ? `${softWarnCount} Warning` : ''}`}</span>
            </span>
            ${scopedClashes.length > 0 ? `<button type="button" class="tt-wsd-link-btn" data-wsd-action="jump-clashes">View list</button>` : ''}
          </div>
          <div class="tt-wsd-metrics">
            <div class="tt-wsd-metric"><b>${Number(summary.editedClasses || 0)}/${Number(summary.totalClasses || 0)}</b><span>Classes Edited</span></div>
            <div class="tt-wsd-metric"><b>${Number(summary.totalSlots || 0)}</b><span>Scheduled Slots</span></div>
            <div class="tt-wsd-metric"><b>${Number(sharedUsers.length || 1)}</b><span>People &amp; Depts</span></div>
          </div>
        </div>
      </section>`;

    // Clashes section
    const clashesHtml = `
      <section class="tt-wsd-sec" id="tt-wsd-clashes-sec">
        <div class="tt-wsd-sec-hd">
          <h3 class="tt-wsd-sec-title">Clashes</h3>
          <div class="tt-wsd-sec-pills">
            ${scopedClashes.length === 0
              ? '<span class="tt-wsd-pill is-clean">0</span>'
              : `${hardCount ? `<span class="tt-wsd-pill is-hard">${hardCount} Hard</span>` : ''}${softWarnCount ? `<span class="tt-wsd-pill is-warn">${softWarnCount} Warn</span>` : ''}`
            }
          </div>
        </div>

        ${state.focusClassId && allClashes.length !== scopedClashes.length ? `
          <div class="tt-wsd-inline-note">
            <span>Showing clashes involving focused class (${scopedClashes.length} of ${allClashes.length} total).</span>
            <button type="button" class="tt-wsd-link-btn" data-wsd-action="toggle-clash-scope">${state.clashScopeAll ? 'Focused class only' : 'Show all workspace'}</button>
          </div>
        ` : ''}

        ${scopedClashes.length > 0 ? `
          <div class="tt-wsd-filter-row" role="group" aria-label="Filter clashes by category">
            <button type="button" class="tt-wsd-chip ${state.clashFilter === 'all' ? 'is-active' : ''}" data-clash-filter="all">All (${scopedClashes.length})</button>
            <button type="button" class="tt-wsd-chip ${state.clashFilter === 'faculty' ? 'is-active' : ''}" data-clash-filter="faculty">Faculty (${facCount})</button>
            <button type="button" class="tt-wsd-chip ${state.clashFilter === 'room' ? 'is-active' : ''}" data-clash-filter="room">Room (${roomCount})</button>
            ${otherCount > 0 ? `<button type="button" class="tt-wsd-chip ${state.clashFilter === 'other' ? 'is-active' : ''}" data-clash-filter="other">Other (${otherCount})</button>` : ''}
          </div>
        ` : ''}

        ${visibleClashes.length === 0 ? `
          <div class="tt-wsd-empty-ok">
            <re-icon icon="check-circle" size="18"></re-icon>
            <div>
              <b>${scopedClashes.length === 0 ? 'All clear — zero clashes' : 'No clashes in this filter'}</b>
              <p>${scopedClashes.length === 0
                ? (state.isMain && Number(summary.editedClasses || 0) === 0
                  ? 'No local edits yet; unedited classes follow live Production.'
                  : 'Faculty, room, capacity, and cross-workspace schedules are conflict-free.')
                : 'Try switching back to All to inspect other conflict categories.'}</p>
            </div>
          </div>
        ` : `
          <div class="tt-wsd-clash-list">
            ${visibleClashes.map(c => {
              const sevCls = c.severity === 'hard' ? 'is-hard' : (c.severity === 'soft' ? 'is-soft' : 'is-warn');
              const sevTxt = c.severity === 'hard' ? 'HARD' : (c.severity === 'soft' ? 'SOFT' : 'WARN');
              const timeStr = (c.startMin != null && c.endMin != null)
                ? `${formatMinutes(c.startMin)}–${formatMinutes(c.endMin)}`
                : '';
              const slotTag = [c.day, c.period ? `P${c.period}` : '', timeStr].filter(Boolean).join(' · ');
              const canJump = Boolean(c.classId && classesMap.has(String(c.classId)) && typeof state.callbacks.onOpenClass === 'function');
              return `
                <article class="tt-wsd-clash-card ${sevCls}">
                  <div class="tt-wsd-clash-top">
                    <span class="tt-wsd-sev ${sevCls}">${sevTxt}</span>
                    <span class="tt-wsd-clash-kind">${esc(clashKindLabel(c))}</span>
                    <span class="tt-wsd-layer-tag">${esc(c.layerLabel || c.layer || '')}</span>
                  </div>
                  ${slotTag ? `<div class="tt-wsd-clash-time"><re-icon icon="clock" size="12"></re-icon> <span>${esc(slotTag)}</span></div>` : ''}
                  <p class="tt-wsd-clash-msg">${esc(c.message)}</p>
                  <div class="tt-wsd-clash-meta">
                    ${c.className ? `<span class="tt-wsd-mini-tag">${esc(c.className)}${c.otherClassName ? ` ↔ ${esc(c.otherClassName)}` : ''}</span>` : ''}
                    ${c.teacherName ? `<span class="tt-wsd-mini-tag"><re-icon icon="user" size="11"></re-icon> ${esc(c.teacherName)}</span>` : ''}
                    ${c.roomName ? `<span class="tt-wsd-mini-tag">${esc(c.roomName)}</span>` : ''}
                  </div>
                  ${canJump ? `
                    <div class="tt-wsd-clash-foot">
                      <button type="button" class="tt-wsd-link-btn" data-open-clash-class="${esc(c.classId)}">Open ${esc(c.className || 'class')} →</button>
                    </div>
                  ` : ''}
                </article>`;
            }).join('')}
          </div>
        `}
      </section>`;

    // Shared Users ("Who has access" — matching Google Drive reference format)
    const externalCount = sharedUsers.filter(u => !u.isOwner).length;
    const accessSummary = externalCount === 0
      ? 'Private to you'
      : `Shared with ${externalCount} collaborator${externalCount === 1 ? '' : 's'} / dept${externalCount === 1 ? '' : 's'}`;
    const visibleAvatars = sharedUsers.slice(0, 6);
    const overflowAvatars = Math.max(0, sharedUsers.length - visibleAvatars.length);

    const accessHtml = `
      <section class="tt-wsd-sec">
        <div class="tt-wsd-sec-hd">
          <h3 class="tt-wsd-sec-title">Who has access</h3>
          ${pendingCount > 0 ? `<span class="tt-wsd-pill is-warn">${pendingCount} pending</span>` : ''}
        </div>

        <div class="tt-wsd-avatar-strip" aria-label="People with access">
          ${visibleAvatars.map(u => `
            <span class="tt-wsd-av ${u.isOwner ? 'is-owner' : (u.targetType === 'dept' ? 'is-dept' : '')}" title="${esc(u.name)} (${esc(u.roleLabel)})">
              ${esc(u.targetType === 'dept' ? 'DEPT' : initialsOf(u.name))}
            </span>
          `).join('')}
          ${overflowAvatars > 0 ? `<span class="tt-wsd-av is-more">+${overflowAvatars}</span>` : ''}
        </div>

        <p class="tt-wsd-access-caption">${esc(accessSummary)}</p>

        <div class="tt-wsd-access-list">
          ${sharedUsers.map(u => {
            const roleCls = u.isOwner ? 'is-owner' : (u.level === 'editor' ? 'is-editor' : (u.level === 'commenter' ? 'is-comment' : 'is-view'));
            const extraBits = [
              u.scopeLabel && !u.isOwner ? u.scopeLabel : '',
              u.expiresAt ? `Until ${formatShortDate(u.expiresAt)}` : '',
              u.isAuto ? 'Auto' : ''
            ].filter(Boolean);
            return `
              <div class="tt-wsd-access-row">
                <span class="tt-wsd-row-av ${u.isOwner ? 'is-owner' : (u.targetType === 'dept' ? 'is-dept' : '')}">
                  ${esc(u.targetType === 'dept' ? 'DEPT' : initialsOf(u.name))}
                </span>
                <div class="tt-wsd-row-info">
                  <div class="tt-wsd-row-name">${esc(u.name)}</div>
                  <div class="tt-wsd-row-sub">${esc(u.subtext || '')}</div>
                  ${extraBits.length ? `<div class="tt-wsd-row-tags">${extraBits.map(b => `<span>${esc(b)}</span>`).join(' · ')}</div>` : ''}
                </div>
                <span class="tt-wsd-role-pill ${roleCls}">${esc(u.roleLabel)}</span>
              </div>`;
          }).join('')}
        </div>

        ${(caps.canManageAccess || caps.canShare || typeof state.callbacks.onOpenShare === 'function' || global.TimetableShare) ? `
          <div class="tt-wsd-access-cta">
            ${(caps.canManageAccess || caps.canShare)
              ? `<button type="button" class="tt-wsd-manage-btn" data-wsd-action="manage-access">
                  <re-icon icon="users" size="14"></re-icon>
                  <span>Manage access</span>
                </button>`
              : `<span class="tt-wsd-muted-note"><re-icon icon="lock" size="12"></re-icon> Managed by workspace coordinator</span>`}
          </div>
        ` : ''}
      </section>`;

    // Properties section
    const ownerName = d.owner?.name || ws.createdByName || '—';
    const wsTypeLabel = state.isMain ? 'Default Workspace' : (ws.isAutogenOnly ? 'AutoGen Option' : 'Development Workspace');
    const semYear = [ws.academicYear, ws.semester ? `Sem ${ws.semester}` : ''].filter(Boolean).join(' · ') || '—';

    const propsHtml = `
      <section class="tt-wsd-sec">
        <div class="tt-wsd-sec-hd">
          <h3 class="tt-wsd-sec-title">Workspace details</h3>
        </div>
        <dl class="tt-wsd-props">
          <div><dt>Track ID</dt><dd><code>${esc(ws.trackId || '—')}</code></dd></div>
          <div><dt>Type</dt><dd>${esc(wsTypeLabel)}</dd></div>
          <div><dt>Department</dt><dd>${esc(ws.deptName || ws.deptCode || '—')}</dd></div>
          <div><dt>Term</dt><dd>${esc(semYear)}</dd></div>
          <div><dt>Owner</dt><dd>${esc(ownerName)}</dd></div>
          <div><dt>Last Activity</dt><dd>${esc(formatDateTime(ws.lastActivityAt || ws.updatedAt))}</dd></div>
          <div><dt>Created</dt><dd>${esc(formatDateTime(ws.createdAt))}</dd></div>
        </dl>
      </section>`;

    return overviewHtml + clashesHtml + accessHtml + propsHtml;
  }

  function renderHistoryTab() {
    const d = state.data || {};
    const classes = d.classes || [];
    const rawHistory = d.history || [];

    const activeClassFilter = state.historyClassId || '';
    const q = state.historyQuery.trim().toLowerCase();

    const filtered = rawHistory.filter(h => {
      if (activeClassFilter && String(h.classId || '') !== String(activeClassFilter)) {
        return false;
      }
      if (q) {
        const hay = `${h.actionLabel || ''} ${h.actorName || ''} ${h.className || ''} ${h.slotKey || ''} ${h.type || ''} ${h.trackId || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return `
      <section class="tt-wsd-sec">
        <div class="tt-wsd-toolbar">
          <div class="tt-wsd-search-wrap">
            <re-icon icon="search" size="13"></re-icon>
            <input type="search" id="tt-wsd-hist-search" class="tt-wsd-input" placeholder="Search actions, faculty, slots..." value="${esc(state.historyQuery)}" aria-label="Filter history">
          </div>
          <select id="tt-wsd-hist-class" class="tt-wsd-select" aria-label="Filter history by class">
            <option value="">All classes (${classes.length})</option>
            ${classes.map(c => `<option value="${esc(c.classId)}" ${String(activeClassFilter) === String(c.classId) ? 'selected' : ''}>${esc(c.className)}</option>`).join('')}
          </select>
        </div>

        ${filtered.length === 0 ? `
          <div class="tt-wsd-empty-state">
            <re-icon icon="history" size="26"></re-icon>
            <b>No activity recorded${q || activeClassFilter ? ' matching filter' : ' yet'}</b>
            <p>${q || activeClassFilter ? 'Clear search or switch class filter to inspect full history.' : 'Slot edits, moves, undo/redo steps, checkpoints, and commits will appear here.'}</p>
          </div>
        ` : `
          <div class="tt-wsd-timeline">
            ${filtered.map(h => {
              const badge = historyTypeBadge(h);
              return `
                <article class="tt-wsd-hist-item">
                  <div class="tt-wsd-hist-dot ${badge.cls}" aria-hidden="true"></div>
                  <div class="tt-wsd-hist-body">
                    <div class="tt-wsd-hist-top">
                      <span class="tt-wsd-hist-badge ${badge.cls}">${esc(badge.label)}</span>
                      ${h.seq ? `<span class="tt-wsd-seq">#${Number(h.seq)}</span>` : (h.trackId ? `<code class="tt-wsd-seq">${esc(h.trackId)}</code>` : '')}
                      <span class="tt-wsd-hist-time">${esc(formatDateTime(h.timestamp))}</span>
                    </div>
                    <div class="tt-wsd-hist-msg">${esc(h.actionLabel || 'Action recorded')}</div>
                    <div class="tt-wsd-hist-meta">
                      <span class="tt-wsd-actor"><span class="tt-wsd-actor-av">${esc(initialsOf(h.actorName))}</span> ${esc(h.actorName || 'Coordinator')}</span>
                      ${h.className ? `<span class="tt-wsd-mini-tag">${esc(h.className)}</span>` : ''}
                      ${h.slotKey ? `<span class="tt-wsd-mini-tag">${esc(String(h.slotKey).replace('_', ' P'))}</span>` : ''}
                    </div>
                  </div>
                </article>`;
            }).join('')}
          </div>
        `}
      </section>`;
  }

  function renderVersionsTab() {
    const d = state.data || {};
    const caps = d.capabilities || {};
    const classes = d.classes || [];
    const versions = d.versions || [];

    if (caps.canViewVersions === false) {
      return `
        <section class="tt-wsd-sec">
          <div class="tt-wsd-empty-state">
            <re-icon icon="lock" size="26"></re-icon>
            <b>Version history is restricted</b>
            <p>Full workspace version snapshots are available to Timetable Coordinators, HoDs, and authorized editors.</p>
          </div>
        </section>`;
    }

    const activeCompareClassId = state.compareClassId || state.focusClassId || (classes[0]?.classId ? String(classes[0].classId) : '');
    const selectedSet = new Set(state.selectedVersionIds.map(String));

    return `
      <section class="tt-wsd-sec">
        <div class="tt-wsd-info-banner">
          <re-icon icon="clock" size="14"></re-icon>
          <span>Automatic 30-minute snapshots expire after 20 days unless saved permanently.</span>
        </div>

        ${versions.length >= 2 && classes.length > 0 ? `
          <div class="tt-wsd-ver-toolbar">
            <select id="tt-wsd-ver-class" class="tt-wsd-select" aria-label="Class to compare versions">
              ${classes.map(c => `<option value="${esc(c.classId)}" ${String(activeCompareClassId) === String(c.classId) ? 'selected' : ''}>Compare: ${esc(c.className)}</option>`).join('')}
            </select>
            <button type="button" class="btn-out tt-wsd-sm-btn" data-wsd-action="compare-versions" ${selectedSet.size !== 2 ? 'disabled' : ''}>
              Compare (${selectedSet.size}/2)
            </button>
          </div>
        ` : ''}

        ${versions.length === 0 ? `
          <div class="tt-wsd-empty-state">
            <re-icon icon="clock" size="26"></re-icon>
            <b>No snapshots yet</b>
            <p>Snapshots are created automatically every 30 minutes of editing in the Matrix.</p>
          </div>
        ` : `
          <div class="tt-wsd-ver-list">
            ${versions.map(v => {
              const vid = String(v._id);
              const isPerm = Boolean(v.pinned || v.isPermanent);
              const isChecked = selectedSet.has(vid);
              const authors = (v.authors || []).map(a => a.name).filter(Boolean).join(', ') || 'Coordinator';
              const cNames = (v.classNames || []).slice(0, 3);
              const extraClasses = Math.max(0, (v.classNames || []).length - cNames.length);
              return `
                <article class="tt-wsd-ver-card ${isChecked ? 'is-selected' : ''}">
                  <div class="tt-wsd-ver-top">
                    <label class="tt-wsd-ver-check">
                      ${versions.length >= 2 ? `<input type="checkbox" class="tt-wsd-ver-cb" value="${esc(vid)}" ${isChecked ? 'checked' : ''} aria-label="Select ${esc(versionLabel(v))} to compare">` : ''}
                      <span class="tt-wsd-ver-title">${esc(versionLabel(v))}</span>
                    </label>
                    <span class="tt-wsd-pill ${isPerm ? 'is-clean' : ''}">${esc(versionExpiryText(v))}</span>
                  </div>
                  <div class="tt-wsd-ver-stats">${esc(versionStatsText(v))}</div>
                  <div class="tt-wsd-ver-meta">
                    <span><re-icon icon="user" size="11"></re-icon> ${esc(authors)}</span>
                    <span>${esc(formatDateTime(v.endedAt || v.startedAt))}</span>
                  </div>
                  ${cNames.length ? `
                    <div class="tt-wsd-ver-classes">
                      ${cNames.map(cn => `<span class="tt-wsd-mini-tag">${esc(cn)}</span>`).join('')}
                      ${extraClasses > 0 ? `<span class="tt-wsd-mini-tag">+${extraClasses}</span>` : ''}
                    </div>
                  ` : ''}
                  <div class="tt-wsd-ver-actions">
                    <button type="button" class="btn-out tt-wsd-xs-btn" data-ver-inspect="${esc(vid)}">
                      <re-icon icon="eye" size="12"></re-icon> Inspect
                    </button>
                    ${caps.canRestoreVersion ? `
                      <button type="button" class="btn-out tt-wsd-xs-btn" data-ver-restore="${esc(vid)}">
                        <re-icon icon="rotate-ccw" size="12"></re-icon> Revert
                      </button>
                    ` : ''}
                    ${caps.canSaveVersion && !isPerm ? `
                      <button type="button" class="btn-out tt-wsd-xs-btn" data-ver-save="${esc(vid)}">
                        <re-icon icon="save" size="12"></re-icon> Save
                      </button>
                    ` : ''}
                    ${v.canDelete ? `
                      <button type="button" class="btn-out tt-wsd-xs-btn is-danger" data-ver-delete="${esc(vid)}">
                        <re-icon icon="trash2" size="12"></re-icon> Delete
                      </button>
                    ` : ''}
                  </div>
                </article>`;
            }).join('')}
          </div>
        `}
      </section>`;
  }

  function renderBody() {
    if (state.loading && !state.data) {
      return `
        <div class="tt-wsd-loading">
          <div class="tt-wsd-skel"></div>
          <div class="tt-wsd-skel is-short"></div>
          <div class="tt-wsd-skel"></div>
        </div>`;
    }
    if (state.error && !state.data) {
      return `
        <div class="tt-wsd-empty-state is-error">
          <re-icon icon="alert-triangle" size="26"></re-icon>
          <b>Couldn’t load workspace details</b>
          <p>${esc(state.error)}</p>
          <button type="button" class="btn-out" data-wsd-action="refresh">Try again</button>
        </div>`;
    }
    if (state.tab === 'history') return renderHistoryTab();
    if (state.tab === 'versions') return renderVersionsTab();
    return renderDetailsTab();
  }

  function renderDrawer() {
    const mount = document.getElementById('tt-wsd-content');
    if (!mount) return;
    const ws = state.data?.workspace || state.workspaceHint || {};
    mount.innerHTML = `
      ${renderHeader(ws)}
      ${renderTabs()}
      <div class="tt-wsd-scroll" id="tt-wsd-scroll">
        ${state.loading && state.data ? '<div class="tt-wsd-refresh-bar">Refreshing…</div>' : ''}
        ${renderBody()}
      </div>`;
  }

  async function fetchDetails() {
    if (!state.workspaceId) return;
    state.loading = true;
    state.error = '';
    renderDrawer();
    try {
      const p = new URLSearchParams();
      if (state.focusClassId) p.set('classId', state.focusClassId);
      p.set('_t', String(Date.now()));
      const data = await requestJson('GET', `/timetable/workspaces/${encodeURIComponent(state.workspaceId)}/details?${p.toString()}`);
      state.data = data;
      const validIds = new Set((data.versions || []).map(v => String(v._id)));
      state.selectedVersionIds = state.selectedVersionIds.filter(id => validIds.has(String(id)));
      if (data.capabilities?.canViewVersions === false && state.tab === 'versions') {
        state.tab = 'details';
      }
      if (!state.compareClassId && (data.classes || []).length > 0) {
        state.compareClassId = String(state.focusClassId || data.classes[0].classId || '');
      }
    } catch (err) {
      state.error = err?.message || 'Unable to load workspace details.';
    } finally {
      state.loading = false;
      renderDrawer();
    }
  }

  function openManageAccess() {
    const ws = state.data?.workspace || state.workspaceHint;
    if (!ws) return;
    if (typeof state.callbacks.onOpenShare === 'function') {
      state.callbacks.onOpenShare(ws, () => {
        if (state.isOpen) refresh();
      });
      return;
    }
    if (global.TimetableShare && typeof global.TimetableShare.openShareModal === 'function') {
      const classes = (state.data?.classes || []).map(c => ({ _id: c.classId, name: c.className }));
      global.TimetableShare.openShareModal({
        workspaceId: ws._id || state.workspaceId,
        workspaceName: state.isMain ? 'Default Workspace' : (ws.name || 'Workspace'),
        workspace: ws,
        classes,
        classId: state.focusClassId || undefined,
        className: state.focusClassName || undefined
      });
      watchShareModalForRefresh();
      return;
    }
    notifyUser('Sharing module is unavailable.', 'warn');
  }

  function watchShareModalForRefresh() {
    const modal = document.getElementById('tt-share-modal-bg');
    if (!modal || modal.dataset.wsdWatch === '1') return;
    modal.dataset.wsdWatch = '1';
    const obs = new MutationObserver(() => {
      const closed = modal.hidden || !modal.classList.contains('open');
      if (closed) {
        obs.disconnect();
        delete modal.dataset.wsdWatch;
        if (state.isOpen) refresh();
      }
    });
    obs.observe(modal, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
  }

  async function inspectVersion(vId) {
    if (!state.workspaceId || !vId) return;
    try {
      const res = await requestJson('GET', `/timetable/workspaces/${encodeURIComponent(state.workspaceId)}/versions/${encodeURIComponent(vId)}`);
      const v = res.version || {};
      const actions = Array.isArray(res.actions) ? res.actions : [];
      const authors = (v.authors || []).map(a => a.name).filter(Boolean).join(', ') || 'Coordinator';

      const bg = document.createElement('div');
      bg.className = 'modal-bg open tt-wsd-submodal';
      bg.innerHTML = `
        <div class="modal modal-lg" style="max-width:760px;">
          <div class="modal-hd">
            <div>
              <span class="modal-eyebrow">VERSION ACTION LOG</span>
              <h2 class="modal-title">${esc(versionLabel(v))}</h2>
              <div class="modal-sub">${esc(authors)} · ${esc(versionExpiryText(v))} · ${actions.length} action${actions.length === 1 ? '' : 's'}</div>
            </div>
            <button type="button" class="modal-close" data-wsd-close aria-label="Close">&times;</button>
          </div>
          <div class="modal-body" style="max-height:58vh;overflow-y:auto;padding:16px;">
            ${!actions.length
              ? '<p class="tt-wsd-modal-empty">No individual cell actions recorded for this snapshot.</p>'
              : `<table class="table tt-wsd-table">
                  <thead><tr><th>#</th><th>Type</th><th>Action / Details</th><th>By</th><th>When</th></tr></thead>
                  <tbody>
                    ${actions.map(a => `<tr>
                      <td><span class="pill">#${Number(a.seq || 0)}</span></td>
                      <td><span class="pill">${esc(a.type || 'edit')}</span></td>
                      <td>${esc(a.actionLabel || a.slotKey || a.type || 'Edit')}</td>
                      <td>${esc(a.userName || 'Coordinator')}</td>
                      <td>${esc(formatTimeOnly(a.editedAt || a.receivedAt))}</td>
                    </tr>`).join('')}
                  </tbody>
                </table>`}
          </div>
          <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn-out" data-wsd-close>Close</button>
          </div>
        </div>`;

      const cleanup = () => {
        document.removeEventListener('keydown', onKey);
        bg.remove();
      };
      const onKey = e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          cleanup();
        }
      };
      bg.addEventListener('click', e => {
        if (e.target === bg || e.target.closest('[data-wsd-close]')) cleanup();
      });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(bg);
    } catch (err) {
      notifyUser(err?.message || 'Couldn’t load snapshot actions.', 'error');
    }
  }

  async function restoreVersion(vId) {
    const v = (state.data?.versions || []).find(x => String(x._id) === String(vId));
    if (!v) return;
    const confirmed = await confirmDialog({
      title: 'Revert to Snapshot',
      eyebrow: 'VERSION RESTORE',
      message: `Restore workspace drafts to "${versionLabel(v)}"?`,
      hint: 'Current changes will be logged and reversible via Undo/History.',
      confirmText: 'Revert Workspace'
    });
    if (!confirmed) return;

    try {
      await requestJson('POST', `/timetable/workspaces/${encodeURIComponent(state.workspaceId)}/versions/${encodeURIComponent(vId)}/restore`, {});
      notifyUser('Workspace reverted to selected snapshot.', 'success');
      if (typeof state.callbacks.onRestored === 'function') {
        state.callbacks.onRestored(vId);
      }
      await fetchDetails();
    } catch (err) {
      notifyUser(err?.message || 'Failed to restore snapshot.', 'error');
    }
  }

  async function saveVersionPermanently(vId) {
    try {
      await requestJson('POST', `/timetable/workspaces/${encodeURIComponent(state.workspaceId)}/versions/${encodeURIComponent(vId)}/save`, {});
      notifyUser('Version saved permanently (20-day expiration removed).', 'success');
      await fetchDetails();
    } catch (err) {
      notifyUser(err?.message || 'Couldn’t save version permanently.', 'error');
    }
  }

  async function deleteVersion(vId) {
    const v = (state.data?.versions || []).find(x => String(x._id) === String(vId));
    if (!v) return;
    const confirmed = await confirmDialog({
      title: 'Delete Version',
      eyebrow: 'DELETE SNAPSHOT',
      message: `Delete "${versionLabel(v)}" from the versions list?`,
      hint: 'Current draft slots stay unchanged.',
      confirmText: 'Delete Version',
      danger: true
    });
    if (!confirmed) return;

    try {
      await requestJson('DELETE', `/timetable/workspaces/${encodeURIComponent(state.workspaceId)}/versions/${encodeURIComponent(vId)}`);
      notifyUser('Version deleted.', 'success');
      await fetchDetails();
    } catch (err) {
      notifyUser(err?.message || 'Couldn’t delete this version.', 'error');
    }
  }

  async function compareSelectedVersions(overrideClassId) {
    if (state.selectedVersionIds.length !== 2) {
      notifyUser('Select two versions to compare.', 'warn');
      return;
    }
    const classes = state.data?.classes || [];
    const targetClassId = overrideClassId || state.compareClassId || state.focusClassId || classes[0]?.classId;
    if (!targetClassId) {
      notifyUser('No class found to compare snapshots.', 'warn');
      return;
    }
    const [aId, bId] = state.selectedVersionIds;
    try {
      const res = await requestJson(
        'GET',
        `/timetable/workspaces/${encodeURIComponent(state.workspaceId)}/versions/compare?a=${encodeURIComponent(aId)}&b=${encodeURIComponent(bId)}&classId=${encodeURIComponent(targetClassId)}`
      );
      const slotLine = s => esc(`${s.day} P${s.period}${s.span > 1 ? `-${Number(s.period) + Number(s.span) - 1}` : ''} · ${s.subject || '—'} · ${s.teacher || '—'} · ${s.room || '—'}`);
      const rows = [
        ...(res.removed || []).map(s => `<tr><td><span class="pill red">Removed</span></td><td>${slotLine(s)}</td><td></td></tr>`),
        ...(res.added || []).map(s => `<tr><td><span class="pill pri">Added</span></td><td></td><td>${slotLine(s)}</td></tr>`),
        ...(res.modified || []).map(m => {
          const what = (m.changes || []).map(ch => `${ch.label}: ${ch.from} → ${ch.to}`).join(' · ');
          return `<tr><td><span class="pill warn">Changed</span></td><td>${slotLine(m.before || m)}</td><td>${slotLine(m.after || m)}${what ? `<div class="tt-wsd-diff-sub">${esc(what)}</div>` : ''}</td></tr>`;
        })
      ];

      document.getElementById('tt-wsd-compare-modal')?.remove();
      const bg = document.createElement('div');
      bg.id = 'tt-wsd-compare-modal';
      bg.className = 'modal-bg open tt-wsd-submodal';
      bg.innerHTML = `
        <div class="modal modal-lg" style="max-width:860px;">
          <div class="modal-hd">
            <div>
              <span class="modal-eyebrow">VERSION COMPARE</span>
              <h2 class="modal-title">${esc(versionLabel(res.a))} ↔ ${esc(versionLabel(res.b))}</h2>
              <div class="modal-sub">
                +${Number(res.summary?.added || 0)} added · -${Number(res.summary?.removed || 0)} removed · ${Number(res.summary?.modified || 0)} changed · ${Number(res.summary?.unchanged || 0)} unchanged
              </div>
            </div>
            <button type="button" class="modal-close" data-wsd-close aria-label="Close">&times;</button>
          </div>
          <div class="modal-body" style="max-height:60vh;overflow-y:auto;padding:16px;">
            ${classes.length > 1 ? `
              <div style="margin-bottom:12px;display:flex;align-items:center;gap:8px;">
                <label for="tt-wsd-cmp-cls" style="font-size:12px;font-weight:700;color:var(--tmu);">Class:</label>
                <select id="tt-wsd-cmp-cls" class="tt-wsd-select" style="max-width:240px;">
                  ${classes.map(c => `<option value="${esc(c.classId)}" ${String(c.classId) === String(targetClassId) ? 'selected' : ''}>${esc(c.className)}</option>`).join('')}
                </select>
              </div>
            ` : ''}
            ${!rows.length
              ? '<p class="tt-wsd-modal-empty">No differences found for this class between these two snapshots.</p>'
              : `<table class="table tt-wsd-table">
                  <thead><tr><th>Change</th><th>${esc(versionLabel(res.a))}</th><th>${esc(versionLabel(res.b))}</th></tr></thead>
                  <tbody>${rows.join('')}</tbody>
                </table>`}
          </div>
          <div class="modal-ft" style="display:flex;justify-content:flex-end;">
            <button type="button" class="btn-out" data-wsd-close>Close</button>
          </div>
        </div>`;

      const cleanup = () => {
        document.removeEventListener('keydown', onKey);
        bg.remove();
      };
      const onKey = e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          cleanup();
        }
      };
      bg.addEventListener('click', e => {
        if (e.target === bg || e.target.closest('[data-wsd-close]')) cleanup();
      });
      bg.querySelector('#tt-wsd-cmp-cls')?.addEventListener('change', e => {
        state.compareClassId = e.target.value;
        cleanup();
        compareSelectedVersions(state.compareClassId);
      });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(bg);
    } catch (err) {
      notifyUser(err?.message || 'Failed to compare selected versions.', 'error');
    }
  }

  function onDrawerClick(e) {
    const tabBtn = e.target.closest('[data-wsd-tab]');
    if (tabBtn) {
      state.tab = tabBtn.dataset.wsdTab || 'details';
      renderDrawer();
      return;
    }

    const actionEl = e.target.closest('[data-wsd-action]');
    if (actionEl) {
      const act = actionEl.dataset.wsdAction;
      if (act === 'close') return close();
      if (act === 'refresh') return fetchDetails();
      if (act === 'clear-focus') {
        state.focusClassId = '';
        state.focusClassName = '';
        state.clashScopeAll = false;
        return fetchDetails();
      }
      if (act === 'toggle-clash-scope') {
        state.clashScopeAll = !state.clashScopeAll;
        return renderDrawer();
      }
      if (act === 'jump-clashes') {
        document.getElementById('tt-wsd-clashes-sec')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (act === 'manage-access') return openManageAccess();
      if (act === 'compare-versions') return compareSelectedVersions();
    }

    const clashFilterEl = e.target.closest('[data-clash-filter]');
    if (clashFilterEl) {
      state.clashFilter = clashFilterEl.dataset.clashFilter || 'all';
      renderDrawer();
      return;
    }

    const openClassEl = e.target.closest('[data-open-clash-class]');
    if (openClassEl && typeof state.callbacks.onOpenClass === 'function') {
      const cid = openClassEl.dataset.openClashClass;
      const clsObj = (state.data?.classes || []).find(c => String(c.classId) === String(cid));
      state.callbacks.onOpenClass(cid, clsObj?.className || '');
      close();
      return;
    }

    const inspectEl = e.target.closest('[data-ver-inspect]');
    if (inspectEl) return inspectVersion(inspectEl.dataset.verInspect);

    const restoreEl = e.target.closest('[data-ver-restore]');
    if (restoreEl) return restoreVersion(restoreEl.dataset.verRestore);

    const saveEl = e.target.closest('[data-ver-save]');
    if (saveEl) return saveVersionPermanently(saveEl.dataset.verSave);

    const delEl = e.target.closest('[data-ver-delete]');
    if (delEl) return deleteVersion(delEl.dataset.verDelete);
  }

  function onDrawerChange(e) {
    if (e.target.id === 'tt-wsd-hist-class') {
      state.historyClassId = e.target.value || '';
      renderDrawer();
      return;
    }
    if (e.target.id === 'tt-wsd-ver-class') {
      state.compareClassId = e.target.value || '';
      return;
    }
    if (e.target.classList.contains('tt-wsd-ver-cb')) {
      const vid = String(e.target.value || '');
      if (e.target.checked) {
        if (state.selectedVersionIds.length >= 2) {
          e.target.checked = false;
          notifyUser('Select at most 2 versions to compare.', 'warn');
          return;
        }
        if (!state.selectedVersionIds.includes(vid)) state.selectedVersionIds.push(vid);
      } else {
        state.selectedVersionIds = state.selectedVersionIds.filter(id => id !== vid);
      }
      renderDrawer();
    }
  }

  function onDrawerInput(e) {
    if (e.target.id === 'tt-wsd-hist-search') {
      state.historyQuery = e.target.value || '';
      renderDrawer();
      const inp = document.getElementById('tt-wsd-hist-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
  }

  function open(opts = {}) {
    if (!opts.workspaceId && !opts.workspace?._id) return;
    ensureShell();
    state.workspaceId = String(opts.workspaceId || opts.workspace._id);
    state.workspaceHint = opts.workspace || null;
    state.isMain = Boolean(opts.isMain || opts.workspace?.isDefault);
    state.focusClassId = opts.classId ? String(opts.classId) : '';
    state.focusClassName = opts.className ? String(opts.className) : '';
    state.tab = ['details', 'history', 'versions'].includes(opts.initialTab) ? opts.initialTab : 'details';
    state.clashFilter = 'all';
    state.clashScopeAll = false;
    state.historyClassId = state.focusClassId;
    state.historyQuery = '';
    state.selectedVersionIds = [];
    state.compareClassId = state.focusClassId;
    state.data = null;
    state.callbacks = {
      onOpenShare: opts.onOpenShare,
      onOpenClass: opts.onOpenClass,
      onRestored: opts.onRestored
    };
    state.isOpen = true;

    const backdrop = document.getElementById('tt-wsd-backdrop');
    backdrop.hidden = false;
    requestAnimationFrame(() => backdrop.classList.add('is-open'));
    fetchDetails();
  }

  function close() {
    state.isOpen = false;
    const backdrop = document.getElementById('tt-wsd-backdrop');
    if (!backdrop) return;
    backdrop.classList.remove('is-open');
    setTimeout(() => {
      if (!state.isOpen) backdrop.hidden = true;
    }, 180);
  }

  function refresh() {
    if (!state.isOpen || !state.workspaceId) return Promise.resolve();
    return fetchDetails();
  }

  global.WorkspaceDetails = {
    open,
    close,
    refresh,
    isOpen: () => state.isOpen
  };
})(window);
