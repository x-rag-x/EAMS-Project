/**
 * public/js/modules/history.module.js
 * EAMS Timetable v3 — Universal History View (Development Versions & Production Commits)
 * Follows the Single Lens:
 * - Development Lens: 30-Minute IST Time Bucket Versions, 20-Day Retention, Author Badges & Time-Travel Restore.
 * - Production Lens: Immutable Commits, Author Badges, Timestamps & Diff Inspector.
 */

(function (window) {
  'use strict';

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  class TimetableHistoryView {
    constructor(containerEl) {
      this.containerEl = typeof containerEl === 'string' ? document.querySelector(containerEl) : containerEl;
      this.lens = 'production';
      this.items = [];
      this.workspaceId = null;
      this.draftId = null;
    }

    /**
     * Load history based on active lens and scope
     */
    async load(options = {}) {
      if (!this.containerEl) return;
      this.lens = options.lens || (window.state && window.state.env) || 'production';
      this.workspaceId = options.workspaceId || (window.state && window.state.activeWorkspaceId) || null;
      this.draftId = options.draftId || null;
      this.readOnly = Boolean(options.readOnly); // the Controller page only follows timetables
      this.isEmbedded = Boolean(options.embedded || (this.containerEl.id === 'tt-history-module-container'));
      const deptId = options.deptId || (window.state && window.state.deptId) || '';

      if (!this.isEmbedded) {
        this.containerEl.innerHTML = window.MusterSkeleton ? window.MusterSkeleton.list(4) : `<div style="text-align: center; padding: 40px; color: #64748b;">Loading ${this.lens} history...</div>`;
      }

      try {
        if (this.lens === 'development' && this.workspaceId) {
          await this._loadDevelopmentVersions();
        } else {
          await this._loadProductionCommits(deptId);
        }
        this.render();
      } catch (err) {
        if (!this.isEmbedded) {
          this.containerEl.innerHTML = `<div style="padding: 24px; color: #b91c1c; background: #fef2f2; border-radius: 8px;">Error loading history: ${escapeHtml(err.message)}</div>`;
        } else {
          this.containerEl.style.display = 'none';
          this.containerEl.innerHTML = '';
        }
      }
    }

    async _loadProductionCommits(deptId = '') {
      const url = `/api/timetable/commits${deptId ? `?deptId=${encodeURIComponent(deptId)}` : ''}`;
      const token = (typeof getToken === 'function' ? getToken() : null) || (window.sessionStorage ? (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token')) : null);
      const res = await fetch(url, {
        headers: token ? { 'Authorization': 'Bearer ' + token } : {}
      });
      if (!res.ok) throw new Error('Failed to load production commits');
      const data = await res.json();
      this.items = data.data || data.commits || [];
    }

    async _loadDevelopmentVersions() {
      const url = `/api/timetable/workspaces/${this.workspaceId}/versions`;
      const token = (typeof getToken === 'function' ? getToken() : null) || (window.sessionStorage ? (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token')) : null);
      const res = await fetch(url, {
        headers: token ? { 'Authorization': 'Bearer ' + token } : {}
      });
      if (!res.ok) throw new Error('Failed to load draft versions');
      const data = await res.json();
      this.items = data.versions || [];
    }

    render() {
      if (!this.containerEl) return;

      if (!this.items.length) {
        if (this.isEmbedded || (this.containerEl.id === 'tt-history-module-container')) {
          this.containerEl.style.display = 'none';
          this.containerEl.innerHTML = '';
          return;
        }

        const title = this.lens === 'development' ? 'No Development Versions Found' : 'No Production Commits Found';
        const sub = this.lens === 'development'
          ? 'Edits, movements, comments, and AutoGen actions automatically group into 30-minute versions (kept 20 days unless permanently saved).'
          : 'Published timetables will appear here with traceable commits and grid diffs.';

        this.containerEl.style.display = '';
        this.containerEl.innerHTML = `
          <div style="text-align: center; padding: 60px 20px; color: #64748b;">
            <div style="font-size: 32px; margin-bottom: 12px;">📜</div>
            <div style="font-size: 16px; font-weight: 600; color: #334155;">${title}</div>
            <div style="font-size: 13px; margin-top: 4px;">${sub}</div>
          </div>
        `;
        return;
      }

      this.containerEl.style.display = '';
      if (this.lens === 'development') {
        this._renderDevelopmentVersions();
      } else {
        this._renderProductionCommits();
      }
    }

    _renderDevelopmentVersions() {
      this.containerEl.innerHTML = `
        <div class="tt-version-feed" style="display: flex; flex-direction: column; gap: 16px;">
          ${this.items.map(version => this._renderVersionCard(version)).join('')}
        </div>
      `;

      // Bind restore actions
      this.containerEl.querySelectorAll('.btn-restore-version').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const versionId = btn.dataset.versionId;
          await this._restoreVersion(versionId, btn);
        });
      });

      // Right-click version list context menu: Revert to this version, Delete (own only), Save (permanent)
      this.containerEl.querySelectorAll('.tt-version-card[data-version-id]').forEach(card => {
        card.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const versionId = card.dataset.versionId;
          const ver = this.items.find(x => String(x._id) === String(versionId));
          if (ver) this._showVersionContextMenu(e, ver);
        });
      });
    }

    _hideVersionContextMenu() {
      document.getElementById('tt-mod-version-ctx')?.remove();
    }

    _showVersionContextMenu(event, version) {
      this._hideVersionContextMenu();
      const menu = document.createElement('div');
      menu.id = 'tt-mod-version-ctx';
      menu.className = 'tt-context-menu open';
      const isPerm = Boolean(version.pinned || version.isPermanent);
      const canDelete = Boolean(version.canDelete);

      const revertBtn = document.createElement('button');
      revertBtn.type = 'button';
      revertBtn.textContent = 'Revert to this version';
      revertBtn.addEventListener('click', () => {
        this._hideVersionContextMenu();
        this._restoreVersion(version._id);
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'tt-ctx-danger';
      deleteBtn.textContent = 'Delete';
      deleteBtn.disabled = !canDelete;
      if (!canDelete) deleteBtn.title = 'Only the editor who created or edited this version can delete it';
      deleteBtn.addEventListener('click', () => {
        this._hideVersionContextMenu();
        if (canDelete) this._deleteVersion(version);
      });

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.textContent = isPerm ? 'Save (Saved permanently)' : 'Save';
      saveBtn.disabled = isPerm;
      if (isPerm) saveBtn.title = 'Already saved permanently';
      saveBtn.addEventListener('click', () => {
        this._hideVersionContextMenu();
        if (!isPerm) this._saveVersionPermanently(version);
      });

      menu.appendChild(revertBtn);
      menu.appendChild(deleteBtn);
      menu.appendChild(saveBtn);
      menu.style.left = `${Math.max(8, Math.min(Number(event.clientX || 0), (window.innerWidth || 1280) - 210))}px`;
      menu.style.top = `${Math.max(8, Math.min(Number(event.clientY || 0), (window.innerHeight || 720) - 140))}px`;
      document.body.appendChild(menu);

      const closeOnOutside = (ev) => {
        if (!ev.target.closest('#tt-mod-version-ctx')) {
          this._hideVersionContextMenu();
          document.removeEventListener('click', closeOnOutside);
        }
      };
      setTimeout(() => document.addEventListener('click', closeOnOutside), 0);
    }

    async _saveVersionPermanently(version) {
      try {
        const token = (typeof getToken === 'function' ? getToken() : null) || (window.sessionStorage ? (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token')) : null);
        const res = await fetch(`/api/timetable/workspaces/${this.workspaceId}/versions/${version._id}/save`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { 'Authorization': 'Bearer ' + token } : {})
          },
          body: JSON.stringify({})
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || 'Save failed');
        }
        if (typeof dbToast === 'function') dbToast('Version saved permanently.', 'success');
        await this.load({ lens: 'development', workspaceId: this.workspaceId });
      } catch (err) {
        if (typeof dbToast === 'function') dbToast(err.message || 'Couldn’t save version permanently.', 'error');
      }
    }

    async _deleteVersion(version) {
      const ok = await showConfirm('Delete this version from version history? Only your own edited versions can be deleted.', 'Delete Version', null, null, { danger: true, confirmText: 'Delete Version' });
      if (!ok) return;
      try {
        const token = (typeof getToken === 'function' ? getToken() : null) || (window.sessionStorage ? (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token')) : null);
        const res = await fetch(`/api/timetable/workspaces/${this.workspaceId}/versions/${version._id}`, {
          method: 'DELETE',
          headers: token ? { 'Authorization': 'Bearer ' + token } : {}
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || 'Delete failed');
        }
        if (typeof dbToast === 'function') dbToast('Version deleted.', 'success');
        await this.load({ lens: 'development', workspaceId: this.workspaceId });
      } catch (err) {
        if (typeof dbToast === 'function') dbToast(err.message || 'Couldn’t delete this version.', 'error');
      }
    }

    _renderVersionCard(version) {
      const dateStr = version.startedAt ? new Date(version.startedAt).toLocaleTimeString('en-IN', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      }) : '—';

      const stats = version.stats || {};
      const added = stats.added || 0;
      const changed = stats.changed || 0;
      const moved = stats.moved || 0;
      const removed = stats.removed || 0;
      const comments = stats.comments || 0;
      const autogen = stats.autogen || 0;
      const authorNames = escapeHtml((version.authors || []).map(a => a.name).filter(Boolean).join(', ') || 'Coordinator');
      const isPerm = Boolean(version.pinned || version.isPermanent);
      const expDays = version.expiresAt ? Math.max(1, Math.ceil((new Date(version.expiresAt).getTime() - Date.now()) / 86400000)) : 20;
      const expiryBadge = isPerm
        ? '<span style="font-size: 11px; padding: 2px 6px; border-radius: 4px; background: #e8f5e9; color: #1b5e20; font-weight: 700;">Saved permanently</span>'
        : `<span style="font-size: 11px; padding: 2px 6px; border-radius: 4px; background: #fef3c7; color: #92400e; font-weight: 600;">Expires in ${expDays}d</span>`;

      return `
        <div class="tt-version-card" data-version-id="${escapeHtml(version._id)}" title="Right-click for Revert to this version, Delete, or Save" style="border: 1px solid #e2e8f0; border-left: 5px solid #d97706; border-radius: 8px; background: #ffffff; padding: 16px 20px; box-shadow: 0 2px 6px rgba(0,0,0,0.03); cursor: context-menu;">
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap;">
            <div>
              <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                <span style="font-size: 14px; font-weight: 700; color: #92400e; background: #fef3c7; padding: 3px 8px; border-radius: 4px; border: 1px solid #fde68a;">
                  ${escapeHtml(version.label || `${dateStr} version`)}
                </span>
                ${expiryBadge}
                <span style="font-size: 12px; color: #64748b;">${version.opCount || 1} action(s)</span>
              </div>
              <div style="font-size: 12.5px; color: #475569; margin-top: 8px;">
                <span>Author(s): <strong>${authorNames}</strong></span>
              </div>
            </div>

            <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 8px;">
              <div style="display: flex; gap: 6px; font-size: 11px; font-weight: 600; flex-wrap: wrap;">
                <span style="color: #16a34a; background: #dcfce7; padding: 2px 6px; border-radius: 4px;">+${added}</span>
                <span style="color: #d97706; background: #fef3c7; padding: 2px 6px; border-radius: 4px;">~${changed}</span>
                ${moved ? `<span style="color: #0369a1; background: #e0f2fe; padding: 2px 6px; border-radius: 4px;">⇄${moved}</span>` : ''}
                <span style="color: #dc2626; background: #fee2e2; padding: 2px 6px; border-radius: 4px;">-${removed}</span>
                ${comments ? `<span style="color: #7c3aed; background: #f3e8ff; padding: 2px 6px; border-radius: 4px;">💬${comments}</span>` : ''}
                ${autogen ? `<span style="color: #1b5e20; background: #e8f5e9; padding: 2px 6px; border-radius: 4px;">⚡${autogen}</span>` : ''}
              </div>
              <button class="btn-pri btn-restore-version" data-version-id="${escapeHtml(version._id)}" style="padding: 5px 12px; font-size: 12px; font-weight: 600; border-radius: 6px; cursor: pointer;">
                Revert to this version
              </button>
            </div>
          </div>
        </div>
      `;
    }

    async _restoreVersion(versionId, btn = null) {
      const ok = await showConfirm('Restore entire draft to this version? All slots will be aligned to this snapshot (history will be preserved).', 'Restore Draft Version', null, null, { confirmText: 'Restore Draft' });
      if (!ok) return;
      const run = async () => {
        const token = (typeof getToken === 'function' ? getToken() : null) || (window.sessionStorage ? (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token')) : null);
        const res = await fetch(`/api/timetable/workspaces/${this.workspaceId}/versions/${versionId}/restore`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { 'Authorization': 'Bearer ' + token } : {})
          },
          body: JSON.stringify({ scope: 'draft' })
        });

        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.error || 'Restore failed');
        }

        if (typeof render === 'function') render();
        await this.load({ lens: 'development', workspaceId: this.workspaceId });
      };
      try {
        if (typeof withBtn === 'function') {
          await withBtn(btn || null, { busy: 'Restoring…', done: 'Restored' }, run);
        } else {
          await run();
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t restore the version', 'error', err);
      }
    }

    _renderProductionCommits() {
      this.containerEl.innerHTML = `
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; flex-wrap: wrap; gap: 8px;">
          <div style="font-size: 13px; color: #64748b; font-weight: 600;">Production Commits &amp; Go-Live History (HIS-4)</div>
          <button id="tt-compare-commits-btn" class="btn-out" disabled style="padding: 5px 12px; font-size: 12px; font-weight: 600; border-radius: 6px; cursor: pointer;">
            Compare 2 Selected Commits
          </button>
        </div>
        <div class="tt-history-feed" style="display: flex; flex-direction: column; gap: 16px;">
          ${this.items.map(commit => this._renderCommitCard(commit)).join('')}
        </div>
        <div id="tt-commit-compare-container" style="display: none; margin-top: 24px;"></div>
      `;

      // Bind compare checkboxes
      const compareBtn = this.containerEl.querySelector('#tt-compare-commits-btn');
      const compareCbs = this.containerEl.querySelectorAll('.tt-compare-commit-cb');
      const getTicked = () => [...compareCbs].filter(cb => cb.checked);

      compareCbs.forEach(cb => {
        cb.addEventListener('change', () => {
          if (getTicked().length > 2) {
            cb.checked = false;
          }
          if (compareBtn) {
            compareBtn.disabled = getTicked().length !== 2;
          }
        });
      });

      if (compareBtn) {
        compareBtn.addEventListener('click', async () => {
          const ticked = getTicked();
          if (ticked.length !== 2) return;
          const [trackA, trackB] = ticked.map(c => c.dataset.trackId);
          await this._openCommitCompare(trackA, trackB);
        });
      }

      // Bind restore-to-draft buttons
      this.containerEl.querySelectorAll('.btn-restore-commit-draft').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const trackId = btn.dataset.trackId;
          await this._restoreCommitToDraft(trackId, btn);
        });
      });

      // Bind diff toggle
      this.containerEl.querySelectorAll('.tt-commit-card').forEach(card => {
        const toggleBtn = card.querySelector('.tt-diff-toggle-btn');
        const diffPanel = card.querySelector('.tt-commit-diff-panel');
        if (toggleBtn && diffPanel) {
          toggleBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const isExpanded = diffPanel.style.display !== 'none';
            if (isExpanded) {
              diffPanel.style.display = 'none';
              toggleBtn.textContent = 'View Diff Inspector';
            } else {
              diffPanel.style.display = 'block';
              toggleBtn.textContent = 'Hide Diff Inspector';
              if (!diffPanel.dataset.loaded) {
                await this._loadCommitDetails(card.dataset.trackId, diffPanel);
              }
            }
          });
        }
      });
    }

    _renderCommitCard(commit) {
      const dateStr = commit.createdAt ? new Date(commit.createdAt).toLocaleString('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short'
      }) : '—';

      const effDateStr = commit.effectiveDateKey || (commit.effectiveDate ? String(commit.effectiveDate).slice(0, 10) : '—');
      const approvedHods = Array.isArray(commit.approvals)
        ? commit.approvals
            .filter(a => a && a.status === 'approved')
            .map(a => a.hodName ? `${escapeHtml(a.hodName)}${a.deptName ? ` (${escapeHtml(a.deptName)})` : ''}` : '')
            .filter(Boolean)
            .join(', ')
        : (escapeHtml(commit.approver?.name || ''));

      const sourceVersion = commit.seq || commit.sourceDevVersion || 1;

      const diff = commit.diffSummary || {};
      const added = diff.totalAdded || 0;
      const modified = diff.totalModified || 0;
      const removed = diff.totalRemoved || 0;

      return `
        <div class="tt-commit-card" data-track-id="${commit.trackId}" style="border: 1px solid #e2e8f0; border-left: 5px solid var(--gD, #1b5e20); border-radius: 8px; background: #ffffff; padding: 16px 20px; box-shadow: 0 2px 6px rgba(0,0,0,0.03);">
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex-wrap: wrap;">
            <div>
              <div style="display: flex; align-items: center; gap: 10px;">
                <span class="tt-track-chip" style="font-family: monospace; font-weight: 700; font-size: 13px; color: var(--gD, #1b5e20); background: var(--gLt, #e8f5e9); padding: 3px 8px; border-radius: 4px; border: 1px solid #c8e6c9;">
                  ${commit.trackId}
                </span>
                <span style="font-size: 12px; color: #64748b;">${dateStr}</span>
                <span style="font-size: 11px; font-weight: 600; text-transform: uppercase; padding: 2px 6px; border-radius: 4px; background: #f1f5f9; color: #475569;">
                  ${commit.status || 'deployed'}
                </span>
              </div>
              <h4 style="margin: 8px 0 4px 0; font-size: 15px; font-weight: 600; color: #0f172a;">
                ${escapeHtml(commit.message || 'Timetable production commit')}
              </h4>
              <div style="font-size: 12px; color: #475569; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 6px;">
                <span>Author / Pusher: <strong>${escapeHtml(commit.author?.name || 'TTC')}</strong></span>
                ${approvedHods ? `<span>• Approving HOD(s): <strong>${approvedHods}</strong></span>` : ''}
                <span>• Effective: <strong>${escapeHtml(effDateStr)}</strong></span>
                <span>• Source Version: <strong>v${sourceVersion}</strong></span>
                ${Array.isArray(commit.classNames) && commit.classNames.length ? `<span>• Classes: ${commit.classNames.map(escapeHtml).join(', ')}</span>` : ''}
              </div>
            </div>

            <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 8px;">
              <div style="display: flex; gap: 6px; font-size: 11px; font-weight: 600;">
                <span style="color: #16a34a; background: #dcfce7; padding: 2px 6px; border-radius: 4px;">+${added}</span>
                <span style="color: #d97706; background: #fef3c7; padding: 2px 6px; border-radius: 4px;">~${modified}</span>
                <span style="color: #dc2626; background: #fee2e2; padding: 2px 6px; border-radius: 4px;">-${removed}</span>
              </div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <label style="display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; cursor: pointer;" title="Select two commits to compare">
                  <input type="checkbox" class="tt-compare-commit-cb" data-track-id="${commit.trackId}"> Compare
                </label>
                <button class="tt-diff-toggle-btn" style="background: none; border: 1px solid #cbd5e1; border-radius: 4px; padding: 4px 10px; font-size: 12px; font-weight: 600; color: #334155; cursor: pointer;">
                  View Diff Inspector
                </button>
                ${this.readOnly ? '' : `<button class="btn-pri btn-restore-commit-draft" data-track-id="${commit.trackId}" style="padding: 4px 10px; font-size: 12px; font-weight: 600; border-radius: 4px; cursor: pointer;" title="Copy into Development draft to push again (Production remains unchanged)">
                  ↺ Restore to Draft
                </button>`}
              </div>
            </div>
          </div>

          <div class="tt-commit-diff-panel" style="display: none; margin-top: 16px; padding-top: 16px; border-top: 1px solid #f1f5f9;">
            ${window.MusterSkeleton ? window.MusterSkeleton.list(2) : '<div style="font-size: 12px; color: #64748b;">Loading commit grid comparison...</div>'}
          </div>
        </div>
      `;
    }

    async _openCommitCompare(baseTrackId, targetTrackId) {
      const container = this.containerEl.querySelector('#tt-commit-compare-container');
      if (!container) return;
      container.style.display = 'block';
      container.innerHTML = `<div style="padding: 20px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; text-align: center; color: #64748b;">Comparing ${escapeHtml(baseTrackId)} vs ${escapeHtml(targetTrackId)}...</div>`;

      try {
        const token = (typeof getToken === 'function' ? getToken() : null) || (window.sessionStorage ? (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token')) : null);
        const res = await fetch(`/api/timetable/commits/compare?base=${encodeURIComponent(baseTrackId)}&target=${encodeURIComponent(targetTrackId)}`, {
          headers: token ? { 'Authorization': 'Bearer ' + token } : {}
        });
        if (!res.ok) throw new Error('Failed to compare commits');
        const data = await res.json();
        const classes = data.classes || [];

        container.innerHTML = `
          <div style="background: #ffffff; border: 2px solid var(--gM, #2e7d32); border-radius: 8px; padding: 20px; box-shadow: 0 4px 12px rgba(0,0,0,0.06);">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
              <div>
                <h3 style="margin: 0; font-size: 16px; color: #0f172a;">
                  Commit Comparison: <span style="font-family: monospace; color: #1e293b;">${escapeHtml(baseTrackId)}</span> vs <span style="font-family: monospace; color: #1e293b;">${escapeHtml(targetTrackId)}</span>
                </h3>
                <div style="font-size: 12px; color: #64748b; margin-top: 4px;">Comparing differences between historical production commits</div>
              </div>
              <button id="tt-close-compare-btn" style="background: none; border: 1px solid #cbd5e1; border-radius: 4px; padding: 4px 10px; font-size: 12px; cursor: pointer;">
                Close Compare
              </button>
            </div>
            <div style="display: flex; flex-direction: column; gap: 12px;">
              ${classes.map(cls => `
                <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 14px;">
                  <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                    <strong style="font-size: 13.5px; color: #1e293b;">Class: ${escapeHtml(cls.className)}</strong>
                    <div style="font-size: 12px; display: flex; gap: 8px;">
                      <span style="color: #16a34a; background: #dcfce7; padding: 2px 6px; border-radius: 4px;">+${cls.diff?.added || 0}</span>
                      <span style="color: #d97706; background: #fef3c7; padding: 2px 6px; border-radius: 4px;">~${cls.diff?.modified || 0}</span>
                      <span style="color: #dc2626; background: #fee2e2; padding: 2px 6px; border-radius: 4px;">-${cls.diff?.removed || 0}</span>
                      <span style="color: #64748b; background: #f1f5f9; padding: 2px 6px; border-radius: 4px;">=${cls.diff?.unchanged || 0} unchanged</span>
                    </div>
                  </div>
                  ${cls.slots && cls.slots.length ? `
                    <div style="margin-top: 10px; display: flex; flex-direction: column; gap: 6px;">
                      ${cls.slots.map(s => `
                        <div style="font-size: 12px; display: flex; gap: 8px; align-items: center; padding: 4px 8px; border-radius: 4px; background: ${s.type === 'added' ? '#f0fdf4' : (s.type === 'removed' ? '#fef2f2' : '#fffbeb')}; border: 1px solid ${s.type === 'added' ? '#bbf7d0' : (s.type === 'removed' ? '#fecaca' : '#fde68a')};">
                          <strong style="font-family: monospace; text-transform: uppercase;">[${escapeHtml(s.type)}]</strong>
                          <span>${escapeHtml(s.key)}:</span>
                          ${s.base ? `<span style="color: #dc2626; text-decoration: line-through;">${escapeHtml(s.base.subject)} (${escapeHtml(s.base.teacher)})</span>` : ''}
                          ${s.target ? `<span style="color: #16a34a; font-weight: 600;">➔ ${escapeHtml(s.target.subject)} (${escapeHtml(s.target.teacher)})</span>` : ''}
                        </div>
                      `).join('')}
                    </div>
                  ` : '<div style="font-size: 12px; color: #64748b;">No slot changes between these two commits for this class.</div>'}
                </div>
              `).join('')}
            </div>
          </div>
        `;

        // It opens under the list, out of sight; 80px keeps it clear of the fixed top bar
        container.style.scrollMarginTop = '80px';
        container.scrollIntoView({ block: 'start' });

        container.querySelector('#tt-close-compare-btn')?.addEventListener('click', () => {
          container.style.display = 'none';
          container.innerHTML = '';
        });
      } catch (err) {
        container.innerHTML = `<div style="padding: 16px; color: #b91c1c; background: #fef2f2; border-radius: 8px;">Error: ${escapeHtml(err.message)}</div>`;
      }
    }

    async _restoreCommitToDraft(trackId, btn = null) {
      const ok = await showConfirm(`Restore production commit "${trackId}" into a Development draft?\n\nPer rule ENV-2, this will copy the historical slots into a Development draft for editing. Production remains strictly unchanged until a new draft goes through the approval and go-live pipeline.`, 'Restore Production Commit', null, null, { confirmText: 'Restore to Draft' });
      if (!ok) return;

      const run = async () => {
        const token = (typeof getToken === 'function' ? getToken() : null) || (window.sessionStorage ? (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token')) : null);
        const res = await fetch(`/api/timetable/commits/${encodeURIComponent(trackId)}/restore-to-draft`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { 'Authorization': 'Bearer ' + token } : {})
          }
        });

        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.error || 'Restore to draft failed');
        }

        const data = await res.json();

        // Switch to development environment and load workspace
        if (window.state) {
          window.state.env = 'development';
          if (data.workspaceId) {
            window.state.activeWorkspaceId = data.workspaceId;
            window.state.devWorkspaceId = data.workspaceId;
          }
          window.state.view = 'editor';
        }
        if (typeof updateWorkspaceMode === 'function') {
          updateWorkspaceMode('development');
        }
        if (typeof render === 'function') {
          render();
        }
      };

      try {
        if (typeof withBtn === 'function') {
          await withBtn(btn || null, { busy: 'Restoring…', done: 'Restored' }, run);
        } else {
          await run();
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('We couldn’t restore the version just now', 'error', err);
      }
    }

    async _loadCommitDetails(trackId, diffPanelEl) {
      try {
        const token = (typeof getToken === 'function' ? getToken() : null) || (window.sessionStorage ? (sessionStorage.getItem('eams_token') || sessionStorage.getItem('token')) : null);
        const res = await fetch(`/api/timetable/commits/${encodeURIComponent(trackId)}`, {
          headers: token ? { 'Authorization': 'Bearer ' + token } : {}
        });
        if (!res.ok) throw new Error('Failed to load commit details');
        const data = await res.json();
        const classes = data.classes || [];

        if (!classes.length) {
          diffPanelEl.innerHTML = `<div style="font-size: 12px; color: #64748b;">No per-class snapshot details recorded for this commit.</div>`;
          diffPanelEl.dataset.loaded = 'true';
          return;
        }

        diffPanelEl.innerHTML = `
          <div style="display: flex; flex-direction: column; gap: 12px;">
            ${classes.map(cls => `
              <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 12px;">
                <div style="font-weight: 600; font-size: 13px; color: #1e293b; margin-bottom: 8px;">
                  Class: ${cls.className || cls.classId} (v${cls.version || 1})
                </div>
                <div style="font-size: 12px; display: flex; gap: 10px; color: #475569;">
                  <span>Added: <strong style="color: #16a34a;">${cls.diff?.added || 0}</strong></span>
                  <span>Modified: <strong style="color: #d97706;">${cls.diff?.modified || 0}</strong></span>
                  <span>Removed: <strong style="color: #dc2626;">${cls.diff?.removed || 0}</strong></span>
                  <span>Unchanged: <strong>${cls.diff?.unchanged || 0}</strong></span>
                </div>
              </div>
            `).join('')}
          </div>
        `;
        diffPanelEl.dataset.loaded = 'true';
      } catch (err) {
        diffPanelEl.innerHTML = `<div style="font-size: 12px; color: #dc2626;">Failed to load diff: ${escapeHtml(err.message)}</div>`;
      }
    }
  }

  window.TimetableHistoryView = TimetableHistoryView;
  window.ProductionHistoryView = TimetableHistoryView; // Backward compatibility alias
})(window);
