/**
 * public/js/modules/approvals.module.js
 * EAMS Timetable v3 — HOD Review Portal, Approvals Console & Stale Merge Dialog
 * Implements:
 * HOD Review Banner with Draft Health Gauge
 * Sticky Decision Bar (Approve & Deploy 🚀, Schedule Go-Live, Reject with Remarks)
 * Per-slot HOD Remarks
 * Stale-Draft 3-Way Merge Alert Banner & Resolution Dialog (Auto, Keep Mine, Take Prod)
 */

(function (window) {
  'use strict';

  function esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Value for <input type="datetime-local">, which is read back as local time.
  // toISOString() is UTC and would shift the time by the zone offset.
  function toLocalInput(value) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '';
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  function getAuthToken() {
    try {
      if (typeof getToken === 'function') {
        const t = getToken();
        if (t) return t;
      }
    } catch (_) {}
    try {
      if (typeof sessionStorage !== 'undefined') {
        const t = sessionStorage.getItem('eams_token') || sessionStorage.getItem('token');
        if (t) return t;
      }
    } catch (_) {}
    try {
      if (typeof localStorage !== 'undefined') {
        const t = localStorage.getItem('eams_token') || localStorage.getItem('token');
        if (t) return t;
      }
    } catch (_) {}
    if (typeof TOKEN !== 'undefined' && TOKEN) return TOKEN;
    return '';
  }

  function getAuthHeaders(extra = {}) {
    const token = getAuthToken();
    const headers = Object.assign({}, extra);
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  }

  function notifyMsg(msg, type = 'info') {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, type);
    } else if (typeof window.notify === 'function') {
      window.notify(msg, type);
    }
  }

  function fmtIstDateTime(val) {
    if (!val) return '';
    try {
      const dt = new Date(val);
      if (isNaN(dt.getTime())) return '';
      return dt.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
      }) + ' IST';
    } catch (_) {
      return '';
    }
  }

  function formatCommentText(str) {
    const raw = String(str || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
    return esc(raw);
  }

  function makeApiError(data, status, fallbackMsg) {
    const err = new Error(data?.error || fallbackMsg || `Request failed with HTTP ${status}`);
    err.status = status;
    err.code = data?.code || '';
    err.data = data || null;
    return err;
  }

  function openActionDialog(opts = {}) {
    return new Promise((resolve) => {
      document.getElementById('tt-appr-action-modal')?.remove();
      const bg = document.createElement('div');
      bg.id = 'tt-appr-action-modal';
      bg.className = 'modal-bg open';
      bg.style.zIndex = '12000';
      const hasInput = Boolean(opts.inputLabel);
      const isDanger = Boolean(opts.danger);
      bg.innerHTML = `
        <div class="modal" style="max-width:460px;">
          <div class="modal-hd">
            <div>
              <span class="modal-eyebrow">${esc(opts.eyebrow || 'APPROVAL WORKFLOW')}</span>
              <h2 class="modal-title">${esc(opts.title || 'Confirm Action')}</h2>
            </div>
            <button type="button" class="modal-close" id="tt-am-close" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>
          </div>
          <div class="modal-body" style="padding:16px 20px;display:flex;flex-direction:column;gap:10px;">
            ${opts.message ? `<div style="font-size:13px;color:var(--td,#1a2e1a);line-height:1.5;">${esc(opts.message)}</div>` : ''}
            ${opts.hint ? `<div style="font-size:11.5px;color:var(--tmu,#5a7a5a);">${esc(opts.hint)}</div>` : ''}
            ${hasInput ? `
              <div>
                <label for="tt-am-input" style="font-size:11.5px;font-weight:700;display:block;margin-bottom:4px;">${esc(opts.inputLabel)}</label>
                <textarea id="tt-am-input" rows="3" class="fc" placeholder="${esc(opts.placeholder || '')}" style="width:100%;box-sizing:border-box;">${esc(opts.defaultValue || '')}</textarea>
                <div id="tt-am-err" style="display:none;color:#dc2626;font-size:11.5px;margin-top:4px;"></div>
              </div>
            ` : ''}
          </div>
          <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn-out" id="tt-am-cancel">Cancel</button>
            <button type="button" class="${isDanger ? 'btn-danger' : 'btn-pri'}" id="tt-am-confirm" style="${isDanger ? 'background:#dc2626;color:#fff;border:none;padding:8px 16px;border-radius:8px;font-weight:600;cursor:pointer;' : ''}">${esc(opts.confirmText || 'Confirm')}</button>
          </div>
        </div>
      `;
      document.body.appendChild(bg);
      let settled = false;
      const finish = (confirmed, value = '') => {
        if (settled) return;
        settled = true;
        bg.remove();
        resolve({ confirmed, value });
      };
      bg.addEventListener('modal:before-close', (e) => { e.preventDefault(); finish(false); });
      bg.querySelector('#tt-am-close').addEventListener('click', () => finish(false));
      bg.querySelector('#tt-am-cancel').addEventListener('click', () => finish(false));
      bg.addEventListener('click', (e) => { if (e.target === bg) finish(false); });
      bg.querySelector('#tt-am-confirm').addEventListener('click', () => {
        const inp = bg.querySelector('#tt-am-input');
        const val = inp ? inp.value.trim() : '';
        if (opts.requireInput && !val) {
          const errEl = bg.querySelector('#tt-am-err');
          if (errEl) {
            errEl.textContent = 'This field is required.';
            errEl.style.display = 'block';
          }
          return;
        }
        finish(true, val);
      });
    });
  }

  const TimetableApprovals = {
    /**
     * Submit workspace/draft for HOD approval
     */
    async submitForApproval(workspaceId, payload = {}, btn = null) {
      const run = async () => {
        const res = await fetch(`/api/timetable/workspaces/${workspaceId}/submit`, {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok) {
          throw makeApiError(data, res.status, `Submit failed with HTTP ${res.status}`);
        }
        return data;
      };
      try {
        return typeof withBtn === 'function'
          ? await withBtn(btn || null, { busy: 'Submitting…', done: 'Submitted' }, run)
          : await run();
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t submit for approval. Wait a few seconds and try again.', 'error');
        throw err;
      }
    },

    async fetchCommitTracker() {
      const res = await fetch('/api/timetable/commits/tracker', {
        headers: getAuthHeaders()
      });
      const data = await res.json();
      if (!res.ok) throw makeApiError(data, res.status, `Failed to load approval tracker (${res.status})`);
      return Array.isArray(data.data) ? data.data : [];
    },

    /**
     * Approve caller's department row on a pending commit (PUB-4, PUB-12, PUB-22)
     */
    async approveCommit(trackId, options = {}, btn = null) {
      const run = async () => {
        const res = await fetch(`/api/timetable/commits/${encodeURIComponent(trackId)}/approve`, {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify(options)
        });
        const data = await res.json();
        if (!res.ok) {
          throw makeApiError(data, res.status, `Approval failed with HTTP ${res.status}`);
        }
        return data;
      };
      try {
        return typeof withBtn === 'function'
          ? await withBtn(btn || null, { busy: 'Approving…', done: 'Approved' }, run)
          : await run();
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Something went wrong while approving the version. Wait a few seconds and try again.', 'error');
        throw err;
      }
    },

    /**
     * Reject caller's department row with required reason (PUB-5)
     */
    async rejectCommit(trackId, reason, options = {}) {
      if (!reason || !reason.trim()) {
        throw new Error('A rejection remark/reason is required.');
      }
      const res = await fetch(`/api/timetable/commits/${encodeURIComponent(trackId)}/reject`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ...options, reason: reason.trim() })
      });
      const data = await res.json();
      if (!res.ok) {
        throw makeApiError(data, res.status, `Rejection failed with HTTP ${res.status}`);
      }
      return data;
    },

    /**
     * Coordinator commits after all required HOD approvals are complete (Rule PUB-22)
     */
    async commitPush(trackId) {
      const res = await fetch(`/api/timetable/commits/${encodeURIComponent(trackId)}/commit`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (!res.ok) {
        throw makeApiError(data, res.status, `Commit failed with HTTP ${res.status}`);
      }
      return data;
    },

    /**
     * Coordinator withdraws push any time before go-live (PUB-13)
     */
    async withdrawCommit(trackId, reason = '') {
      const res = await fetch(`/api/timetable/commits/${encodeURIComponent(trackId)}/withdraw`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(reason ? { reason } : {})
      });
      const data = await res.json();
      if (!res.ok) {
        throw makeApiError(data, res.status, `Withdraw failed with HTTP ${res.status}`);
      }
      return data;
    },

    /**
     * Coordinator picks new effective date after late approval and re-runs checks (PUB-12)
     */
    async updateEffectiveDate(trackId, effectiveDate) {
      const res = await fetch(`/api/timetable/commits/${encodeURIComponent(trackId)}/effective-date`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ effectiveDate })
      });
      const data = await res.json();
      if (!res.ok) {
        throw makeApiError(data, res.status, `Effective date update failed with HTTP ${res.status}`);
      }
      return data;
    },

    /**
     * Coordinator books a maintenance window for a committed push (PUB-23)
     */
    async bookMaintenanceWindow(trackId, payload = {}) {
      const res = await fetch(`/api/timetable/commits/${encodeURIComponent(trackId)}/book-window`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        throw makeApiError(data, res.status, `Booking maintenance window failed with HTTP ${res.status}`);
      }
      return data;
    },

    /**
     * Fetch maintenance window details and allowed envelope for a commit
     */
    async fetchCommitWindow(trackId) {
      const res = await fetch(`/api/timetable/commits/${encodeURIComponent(trackId)}/window`, {
        headers: getAuthHeaders()
      });
      const data = await res.json();
      if (!res.ok) throw makeApiError(data, res.status, `Failed to load window details (${res.status})`);
      return data.data || {};
    },

    /**
     * Sudo Admin, Super Admin, or Coordinator stops an active maintenance window early
     */
    async stopMaintenanceWindow(windowId, reason = 'Stopped early by user') {
      const cleanReason = (typeof reason === 'string' && reason.trim()) ? reason.trim() : 'Stopped early by user';
      const res = await fetch(`/api/timetable/maintenance-windows/${encodeURIComponent(windowId)}/end-early`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ reason: cleanReason })
      });
      const data = await res.json();
      if (!res.ok) {
        throw makeApiError(data, res.status, `Stopping maintenance window failed with HTTP ${res.status}`);
      }
      return data;
    },

    /**
     * Sudo Admin, Super Admin, or Coordinator cancels a scheduled maintenance window before start
     */
    async cancelMaintenanceWindow(windowId, reason = 'Cancelled by user') {
      const cleanReason = (typeof reason === 'string' && reason.trim()) ? reason.trim() : 'Cancelled by user';
      const res = await fetch(`/api/timetable/maintenance-windows/${encodeURIComponent(windowId)}/cancel`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ reason: cleanReason })
      });
      const data = await res.json();
      if (!res.ok) {
        throw makeApiError(data, res.status, `Cancelling maintenance window failed with HTTP ${res.status}`);
      }
      return data;
    },

    /**
     * Sudo Admin or coordinator reschedules a maintenance window (PUB-23)
     */
    async rescheduleMaintenanceWindow(windowId, payload = {}) {
      const res = await fetch(`/api/timetable/maintenance-windows/${encodeURIComponent(windowId)}/reschedule`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        throw makeApiError(data, res.status, `Rescheduling window failed with HTTP ${res.status}`);
      }
      return data;
    },

    async postSlotComment(workspaceId, payload) {
      const res = await fetch(`/api/timetable/workspaces/${encodeURIComponent(workspaceId)}/comments`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw makeApiError(data, res.status, `Comment failed (${res.status})`);
      return data;
    },

    async resolveSlotComment(workspaceId, commentId) {
      const res = await fetch(`/api/timetable/workspaces/${encodeURIComponent(workspaceId)}/comments/${encodeURIComponent(commentId)}/resolve`, {
        method: 'PATCH',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' })
      });
      const data = await res.json();
      if (!res.ok) throw makeApiError(data, res.status, `Resolve failed (${res.status})`);
      return data;
    },

    /**
     * Schedule commit for forward-only go-live
     */
    async scheduleGoLive(trackId, goLiveAt) {
      if (!goLiveAt) {
        throw new Error('Target goLiveAt date-time is required.');
      }
      const res = await fetch(`/api/timetable/commits/${trackId}/schedule`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ goLiveAt })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Scheduling failed with HTTP ${res.status}`);
      }
      return data;
    },

    /**
     * Execute 3-way merge on a stale draft
     */
    async mergeDraft(workspaceId, classId, payload = {}) {
      const res = await fetch(`/api/timetable/workspaces/${workspaceId}/classes/${classId}/merge`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Merge failed with HTTP ${res.status}`);
      }
      return data;
    },

    /**
     * Phase 8.2: 3-Way Reload Base (PUB-18) — pulls non-conflicting Production updates,
     * preserves coordinator edits, and returns both-side conflicts.
     */
    async reloadBase(workspaceId, classId, payload = {}) {
      const res = await fetch(`/api/timetable/workspaces/${workspaceId}/classes/${classId}/reload-base`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Reload base failed with HTTP ${res.status}`);
      }
      return data;
    },

    /**
     * Render Persistent Stale Alert Strip
     */
    renderStaleBanner(draft, onMergeClick) {
      if (!draft || !draft.isStale) return '';

      const banner = document.createElement('div');
      banner.className = 'tt-stale-banner';
      banner.style.cssText = 'background:#fef3c7;border:1px solid #fde68a;color:#92400e;padding:12px 18px;border-radius:10px;margin-bottom:16px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;box-shadow:0 1px 3px rgba(0,0,0,0.05);';

      banner.innerHTML = `
        <div style="display:flex;align-items:center;gap:12px;">
          <div style="font-size:20px;">⚠️</div>
          <div>
            <div style="font-weight:700;font-size:13.5px;">Production has advanced since this draft was created</div>
            <div style="font-size:12px;color:#b45309;margin-top:1px;">
              Live head is at <code>${esc(draft.headTrackId || 'latest')}</code>. Draft is based on <code>${esc(draft.baseTrackId || 'older')}</code>.
            </div>
          </div>
        </div>
        <div style="display:flex;gap:8px;">
          <button id="tt-stale-merge-btn" style="background:#b45309;color:#ffffff;border:none;padding:6px 14px;border-radius:6px;font-size:12.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px;">
            Review &amp; Merge Changes
          </button>
        </div>
      `;

      banner.querySelector('#tt-stale-merge-btn').addEventListener('click', async () => {
        try {
          if (typeof onMergeClick === 'function') {
            await onMergeClick(draft);
          } else {
            await this.openMergeDialog({
              workspaceId: draft.workspaceId,
              classId: draft.classId,
              className: draft.className
            });
          }
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Something went wrong while merging the latest changes. Please try again.', 'error');
        }
      });

      return banner;
    },

    /**
     * Open 3-Way Merge Resolution Dialog
     */
    async openMergeDialog(options = {}) {
      const { workspaceId, classId, className, onMerged } = options;

      if (document.getElementById('tt-merge-modal')) {
        document.getElementById('tt-merge-modal').remove();
      }

      const modal = document.createElement('div');
      modal.id = 'tt-merge-modal';
      modal.style.position = 'fixed';
      modal.style.inset = '0';
      modal.style.background = 'rgba(15,23,42,0.6)';
      modal.style.backdropFilter = 'blur(4px)';
      modal.style.zIndex = '10000';
      modal.style.display = 'flex';
      modal.style.alignItems = 'center';
      modal.style.justifyContent = 'center';
      modal.style.padding = '20px';

      modal.innerHTML = `
        <div style="background:#ffffff;border-radius:14px;max-width:760px;width:100%;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 25px 50px -12px rgba(0,0,0,0.25);overflow:hidden;">
          <div style="background:linear-gradient(135deg, #b45309 0%, #d97706 100%);color:#ffffff;padding:18px 24px;display:flex;justify-content:space-between;align-items:center;">
            <div>
              <span style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.9;font-weight:700;">THREE-WAY MERGE ENGINE</span>
              <h3 style="margin:2px 0 0 0;font-size:18px;font-weight:600;">Resolve Changes for ${esc(className || 'Class')}</h3>
            </div>
            <button id="tt-merge-close" style="background:transparent;border:none;color:#ffffff;font-size:24px;line-height:1;cursor:pointer;">&times;</button>
          </div>

          <div style="padding:24px;overflow-y:auto;flex:1;">
            <p style="margin:0 0 16px 0;font-size:13.5px;color:#334155;line-height:1.5;">
              Production timetable received updates while your draft was open. Select how you would like to reconcile differences. A <b>pre-merge checkpoint</b> will be created automatically for 1-click undo.
            </p>

            <div style="display:flex;flex-direction:column;gap:12px;">
              <!-- Option 1: Auto-Merge -->
              <div class="tt-merge-opt" style="border:1px solid #cbd5e1;border-radius:10px;padding:14px;background:#f8fafc;cursor:pointer;transition:all 0.2s;" data-mode="auto">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <b style="font-size:14px;color:#0f172a;">1. Smart Auto-Merge (Recommended)</b>
                  <span style="background:#dcfce7;color:#166534;font-size:11px;font-weight:700;padding:2px 8px;border-radius:12px;">Disjoint Safe</span>
                </div>
                <div style="font-size:12px;color:#64748b;margin-top:4px;">
                  Automatically incorporates non-overlapping production edits while preserving your draft modifications.
                </div>
              </div>

              <!-- Option 2: Keep Mine -->
              <div class="tt-merge-opt" style="border:1px solid #cbd5e1;border-radius:10px;padding:14px;background:#f8fafc;cursor:pointer;transition:all 0.2s;" data-mode="keep_mine">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <b style="font-size:14px;color:#0f172a;">2. Keep Mine (Override Production)</b>
                  <span style="background:#fef3c7;color:#92400e;font-size:11px;font-weight:700;padding:2px 8px;border-radius:12px;">Requires Reason</span>
                </div>
                <div style="font-size:12px;color:#64748b;margin-top:4px;">
                  Retains all current draft slots, advancing your base to production head. Requires an audit reason.
                </div>
                <div id="tt-keep-mine-input-wrap" style="display:none;margin-top:10px;">
                  <input type="text" id="tt-keep-mine-reason" placeholder="Mandatory reason (e.g. Syllabus revision approved by HOD)" style="width:100%;padding:8px 12px;border:1px solid #cbd5e1;border-radius:6px;font-size:12.5px;box-sizing:border-box;" />
                </div>
              </div>

              <!-- Option 3: Take Production -->
              <div class="tt-merge-opt" style="border:1px solid #cbd5e1;border-radius:10px;padding:14px;background:#f8fafc;cursor:pointer;transition:all 0.2s;" data-mode="take_production">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <b style="font-size:14px;color:#0f172a;">3. Take Production (Fast-Forward)</b>
                  <span style="background:#fee2e2;color:#991b1b;font-size:11px;font-weight:700;padding:2px 8px;border-radius:12px;">Discards Draft</span>
                </div>
                <div style="font-size:12px;color:#64748b;margin-top:4px;">
                  Discards local changes in this class and synchronizes with current live production schedule.
                </div>
              </div>
            </div>

            <div id="tt-merge-status" style="margin-top:16px;display:none;"></div>
          </div>

          <div style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <button id="tt-merge-reload-base" type="button" style="padding:8px 14px;border:1px solid #0284c7;background:#f0f9ff;color:#0369a1;border-radius:6px;font-size:12.5px;font-weight:600;cursor:pointer;">Reload Base (3-Way Keep Mine)</button>
            <div style="display:flex;gap:10px;">
              <button id="tt-merge-cancel" style="padding:8px 16px;border:1px solid #cbd5e1;background:#ffffff;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer;">Cancel</button>
              <button id="tt-merge-apply" style="padding:8px 20px;background:#1b5e20;color:#ffffff;border:none;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer;" disabled>Apply Resolution</button>
            </div>
          </div>
        </div>
      `;

      document.body.appendChild(modal);

      let selectedMode = null;
      const opts = modal.querySelectorAll('.tt-merge-opt');
      const applyBtn = modal.querySelector('#tt-merge-apply');
      const keepMineWrap = modal.querySelector('#tt-keep-mine-input-wrap');
      const reasonInput = modal.querySelector('#tt-keep-mine-reason');
      const statusEl = modal.querySelector('#tt-merge-status');

      opts.forEach(opt => {
        opt.addEventListener('click', () => {
          opts.forEach(o => {
            o.style.borderColor = '#cbd5e1';
            o.style.background = '#f8fafc';
          });
          opt.style.borderColor = '#1b5e20';
          opt.style.background = '#f0fdf4';
          selectedMode = opt.getAttribute('data-mode');
          applyBtn.disabled = false;

          if (selectedMode === 'keep_mine') {
            keepMineWrap.style.display = 'block';
            reasonInput.focus();
          } else {
            keepMineWrap.style.display = 'none';
          }
        });
      });

      const close = () => modal.remove();
      modal.querySelector('#tt-merge-close').addEventListener('click', close);
      modal.querySelector('#tt-merge-cancel').addEventListener('click', close);
      modal.querySelector('#tt-merge-reload-base')?.addEventListener('click', async () => {
        const reloadBtn = modal.querySelector('#tt-merge-reload-base');
        try {
          let mergeRes = null;
          const runReload = async () => {
            mergeRes = await TimetableApprovals.reloadBase(workspaceId, classId, {});
            statusEl.style.display = 'block';
            if (mergeRes.clean) {
              statusEl.innerHTML = `<div style="padding:10px 14px;background:#dcfce7;color:#166534;border-radius:6px;font-size:12.5px;font-weight:600;">✓ Reloaded cleanly from Production while keeping your draft edits.</div>`;
              setTimeout(() => {
                close();
                if (typeof onMerged === 'function') onMerged(mergeRes);
                else if (window.location) window.location.reload();
              }, 800);
            } else {
              const list = (mergeRes.conflicts || []).map(c =>
                `<li><b>${esc(c.day)} P${esc(c.period)}:</b> Mine: ${esc(c.mine?.subject || 'Cleared')} vs Prod: ${esc(c.theirs?.subject || 'Cleared')}</li>`
              ).join('');
              statusEl.innerHTML = `<div style="padding:10px 14px;background:#fef3c7;color:#92400e;border-radius:6px;font-size:12px;"><b>Your edits were kept. ${mergeRes.conflicts?.length || 0} slot(s) changed on both sides:</b><ul style="margin:6px 0 0 18px;padding:0;">${list}</ul></div>`;
            }
          };
          if (typeof withBtn === 'function') {
            await withBtn(reloadBtn, { busy: 'Reloading…', done: 'Reloaded' }, runReload);
          } else {
            reloadBtn.disabled = true;
            reloadBtn.textContent = 'Reloading…';
            await runReload();
            if (!mergeRes?.clean) {
              reloadBtn.disabled = false;
              reloadBtn.textContent = 'Reload Base (3-Way Keep Mine)';
            }
          }
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Something went wrong while merging the latest changes. Please try again.', 'error');
          statusEl.style.display = 'block';
          statusEl.innerHTML = `<div style="padding:10px 14px;background:#fee2e2;color:#991b1b;border-radius:6px;font-size:12.5px;font-weight:600;">Error: ${esc(err.message)}</div>`;
        }
      });

      applyBtn.addEventListener('click', async () => {
        if (!selectedMode) return;
        const payload = {
          strategy: selectedMode === 'keep_mine'
            ? 'keep-mine'
            : (selectedMode === 'take_production' ? 'take-production' : selectedMode)
        };
        if (selectedMode === 'keep_mine') {
          const reason = reasonInput.value.trim();
          if (!reason) {
            notifyMsg('Mandatory reason string is required for Keep Mine.', 'warn');
            return;
          }
          payload.reason = reason;
        }
        statusEl.style.display = 'none';

        const runApply = async () => {
          const res = await TimetableApprovals.mergeDraft(workspaceId, classId, payload);
          statusEl.style.display = 'block';
          statusEl.innerHTML = `<div style="padding:10px 14px;background:#dcfce7;color:#166534;border-radius:6px;font-size:12.5px;font-weight:600;">✓ Merge completed cleanly! Revision updated.</div>`;
          return res;
        };

        try {
          if (typeof withBtn === 'function') {
            await withBtn(applyBtn, {
              busy: 'Applying…',
              done: 'Merged',
              doneMs: 800,
              onDone: (res) => {
                close();
                if (typeof onMerged === 'function') onMerged(res);
                else if (window.location) window.location.reload();
              }
            }, runApply);
          } else {
            applyBtn.disabled = true;
            applyBtn.textContent = 'Applying...';
            const res = await runApply();
            setTimeout(() => {
              close();
              if (typeof onMerged === 'function') onMerged(res);
              else if (window.location) window.location.reload();
            }, 800);
          }
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Something went wrong while merging the latest changes. Please try again.', 'error');
          statusEl.style.display = 'block';
          statusEl.innerHTML = `<div style="padding:10px 14px;background:#fee2e2;color:#991b1b;border-radius:6px;font-size:12.5px;font-weight:600;">Error: ${esc(err.message)}</div>`;
        }
      });
    },

    /**
     * Open modal for coordinator to pick a new effective date on late approval & re-run checks (Rule PUB-12)
     */
    async openPickNewEffectiveDateModal(commit, onUpdated) {
      document.getElementById('tt-pick-date-modal')?.remove();
      const bg = document.createElement('div');
      bg.id = 'tt-pick-date-modal';
      bg.className = 'modal-bg open';
      bg.style.zIndex = '11000';
      bg.innerHTML = `
        <div class="modal" style="max-width:560px;max-height:90vh;display:flex;flex-direction:column;">
          <div class="modal-hd">
            <div>
              <span class="modal-eyebrow">RULE PUB-12 · LATE APPROVAL RECOVERY</span>
              <h2 class="modal-title">Pick New Effective Date (${esc(commit.trackId)})</h2>
            </div>
            <button type="button" class="modal-close" id="tt-pd-close" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>
          </div>
          <div class="modal-body" style="padding:16px 20px;overflow-y:auto;">
            <div style="font-size:12.5px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:10px 12px;margin-bottom:12px;">
              Previous effective date <b>${esc(commit.effectiveDateKey || 'passed')}</b> can no longer go live. Pick a valid date from the calendar and re-run all 9 checks.
            </div>
            <div id="tt-pd-controls-mount"></div>
            <div id="tt-pd-error" style="display:none;margin-top:10px;padding:9px 12px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:12px;"></div>
          </div>
          <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn-out" id="tt-pd-cancel">Cancel</button>
            <button type="button" class="btn-pri" id="tt-pd-save" disabled>Save New Effective Date &amp; Re-check</button>
          </div>
        </div>
      `;
      document.body.appendChild(bg);

      const close = () => bg.remove();
      bg.addEventListener('modal:before-close', (e) => { e.preventDefault(); close(); });
      bg.querySelector('#tt-pd-close').addEventListener('click', close);
      bg.querySelector('#tt-pd-cancel').addEventListener('click', close);
      bg.addEventListener('click', e => { if (e.target === bg) close(); });

      const saveBtn = bg.querySelector('#tt-pd-save');
      const errEl = bg.querySelector('#tt-pd-error');
      const mountEl = bg.querySelector('#tt-pd-controls-mount');

      let chosenDate = '';
      if (commit.workspaceId) {
        const ctrl = await this.mountSubmitControls(mountEl, {
          workspaceId: commit.workspaceId,
          classIds: (commit.classIds || []).map(String),
          onChange: (st) => {
            chosenDate = st.effectiveDate || '';
            saveBtn.disabled = !st.valid;
          }
        });
        if (ctrl) {
          chosenDate = ctrl.getDate() || '';
          saveBtn.disabled = !ctrl.isValid();
        }
      } else {
        mountEl.innerHTML = `<input type="date" id="tt-pd-fallback-date" class="fc" style="width:100%;">`;
        const inp = mountEl.querySelector('#tt-pd-fallback-date');
        inp.addEventListener('input', () => {
          chosenDate = inp.value;
          saveBtn.disabled = !chosenDate;
        });
      }

      saveBtn.addEventListener('click', async () => {
        errEl.style.display = 'none';
        const runSave = async () => {
          const res = await this.updateEffectiveDate(commit.trackId, chosenDate);
          if (typeof onUpdated === 'function') await onUpdated(res);
          return res;
        };
        try {
          if (typeof withBtn === 'function') {
            await withBtn(saveBtn, {
              busy: 'Saving…',
              done: 'Saved',
              doneMs: 700,
              onDone: () => close()
            }, runSave);
          } else {
            saveBtn.disabled = true;
            saveBtn.textContent = 'Validating & Saving…';
            await runSave();
            close();
          }
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Couldn’t update the effective date. Please try again.', 'error');
          errEl.textContent = err.message || 'Failed to update effective date';
          errEl.style.display = 'block';
        }
      });
    },

    /**
     * Open modal to pin a review comment to a specific timetable slot (Rule FEAT-9)
     */
    async openPinSlotCommentModal(commit, onUpdated) {
      if (!commit || !commit.workspaceId) {
        notifyMsg('Slot comments require a linked workspace.', 'warn');
        return;
      }
      document.getElementById('tt-pin-comment-modal')?.remove();
      const slots = Array.isArray(commit.slotChoices) ? commit.slotChoices : [];
      const bg = document.createElement('div');
      bg.id = 'tt-pin-comment-modal';
      bg.className = 'modal-bg open';
      bg.style.zIndex = '11000';
      bg.innerHTML = `
        <div class="modal" style="max-width:520px;max-height:88vh;display:flex;flex-direction:column;">
          <div class="modal-hd">
            <div>
              <span class="modal-eyebrow">FEAT-9 · SLOT-PINNED REVIEW COMMENT</span>
              <h2 class="modal-title">Pin Comment to Slot (${esc(commit.trackId)})</h2>
            </div>
            <button type="button" class="modal-close" id="tt-pc-close" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>
          </div>
          <div class="modal-body" style="padding:16px 20px;display:flex;flex-direction:column;gap:12px;">
            <div>
              <label for="tt-pc-slot" style="font-size:12px;font-weight:700;display:block;margin-bottom:4px;">Select Slot</label>
              <select id="tt-pc-slot" class="fc" style="width:100%;">
                ${slots.length
                  ? slots.map((s, idx) => `<option value="${esc(String(idx))}">${esc(s.className || 'Class')} · ${esc(s.day)} P${esc(String(s.period))} — ${esc(s.subject || 'Slot')} (${esc(s.teacher || 'TBA')})</option>`).join('')
                  : `<option value="">Workspace-level comment</option>`}
              </select>
            </div>
            <div>
              <label for="tt-pc-body" style="font-size:12px;font-weight:700;display:block;margin-bottom:4px;">Comment / Requested Change</label>
              <textarea id="tt-pc-body" rows="3" class="fc" placeholder="e.g. Swap Maths out of morning P1 or confirm lab hall allocation…" style="width:100%;box-sizing:border-box;"></textarea>
            </div>
            <div id="tt-pc-error" style="display:none;color:#dc2626;font-size:12px;"></div>
          </div>
          <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" class="btn-out" id="tt-pc-cancel">Cancel</button>
            <button type="button" class="btn-pri" id="tt-pc-post">Pin Comment</button>
          </div>
        </div>
      `;
      document.body.appendChild(bg);

      const close = () => bg.remove();
      bg.addEventListener('modal:before-close', (e) => { e.preventDefault(); close(); });
      bg.querySelector('#tt-pc-close').addEventListener('click', close);
      bg.querySelector('#tt-pc-cancel').addEventListener('click', close);
      bg.addEventListener('click', e => { if (e.target === bg) close(); });

      bg.querySelector('#tt-pc-post').addEventListener('click', async () => {
        const idxVal = bg.querySelector('#tt-pc-slot').value;
        const bodyInp = bg.querySelector('#tt-pc-body');
        const bodyText = bodyInp ? bodyInp.value.trim() : '';
        const errEl = bg.querySelector('#tt-pc-error');
        if (!bodyText) {
          errEl.textContent = 'Comment text is required.';
          errEl.style.display = 'block';
          return;
        }
        const picked = idxVal !== '' && slots[Number(idxVal)] ? slots[Number(idxVal)] : null;
        const postBtn = bg.querySelector('#tt-pc-post');
        try {
          await withBtn(postBtn, {
            busy: 'Pinning Comment…',
            done: 'Pinned Comment',
            doneMs: 700,
            onDone: () => close()
          }, async () => {
            await this.postSlotComment(commit.workspaceId, {
              draftId: commit.workspaceId,
              anchor: picked
                ? { type: 'slot', classId: picked.classId, slotKey: picked.slotKey }
                : { type: 'workspace', classId: commit.classIds?.[0] || null, slotKey: '' },
              body: bodyText
            });
            if (typeof onUpdated === 'function') await onUpdated();
          });
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Posting the comment didn’t work. Try again, or reload the page if it keeps happening.', 'error');
          errEl.textContent = err.message || 'Failed to save comment';
          errEl.style.display = 'block';
        }
      });
    },

    /**
     * Phase 11.1: Open modal to book a maintenance window for a committed push (PUB-23)
     */
    async openBookMaintenanceWindowModal(commit, onUpdated) {
      if (!commit) return;
      document.getElementById('tt-book-window-modal')?.remove();
      const trackId = commit.trackId;
      let winInfo = {};
      try {
        winInfo = await this.fetchCommitWindow(trackId);
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t load the maintenance window details. Please try again.', 'error');
        return;
      }

      const env = winInfo.envelope || {};
      const effKey = winInfo.effectiveDateKey || commit.effectiveDateKey || '';
      const allowedFromLabel = env.allowedFromLabel || '18:00 (day before)';
      const allowedUntilLabel = env.allowedUntilLabel || '07:15 (effective day)';
      const allowedFromIso = env.allowedFrom ? toLocalInput(env.allowedFrom) : '';
      const allowedUntilIso = env.allowedUntil ? toLocalInput(env.allowedUntil) : '';
      // Development: default to "start now" for a short window, so go-live runs within a minute.
      const dev = Boolean(env.devSkipWait);
      const startIso = dev ? toLocalInput(Date.now()) : allowedFromIso;
      const rangeNote = dev
        ? 'Test mode: any time from now is accepted. Go-live runs within a minute of the start time.'
        : `Between 18:00 on the day before and 07:15 on the effective date (${env.timeZone || 'Asia/Kolkata'}).`;

      const bg = document.createElement('div');
      bg.id = 'tt-book-window-modal';
      bg.className = 'modal-bg open';
      bg.style.zIndex = '11000';
      bg.innerHTML = `
        <div class="modal" style="max-width:560px;max-height:90vh;display:flex;flex-direction:column;">
          <div class="modal-hd">
            <div>
              <span class="modal-eyebrow">PHASE 11 · MAINTENANCE WINDOW BOOKING (RULE PUB-23)</span>
              <h2 class="modal-title">Book Maintenance Window (${esc(trackId)})</h2>
            </div>
            <button type="button" class="modal-close" id="tt-bw-close" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>
          </div>
          <div class="modal-body" style="padding:16px 20px;overflow-y:auto;">
            <div style="font-size:12.5px;color:#166534;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:10px 12px;margin-bottom:14px;">
              <b>Target Effective Date:</b> ${esc(effKey)}<br>
              <b>Allowed Booking Range:</b> ${esc(allowedFromLabel)} &ndash; ${esc(allowedUntilLabel)} (${esc(env.timeZone || 'Asia/Kolkata')})<br>
              <b>Max Duration:</b> 60 minutes &middot; Windows never overlap across the institution (PUB-23).
            </div>

            <div style="margin-bottom:14px;">
              <label style="display:block;font-size:12px;font-weight:700;color:var(--td);margin-bottom:6px;">Quick Presets</label>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${dev
                  ? `<button type="button" class="btn-out tt-bw-preset" data-iso="${esc(startIso)}" style="padding:4px 10px;font-size:11.5px;">Start now (test)</button>`
                  : `<button type="button" class="btn-out tt-bw-preset" data-iso="${esc(allowedFromIso)}" style="padding:4px 10px;font-size:11.5px;">18:00 (Day Before)</button>
                <button type="button" class="btn-out tt-bw-preset" data-iso="${esc(allowedUntilIso)}" style="padding:4px 10px;font-size:11.5px;">07:15 (Morning Of)</button>`}
              </div>
            </div>

            <div style="margin-bottom:14px;">
              <label for="tt-bw-start" style="display:block;font-size:12px;font-weight:700;color:var(--td);margin-bottom:4px;">Start Time (your local time)</label>
              <input type="datetime-local" id="tt-bw-start" class="inp" style="width:100%;" value="${esc(startIso)}">
              <div style="font-size:11px;color:var(--tmu);margin-top:3px;">${esc(rangeNote)}</div>
            </div>

            <div style="margin-bottom:14px;">
              <label for="tt-bw-duration" style="display:block;font-size:12px;font-weight:700;color:var(--td);margin-bottom:4px;">Duration (Minutes, 1 to 60)</label>
              <input type="number" id="tt-bw-duration" class="inp" min="1" max="60" value="${dev ? 5 : 30}" style="width:100%;">
            </div>

            <div style="font-size:11.5px;color:var(--tmu);background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:8px 10px;">
              &bull; <b>Automatic Rights:</b> As coordinator, you get maintenance rights during this window automatically (PUB-23).<br>
              &bull; <b>Sudo Admin:</b> Sudo Admin is notified and can adjust or reschedule the window if required.
            </div>

            <div id="tt-bw-error" style="display:none;margin-top:10px;padding:9px 12px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:12px;"></div>
          </div>
          <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:8px;padding:12px 20px;border-top:1px solid var(--br);">
            <button type="button" class="btn-out" id="tt-bw-cancel">Cancel</button>
            <button type="button" class="btn-pri" id="tt-bw-submit" style="background:#15803d;border-color:#15803d;">Book Maintenance Window</button>
          </div>
        </div>
      `;

      document.body.appendChild(bg);
      const close = () => bg.remove();
      bg.addEventListener('modal:before-close', (e) => { e.preventDefault(); close(); });
      bg.querySelector('#tt-bw-close').addEventListener('click', close);
      bg.querySelector('#tt-bw-cancel').addEventListener('click', close);
      bg.addEventListener('click', e => { if (e.target === bg) close(); });

      bg.querySelectorAll('.tt-bw-preset').forEach(pBtn => {
        pBtn.addEventListener('click', () => {
          const iso = pBtn.dataset.iso;
          if (iso) bg.querySelector('#tt-bw-start').value = iso;
        });
      });

      bg.querySelector('#tt-bw-submit').addEventListener('click', async () => {
        const startVal = bg.querySelector('#tt-bw-start').value;
        const durVal = Number(bg.querySelector('#tt-bw-duration').value || 30);
        const errEl = bg.querySelector('#tt-bw-error');
        if (!startVal) {
          errEl.textContent = 'Please choose a window start time.';
          errEl.style.display = 'block';
          return;
        }
        const submitBtn = bg.querySelector('#tt-bw-submit');
        try {
          await withBtn(submitBtn, {
            busy: 'Booking…',
            done: 'Booked',
            doneMs: 700,
            onDone: () => close()
          }, async () => {
            const res = await this.bookMaintenanceWindow(trackId, {
              startTime: new Date(startVal).toISOString(),
              durationMinutes: durVal
            });
            if (typeof onUpdated === 'function') await onUpdated();
            return res;
          });
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('We couldn’t book the maintenance window just now. Wait a few seconds and try again.', 'error');
          errEl.textContent = err.message || 'Failed to book maintenance window';
          errEl.style.display = 'block';
        }
      });
    },

    /**
     * Phase 11.1: Open modal for Sudo Admin or coordinator to reschedule a maintenance window
     */
    async openRescheduleMaintenanceWindowModal(commit, onUpdated) {
      if (!commit) return;
      document.getElementById('tt-resched-window-modal')?.remove();
      const trackId = commit.trackId;
      let winInfo = {};
      try {
        winInfo = await this.fetchCommitWindow(trackId);
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t load the maintenance window details. Please try again.', 'error');
        return;
      }

      const winDoc = winInfo.window || {};
      const windowId = winDoc._id || winDoc.trackId || '';
      const env = winInfo.envelope || {};
      const effKey = winInfo.effectiveDateKey || commit.effectiveDateKey || '';
      const curStartIso = winDoc.startTime ? toLocalInput(winDoc.startTime) : '';
      const curDuration = winDoc.durationMinutes || 30;

      const bg = document.createElement('div');
      bg.id = 'tt-resched-window-modal';
      bg.className = 'modal-bg open';
      bg.style.zIndex = '11000';
      bg.innerHTML = `
        <div class="modal" style="max-width:540px;max-height:90vh;display:flex;flex-direction:column;">
          <div class="modal-hd">
            <div>
              <span class="modal-eyebrow">PHASE 11 · RESCHEDULE WINDOW (PUB-23)</span>
              <h2 class="modal-title">Reschedule Maintenance Window</h2>
            </div>
            <button type="button" class="modal-close" id="tt-rw-close" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>
          </div>
          <div class="modal-body" style="padding:16px 20px;overflow-y:auto;">
            <div style="font-size:12.5px;color:var(--gD,#1b5e20);background:var(--gLt,#e8f5e9);border:1px solid var(--gB,#a5d6a7);border-radius:8px;padding:10px 12px;margin-bottom:14px;">
              <b>Window:</b> ${esc(winDoc.trackId || trackId)} &middot; <b>Effective:</b> ${esc(effKey)}<br>
              <b>Allowed Envelope:</b> ${esc(env.allowedFromLabel || '18:00')} &ndash; ${esc(env.allowedUntilLabel || '07:15')} (${esc(env.timeZone || 'Asia/Kolkata')})
            </div>

            <div style="margin-bottom:14px;">
              <label for="tt-rw-start" style="display:block;font-size:12px;font-weight:700;color:var(--td);margin-bottom:4px;">New Start Time</label>
              <input type="datetime-local" id="tt-rw-start" class="inp" style="width:100%;" value="${esc(curStartIso)}">
            </div>

            <div style="margin-bottom:14px;">
              <label for="tt-rw-duration" style="display:block;font-size:12px;font-weight:700;color:var(--td);margin-bottom:4px;">Duration (Minutes, 1 to 60)</label>
              <input type="number" id="tt-rw-duration" class="inp" min="1" max="60" value="${esc(String(curDuration))}" style="width:100%;">
            </div>

            <div style="margin-bottom:14px;">
              <label for="tt-rw-reason" style="display:block;font-size:12px;font-weight:700;color:var(--td);margin-bottom:4px;">Reason for Rescheduling</label>
              <input type="text" id="tt-rw-reason" class="inp" placeholder="e.g. Adjusted to avoid evening college event" style="width:100%;">
            </div>

            <div id="tt-rw-error" style="display:none;margin-top:10px;padding:9px 12px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:12px;"></div>
          </div>
          <div class="modal-ft" style="display:flex;justify-content:flex-end;gap:8px;padding:12px 20px;border-top:1px solid var(--br);">
            <button type="button" class="btn-out" id="tt-rw-cancel">Cancel</button>
            <button type="button" class="btn-pri" id="tt-rw-submit">Save Rescheduled Time</button>
          </div>
        </div>
      `;

      document.body.appendChild(bg);
      const close = () => bg.remove();
      bg.addEventListener('modal:before-close', (e) => { e.preventDefault(); close(); });
      bg.querySelector('#tt-rw-close').addEventListener('click', close);
      bg.querySelector('#tt-rw-cancel').addEventListener('click', close);
      bg.addEventListener('click', e => { if (e.target === bg) close(); });

      bg.querySelector('#tt-rw-submit').addEventListener('click', async () => {
        const startVal = bg.querySelector('#tt-rw-start').value;
        const durVal = Number(bg.querySelector('#tt-rw-duration').value || curDuration);
        const reasonVal = (bg.querySelector('#tt-rw-reason').value || '').trim();
        const errEl = bg.querySelector('#tt-rw-error');
        if (!startVal) {
          errEl.textContent = 'Please choose a window start time.';
          errEl.style.display = 'block';
          return;
        }
        const submitBtn = bg.querySelector('#tt-rw-submit');
        try {
          await withBtn(submitBtn, {
            busy: 'Saving Rescheduled Time…',
            done: 'Saved Rescheduled Time',
            doneMs: 700,
            onDone: () => close()
          }, async () => {
            const res = await this.rescheduleMaintenanceWindow(windowId, {
              startTime: new Date(startVal).toISOString(),
              durationMinutes: durVal,
              reason: reasonVal
            });
            if (typeof onUpdated === 'function') await onUpdated();
            return res;
          });
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('The maintenance window wasn’t rescheduled. Check your connection and try again.', 'error');
          errEl.textContent = err.message || 'Failed to reschedule window';
          errEl.style.display = 'block';
        }
      });
    },

    /**
     * Render Approval Tracker Cards with per-HOD chips, reminders, slot comments, PUB-12 & PUB-13 actions (FEAT-9)
     */
    renderCommitTracker(containerEl, commits = [], opts = {}) {
      if (!containerEl) return;
      const list = Array.isArray(commits) ? commits : [];
      if (!list.length) {
        containerEl.innerHTML = `
          <div style="text-align:center;padding:28px 16px;color:var(--tmu,#5a7a5a);">
            <div style="font-size:14px;font-weight:700;color:var(--td,#1a2e1a);margin-bottom:4px;">No Workspace Push Commits Yet</div>
            <div style="font-size:12.5px;">When a coordinator pushes a Development workspace for approval, every required HoD chip, reminder counter, and slot comment will appear here.</div>
          </div>
        `;
        return;
      }

      const statusBadge = (c) => {
        if (c.needsNewEffectiveDate && (c.status === 'pending_approval' || c.status === 'approved')) {
          return '<span class="pill warn" style="font-weight:700;">Needs New Date (PUB-12)</span>';
        }
        if (c.status === 'pending_approval') return '<span class="pill warn" style="font-weight:700;">Pending HoD Approval</span>';
        if (c.status === 'approved') return '<span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#a5d6a7;font-weight:700;">Approved &middot; Ready to Commit</span>';
        if (c.status === 'committed') return '<span class="pill" style="background:#e8f5e9;color:#1b5e20;border-color:#66bb6a;font-weight:700;">Committed &middot; Window Booking Open</span>';
        if (c.status === 'rejected') return '<span class="pill red" style="font-weight:700;">Rejected · Back in Dev</span>';
        if (c.status === 'withdrawn') return '<span class="pill" style="background:#f1f5f9;color:#475569;border-color:#cbd5e1;font-weight:700;">Withdrawn</span>';
        return `<span class="pill">${esc(String(c.status || '').replace(/_/g, ' '))}</span>`;
      };

      const renderChip = (c, row) => {
        const st = row.status || 'pending';
        const remCount = Number(row.reminderCount || 0);
        const remText = remCount > 0
          ? `${remCount} reminder${remCount === 1 ? '' : 's'} sent${row.lastRemindedDateKey ? ` (${row.lastRemindedDateKey})` : ''}`
          : '0 reminders sent';
        const stBadge = st === 'approved'
          ? '<span class="pill" style="background:#dcfce7;color:#166534;border-color:#86efac;font-size:11px;font-weight:700;">Approved</span>'
          : (st === 'rejected'
            ? '<span class="pill red" style="font-size:11px;font-weight:700;">Rejected</span>'
            : '<span class="pill warn" style="font-size:11px;font-weight:700;">Pending</span>');
        const decidedLine = row.decidedAt
          ? `${esc(row.decidedByName || row.hodName || 'HoD')} · ${esc(new Date(row.decidedAt).toLocaleString())}`
          : '';
        return `
          <div class="tt-appr-chip tt-appr-chip--${esc(st)}" data-dept-id="${esc(row.deptId)}">
            <div class="tt-appr-chip-hd">
              <div>
                <div class="tt-appr-chip-dept">${esc(row.deptName || 'Department')}</div>
                <div class="tt-appr-chip-hod">HoD: ${esc(row.hodName || 'Assigned HoD')}</div>
              </div>
              ${stBadge}
            </div>
            <div class="tt-appr-chip-rem" title="Daily 09:00 IST reminders sent (Rule PUB-11)">${esc(remText)}</div>
            ${row.comment ? `<div style="font-size:11.5px;color:var(--td,#1a2e1a);background:#fff;border:1px solid var(--br);border-radius:6px;padding:4px 7px;">"${esc(row.comment)}"</div>` : ''}
            ${decidedLine ? `<div style="font-size:10.5px;color:var(--tmu);">${decidedLine}</div>` : ''}
            ${row.canDecide ? `
              <div class="tt-appr-chip-actions">
                <button type="button" class="btn-pri tt-appr-row-approve" data-track="${esc(c.trackId)}" data-dept="${esc(row.deptId)}" style="padding:4px 12px;font-size:11.5px;">Approve</button>
                <button type="button" class="btn-out tt-appr-row-reject" data-track="${esc(c.trackId)}" data-dept="${esc(row.deptId)}" style="padding:4px 12px;font-size:11.5px;color:#dc2626;border-color:#fca5a5;">Reject</button>
              </div>
            ` : ''}
          </div>
        `;
      };

      const renderCommentsBlock = (c) => {
        const cmList = Array.isArray(c.comments) ? c.comments : [];
        if (!cmList.length) {
          return `<div class="tt-appr-comments"><div style="font-size:11.5px;color:var(--tmu);">Slot Comments (FEAT-9): None pinned yet.</div></div>`;
        }
        return `
          <div class="tt-appr-comments">
            <div style="font-size:11.5px;font-weight:700;color:var(--td);">Pinned Slot Comments (${cmList.length})</div>
            ${cmList.slice(0, 6).map(cm => {
              const slotLbl = cm.anchor?.slotKey ? cm.anchor.slotKey.replace('_', ' P') : 'Workspace';
              const badgeText = esc((cm.className ? `${cm.className} · ` : '') + slotLbl);
              return `
                <div class="tt-appr-comment-row">
                  <div>
                    <span class="pill" style="font-size:10.5px;margin-right:6px;">${badgeText}</span>
                    <b>${esc(cm.authorName || 'Faculty')}:</b>
                    <span>${formatCommentText(cm.body || '')}</span>
                  </div>
                  <div style="display:flex;gap:6px;align-items:center;">
                    <span style="font-size:10.5px;font-weight:700;color:${cm.status === 'resolved' ? '#16a34a' : '#64748b'};">${esc(cm.status || 'open')}</span>
                    ${cm.anchor?.slotKey && c.workspaceId ? `<button type="button" class="btn-out tt-appr-comment-thread-btn" data-ws="${esc(c.workspaceId)}" data-class="${esc(cm.anchor.classId || '')}" data-slot="${esc(cm.anchor.slotKey)}" data-cancomment="${c.viewer?.canComment ? '1' : '0'}" style="padding:2px 8px;font-size:11px;">Thread</button>` : ''}
                    ${c.viewer?.canComment && cm.status !== 'resolved' && c.workspaceId ? `<button type="button" class="btn-out tt-appr-comment-resolve-btn" data-ws="${esc(c.workspaceId)}" data-cid="${esc(cm._id)}" style="padding:2px 8px;font-size:11px;">Resolve</button>` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      };

      containerEl.innerHTML = `<div class="tt-appr-list">${list.map(c => {
        const effStr = c.effectiveDateKey ? `Effective: ${c.effectiveDateKey}` : 'No effective date';
        const subAt = c.createdAt ? new Date(c.createdAt).toLocaleString() : '';
        const approvals = Array.isArray(c.approvals) ? c.approvals : [];
        const notified = Array.isArray(c.notified) ? c.notified : [];
        return `
          <div class="tt-appr-card" data-track="${esc(c.trackId)}">
            <div class="tt-appr-card-hd">
              <div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                  <span style="font-family:'DM Mono',monospace;font-weight:700;font-size:12.5px;background:#f1f5f9;color:#1e293b;padding:2px 8px;border-radius:6px;">${esc(c.trackId)}</span>
                  ${statusBadge(c)}
                  <span class="pill pri" style="font-size:11px;">${esc(effStr)}</span>
                </div>
                <div style="font-size:14.5px;font-weight:700;color:var(--td,#1a2e1a);">${esc(c.message || c.workspaceName || 'Timetable Update')}</div>
                <div class="tt-appr-meta">
                  <span>By <b>${esc(c.author?.name || 'Coordinator')}</b></span>
                  ${subAt ? `<span>&bull; ${esc(subAt)}</span>` : ''}
                  ${c.viewer?.isNotifiedOnly ? '<span class="pill" style="font-size:10.5px;">Notified Only (PUB-14)</span>' : ''}
                </div>
              </div>
              <div class="tt-appr-classes">
                ${(c.classNames || []).map(cn => `<span class="pill" style="font-size:11px;">${esc(cn)}</span>`).join('')}
              </div>
            </div>

            ${c.status === 'committed' ? `
              <div class="tt-appr-committed-banner">
                <div>
                  <b>Committed (Rule PUB-22) &mdash; Production stays unchanged until go-live.</b>
                  <div style="font-size:11.5px;margin-top:3px;color:var(--td,#1a2e1a);">
                    View Run (${esc(c.viewRun?.status || 'scheduled')}): <b>${esc(fmtIstDateTime(c.viewRun?.scheduledAt) || 'Next break')}</b>
                    ${Array.isArray(c.viewRun?.perClass) && c.viewRun.perClass.length ? ` &middot; ${esc(c.viewRun.perClass.map(p => `${p.className || 'Class'}: ${p.breakLabel || p.timingSetCode}`).join(', '))}` : ''}
                  </div>
                  <div style="font-size:11.5px;margin-top:2px;color:var(--tmu,#5a7a5a);">
                    Maintenance Window Booking: <b>${c.windowBooking?.status === 'booked' ? 'Booked' : (c.windowBooking?.open ? 'Open (Phase 11)' : esc(c.windowBooking?.status || 'closed'))}</b>
                    ${c.windowBooking?.allowedFrom && c.windowBooking?.allowedUntil ? ` (${esc(fmtIstDateTime(c.windowBooking.allowedFrom))} &ndash; ${esc(fmtIstDateTime(c.windowBooking.allowedUntil))})` : ''}
                  </div>
                </div>
              </div>

              ${(c.windowBooking?.status === 'booked' || c.goLiveAt) ? `
                <div class="tt-appr-countdown-banner" id="tt-countdown-${esc(c.trackId)}" data-golive="${esc(c.goLiveAt || '')}" data-eff="${esc(c.effectiveDateKey || '')}" style="background:linear-gradient(135deg, #f0fdf4 0%, #e8f5e9 100%);border:1px solid #a5d6a7;border-radius:8px;padding:12px 16px;margin:10px 0;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
                  <div>
                    <div style="font-size:13px;font-weight:700;color:#1b5e20;display:flex;align-items:center;gap:6px;">
                      <re-icon icon="clock" size="14"></re-icon>
                      <span class="tt-countdown-text">Countdown to Go-Live &middot; Effective from ${esc(c.effectiveDateKey || '')}</span>
                    </div>
                    <div class="tt-countdown-timer" style="font-family:'DM Mono',monospace;font-size:15px;font-weight:700;color:#0f5132;margin-top:4px;">
                      Calculating remaining time...
                    </div>
                    <div style="font-size:11.5px;color:#2e7d32;margin-top:2px;">
                      Maintenance Window: <b>${esc(fmtIstDateTime(c.goLiveAt))} (IST)</b> &middot; App closes during run (PUB-23)
                    </div>
                  </div>
                  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    ${c.viewer?.canStopWindow && c.activeWindow?.trackId ? `<button type="button" class="btn-pri tt-appr-stop-window-btn" data-track="${esc(c.trackId)}" data-win="${esc(c.activeWindow.trackId)}" style="padding:5px 12px;font-size:11.5px;background:#dc2626;border-color:#b91c1c;">Stop Maintenance</button>` : ''}
                    ${c.viewer?.canCancelWindow && c.activeWindow?.trackId ? `<button type="button" class="btn-out tt-appr-cancel-window-btn" data-track="${esc(c.trackId)}" data-win="${esc(c.activeWindow.trackId)}" style="padding:5px 12px;font-size:11.5px;color:#b45309;border-color:#fcd34d;">Cancel Window</button>` : ''}
                    ${c.viewer?.canRescheduleWindow ? `<button type="button" class="btn-out tt-appr-resched-window-btn" data-track="${esc(c.trackId)}" style="padding:5px 12px;font-size:11.5px;">Reschedule Window</button>` : ''}
                    ${c.viewer?.canWithdraw ? `<button type="button" class="btn-out tt-appr-withdraw-btn" data-track="${esc(c.trackId)}" style="padding:5px 12px;font-size:11.5px;color:#dc2626;border-color:#fca5a5;">Withdraw Push</button>` : ''}
                  </div>
                </div>
              ` : ''}
            ` : ''}

            ${c.needsNewEffectiveDate && ['pending_approval', 'approved'].includes(c.status) ? `
              <div class="tt-appr-late-banner">
                <div>
                  <b>Effective date requires coordinator update (Rule PUB-12):</b>
                  <span>${esc(c.lateApprovalReason || 'Effective date has passed or needs re-verification.')}</span>
                </div>
                ${c.viewer?.canPickNewDate ? `<button type="button" class="btn-pri tt-appr-pick-date-btn" data-track="${esc(c.trackId)}" style="padding:5px 12px;font-size:11.5px;">Pick New Date &amp; Re-check</button>` : ''}
              </div>
            ` : ''}

            <div class="tt-appr-chips-grid">
              ${approvals.length
                ? approvals.map(r => renderChip(c, r)).join('')
                : '<div style="font-size:12px;color:var(--tmu);">No per-department approval rows recorded.</div>'}
            </div>

            ${notified.length ? `
              <div class="tt-appr-notified">
                <b>Combined-section notice only (PUB-14):</b>
                ${notified.map(n => `<span class="pill" style="font-size:11px;">${esc(n.deptName || 'Dept')} (${esc(n.hodName || 'HoD')})</span>`).join('')}
              </div>
            ` : ''}

            ${renderCommentsBlock(c)}

            <div class="tt-appr-actions">
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn-out tt-appr-review-btn" data-track="${esc(c.trackId)}" style="padding:5px 12px;font-size:12px;">Review Diff &amp; Grid</button>
                ${c.viewer?.canComment && c.workspaceId ? `<button type="button" class="btn-out tt-appr-pin-comment-btn" data-track="${esc(c.trackId)}" style="padding:5px 12px;font-size:12px;">Pin Comment to Slot</button>` : ''}
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                ${c.viewer?.canCommit ? `<button type="button" class="btn-pri tt-appr-commit-btn" data-track="${esc(c.trackId)}" style="padding:6px 14px;font-size:12px;font-weight:700;">Commit Push</button>` : ''}
                ${c.viewer?.canBookWindow ? `<button type="button" class="btn-pri tt-appr-book-window-btn" data-track="${esc(c.trackId)}" style="padding:6px 14px;font-size:12px;font-weight:700;background:#15803d;border-color:#15803d;">Book Maintenance Window</button>` : ''}
                ${c.viewer?.canWithdraw ? `<button type="button" class="btn-out tt-appr-withdraw-btn" data-track="${esc(c.trackId)}" style="padding:5px 12px;font-size:12px;color:#dc2626;border-color:#fca5a5;">Withdraw Push</button>` : ''}
              </div>
            </div>
          </div>
        `;
      }).join('')}</div>`;

      const commitMap = new Map(list.map(c => [String(c.trackId), c]));
      const refresh = async () => {
        if (typeof opts.onRefresh === 'function') await opts.onRefresh();
      };

      containerEl.querySelectorAll('.tt-appr-row-approve').forEach(btn => {
        btn.addEventListener('click', async () => {
          const trackId = btn.dataset.track;
          const deptId = btn.dataset.dept;
          const dlg = await openActionDialog({
            eyebrow: 'HOD DEPARTMENT APPROVAL (RULE PUB-4)',
            title: `Approve ${trackId}`,
            message: 'Record your department HoD approval for this push? Live Production will remain untouched until all HoDs approve and the coordinator commits (Rule PUB-22).',
            inputLabel: 'Approval Comment (optional)',
            placeholder: 'e.g. Verified slots and faculty workload.',
            confirmText: 'Approve Row',
            requireInput: false
          });
          if (!dlg.confirmed) return;
          try {
            const res = await this.approveCommit(trackId, { deptId, comment: dlg.value || 'Approved' }, btn);
            if (res.needsNewEffectiveDate) {
              notifyMsg('Approved. Effective date has passed — coordinator notified to pick a new date (Rule PUB-12).', 'warn');
            }
            await refresh();
          } catch (err) {
            // dbToast already shown by approveCommit
          }
        });
      });

      containerEl.querySelectorAll('.tt-appr-row-reject').forEach(btn => {
        btn.addEventListener('click', async () => {
          const trackId = btn.dataset.track;
          const deptId = btn.dataset.dept;
          const dlg = await openActionDialog({
            eyebrow: 'HOD REJECTION (RULE PUB-5)',
            title: `Reject ${trackId}`,
            message: 'Rejecting returns the entire push to Development, unlocks drafts for editing, and ends HoD review shares (Rule PUB-5).',
            inputLabel: 'Reason / Requested Slot Change *',
            placeholder: 'Specify which slot or conflict needs adjustment…',
            confirmText: 'Reject Push',
            danger: true,
            requireInput: true
          });
          if (!dlg.confirmed) return;
          try {
            const runReject = async () => {
              await this.rejectCommit(trackId, dlg.value, { deptId });
              await refresh();
            };
            if (typeof withBtn === 'function') {
              await withBtn(btn, { busy: 'Rejecting…', done: 'Rejected' }, runReject);
            } else {
              await runReject();
            }
          } catch (err) {
            if (typeof dbToast === 'function') dbToast('Couldn’t reject the push. Please try again.', 'error');
          }
        });
      });

      containerEl.querySelectorAll('.tt-appr-commit-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const trackId = btn.dataset.track;
          const c = commitMap.get(String(trackId));
          const effHint = c?.effectiveDateKey ? ` before effective date ${c.effectiveDateKey}` : '';
          const dlg = await openActionDialog({
            eyebrow: 'COORDINATOR COMMIT (RULE PUB-22)',
            title: `Commit ${trackId}?`,
            message: `Every required HoD has approved. Committing schedules the Phase 10 view run at each class's next break and opens maintenance window booking${effHint}. Live Production remains unchanged until go-live.`,
            confirmText: 'Commit Push',
            requireInput: false
          });
          if (!dlg.confirmed) return;
          try {
            const runCommit = async () => {
              await this.commitPush(trackId);
              await refresh();
            };
            if (typeof withBtn === 'function') {
              await withBtn(btn, { busy: 'Committing…', done: 'Committed' }, runCommit);
            } else {
              btn.disabled = true;
              await runCommit();
            }
          } catch (err) {
            if (typeof dbToast === 'function') dbToast('Couldn’t commit the push. Please try again.', 'error');
          }
        });
      });

      containerEl.querySelectorAll('.tt-appr-withdraw-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const trackId = btn.dataset.track;
          const dlg = await openActionDialog({
            eyebrow: 'WITHDRAW PUSH (RULE PUB-13)',
            title: `Withdraw ${trackId}?`,
            message: 'Withdraw this push back to Development? Drafts will unlock for editing and pending HoD approval shares will end.',
            confirmText: 'Withdraw Push',
            danger: true
          });
          if (!dlg.confirmed) return;
          try {
            const runWithdraw = async () => {
              await this.withdrawCommit(trackId);
              await refresh();
            };
            if (typeof withBtn === 'function') {
              await withBtn(btn, { busy: 'Withdrawing…', done: 'Withdrawn' }, runWithdraw);
            } else {
              await runWithdraw();
            }
          } catch (err) {
            if (typeof dbToast === 'function') dbToast('Couldn’t withdraw the push. Please try again.', 'error');
          }
        });
      });

      containerEl.querySelectorAll('.tt-appr-pick-date-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const c = commitMap.get(String(btn.dataset.track));
          if (c) await this.openPickNewEffectiveDateModal(c, refresh);
        });
      });

      containerEl.querySelectorAll('.tt-appr-pin-comment-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const c = commitMap.get(String(btn.dataset.track));
          if (c) await this.openPinSlotCommentModal(c, refresh);
        });
      });

      containerEl.querySelectorAll('.tt-appr-comment-thread-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          if (window.TimetableShare && typeof window.TimetableShare.openComments === 'function') {
            window.TimetableShare.openComments({
              workspaceId: btn.dataset.ws,
              draftId: btn.dataset.ws,
              classId: btn.dataset.class || '',
              slotKey: btn.dataset.slot || '',
              canComment: btn.dataset.cancomment === '1'
            });
          }
        });
      });

        containerEl.querySelectorAll('.tt-appr-comment-resolve-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          try {
            const runResolve = async () => {
              await this.resolveSlotComment(btn.dataset.ws, btn.dataset.cid);
              await refresh();
            };
            if (typeof withBtn === 'function') {
              await withBtn(btn, { busy: 'Resolving…', done: 'Resolved' }, runResolve);
            } else {
              await runResolve();
            }
          } catch (err) {
            if (typeof dbToast === 'function') dbToast('Couldn’t resolve the comment thread. Please try again.', 'error');
          }
        });
      });

      containerEl.querySelectorAll('.tt-appr-review-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const trackId = btn.dataset.track;
          document.getElementById('tt-commit-review-modal')?.remove();
          const modalBg = document.createElement('div');
          modalBg.id = 'tt-commit-review-modal';
          modalBg.className = 'modal-bg open';
          modalBg.style.zIndex = '10500';
          modalBg.innerHTML = `
            <div class="modal modal-lg" style="max-width:920px;width:95%;max-height:90vh;display:flex;flex-direction:column;">
              <div class="modal-hd">
                <div>
                  <span class="modal-eyebrow">COMMIT REVIEW CONSOLE</span>
                  <h2 class="modal-title">${esc(trackId)}</h2>
                </div>
                <button type="button" class="modal-close" id="tt-crm-close" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>
              </div>
              <div class="modal-body" id="tt-crm-body" style="padding:18px 22px;overflow-y:auto;flex:1;"></div>
            </div>
          `;
          document.body.appendChild(modalBg);
          const closeModal = () => modalBg.remove();
          modalBg.addEventListener('modal:before-close', (e) => { e.preventDefault(); closeModal(); });
          modalBg.querySelector('#tt-crm-close').addEventListener('click', closeModal);
          modalBg.addEventListener('click', e => { if (e.target === modalBg) closeModal(); });
          this.renderReviewConsole(modalBg.querySelector('#tt-crm-body'), trackId, { onUpdated: async () => { closeModal(); await refresh(); } });
        });
      });

      containerEl.querySelectorAll('.tt-appr-book-window-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const c = commitMap.get(String(btn.dataset.track));
          if (c) await this.openBookMaintenanceWindowModal(c, refresh);
        });
      });

      containerEl.querySelectorAll('.tt-appr-resched-window-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const c = commitMap.get(String(btn.dataset.track));
          if (c) await this.openRescheduleMaintenanceWindowModal(c, refresh);
        });
      });

      containerEl.querySelectorAll('.tt-appr-stop-window-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const winId = btn.dataset.win;
          if (!winId) return;
          const dlg = await openActionDialog({
            eyebrow: 'STOP ACTIVE MAINTENANCE',
            title: `Stop ${winId}?`,
            message: 'This immediately ends the running timetable maintenance window, brings Muster back online for all users, and unlocks booking so you can pick another time.',
            inputLabel: 'Reason (optional)',
            placeholder: 'e.g. Go-live cancelled or postponed',
            defaultValue: 'Stopped early by coordinator',
            confirmText: 'Stop Maintenance',
            danger: true
          });
          if (!dlg.confirmed) return;
          try {
            const runStop = async () => {
              await this.stopMaintenanceWindow(winId, dlg.value || 'Stopped early by coordinator');
              await refresh();
            };
            if (typeof withBtn === 'function') {
              await withBtn(btn, { busy: 'Stopping…', done: 'Stopped' }, runStop);
            } else {
              await runStop();
            }
          } catch (err) {
            if (typeof dbToast === 'function') dbToast(err.message || 'Couldn’t stop the maintenance window.', 'error');
          }
        });
      });

      containerEl.querySelectorAll('.tt-appr-cancel-window-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const winId = btn.dataset.win;
          if (!winId) return;
          const dlg = await openActionDialog({
            eyebrow: 'CANCEL SCHEDULED WINDOW',
            title: `Cancel ${winId}?`,
            message: 'Cancels the booked maintenance window before it starts. The commit remains ready so you can book a new window later.',
            confirmText: 'Cancel Window',
            danger: true
          });
          if (!dlg.confirmed) return;
          try {
            const runCancel = async () => {
              await this.cancelMaintenanceWindow(winId, 'Cancelled by coordinator');
              await refresh();
            };
            if (typeof withBtn === 'function') {
              await withBtn(btn, { busy: 'Cancelling…', done: 'Cancelled' }, runCancel);
            } else {
              await runCancel();
            }
          } catch (err) {
            if (typeof dbToast === 'function') dbToast(err.message || 'Couldn’t cancel the maintenance window.', 'error');
          }
        });
      });

      // Live Countdown timer ticker (PUB-13 / FEAT-10)
      const updateCountdowns = () => {
        const banners = containerEl.querySelectorAll('.tt-appr-countdown-banner');
        if (!banners.length) return;
        const now = Date.now();
        banners.forEach(banner => {
          const timerEl = banner.querySelector('.tt-countdown-timer');
          if (!timerEl) return;
          const targetIso = banner.dataset.golive || banner.dataset.eff;
          if (!targetIso) {
            timerEl.textContent = 'Scheduled';
            return;
          }
          const targetMs = new Date(targetIso).getTime();
          const diffMs = targetMs - now;
          if (diffMs <= 0) {
            timerEl.textContent = 'Window active / go-live in progress (PUB-23)';
            timerEl.style.color = '#dc2626';
            return;
          }
          const totalSec = Math.floor(diffMs / 1000);
          const days = Math.floor(totalSec / 86400);
          const hrs = Math.floor((totalSec % 86400) / 3600);
          const mins = Math.floor((totalSec % 3600) / 60);
          const secs = totalSec % 60;
          timerEl.textContent = `${days}d ${String(hrs).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s remaining`;
        });
      };
      updateCountdowns();
      if (containerEl._ttCountdownInterval) clearInterval(containerEl._ttCountdownInterval);
      containerEl._ttCountdownInterval = setInterval(updateCountdowns, 1000);
    },

    /**
     * Render HOD Approval & Review Console inside a container element
     */
    async renderReviewConsole(containerEl, commitTrackId, opts = {}) {
      if (!containerEl) return;
      containerEl.innerHTML = `
        <div style="padding:30px;text-align:center;color:#64748b;">
          <div style="width:24px;height:24px;border:3px solid #cbd5e1;border-top-color:#1b5e20;border-radius:50%;animation:spin 1s linear infinite;margin:0 auto 10px auto;"></div>
          <span>Loading commit review data for ${esc(commitTrackId)}...</span>
        </div>
      `;

      try {
        const res = await fetch(`/api/timetable/commits/${encodeURIComponent(commitTrackId)}`, {
          headers: getAuthHeaders()
        });
        const data = await res.json();
        if (!res.ok) throw makeApiError(data, res.status, 'Failed to load commit');

        const commit = data.commit || data;
        const classes = data.classes || commit.classes || [];
        const viewer = data.viewer || commit.viewer || {};
        const approvals = Array.isArray(commit.approvals) ? commit.approvals : [];
        const authorName = commit.author?.name || 'Timetable Coordinator';
        const msg = commit.message || 'No description provided';
        const dateStr = commit.createdAt ? new Date(commit.createdAt).toLocaleString() : '';

        containerEl.innerHTML = `
          <div class="tt-approvals-console" style="display:flex;flex-direction:column;gap:16px;">
            <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:18px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:12px;">
                <div>
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <span style="font-family:monospace;font-weight:700;font-size:14px;background:#f1f5f9;color:#334155;padding:3px 8px;border-radius:6px;">${esc(commit.trackId)}</span>
                    <span style="background:${commit.status === 'pending_approval' ? '#fef3c7' : '#dcfce7'};color:${commit.status === 'pending_approval' ? '#92400e' : '#166534'};padding:3px 10px;border-radius:12px;font-size:11.5px;font-weight:700;text-transform:capitalize;">
                      ${esc(String(commit.status || '').replace(/_/g, ' '))}
                    </span>
                    ${commit.effectiveDateKey ? `<span class="pill pri">Effective ${esc(commit.effectiveDateKey)}</span>` : ''}
                  </div>
                  <h2 style="margin:10px 0 4px 0;font-size:17px;font-weight:700;color:#0f172a;">${esc(msg)}</h2>
                  <div style="font-size:12.5px;color:#64748b;">
                    Submitted by <b>${esc(authorName)}</b> &bull; ${esc(dateStr)}
                  </div>
                </div>
              </div>

              <div class="tt-appr-chips-grid" style="margin-top:14px;">
                ${approvals.map(r => `
                  <div class="tt-appr-chip tt-appr-chip--${esc(r.status || 'pending')}">
                    <div class="tt-appr-chip-hd">
                      <span class="tt-appr-chip-dept">${esc(r.deptName || 'Department')}</span>
                      <span style="font-size:11px;font-weight:700;text-transform:capitalize;">${esc(r.status || 'pending')}</span>
                    </div>
                    <div class="tt-appr-chip-rem">${Number(r.reminderCount || 0)} reminders sent</div>
                  </div>
                `).join('')}
              </div>

              <div style="margin-top:14px;padding-top:12px;border-top:1px solid #f1f5f9;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span style="font-size:12px;font-weight:600;color:#475569;">Affected Class Sections:</span>
                ${(commit.classNames || []).map(cn => `
                  <span style="background:#e0f2fe;color:#0369a1;padding:3px 10px;border-radius:6px;font-size:12px;font-weight:600;">${esc(cn)}</span>
                `).join('')}
              </div>
            </div>

            <div id="tt-review-diff-container">
              ${classes.map(c => `
                <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:12px;">
                  <h3 style="margin:0 0 8px 0;font-size:15px;color:#1e293b;font-weight:600;">${esc(c.className || 'Class Section')}</h3>
                  <div style="font-size:12px;color:#64748b;">Changed slots: ${Array.isArray(c.changedSlots) ? c.changedSlots.length : 0} &bull; Total slots: ${Array.isArray(c.grid) ? c.grid.length : 0}</div>
                </div>
              `).join('')}
            </div>

            <div class="tt-appr-actions">
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                ${viewer.canComment && commit.workspaceId ? `<button id="tt-review-pin-comment" type="button" class="btn-out" style="padding:7px 14px;font-size:12.5px;">Pin Comment to Slot</button>` : ''}
                ${viewer.canPickNewDate ? `<button id="tt-review-pick-date" type="button" class="btn-pri" style="padding:7px 14px;font-size:12.5px;">Pick New Date &amp; Re-check</button>` : ''}
                ${viewer.canWithdraw ? `<button id="tt-review-withdraw" type="button" class="btn-out" style="padding:7px 14px;font-size:12.5px;color:#dc2626;border-color:#fca5a5;">Withdraw Push</button>` : ''}
              </div>
              <div style="display:flex;gap:10px;flex-wrap:wrap;">
                ${viewer.canCommit ? `<button id="tt-review-commit" type="button" class="btn-pri" style="padding:8px 20px;font-size:12.5px;font-weight:700;">Commit Push (PUB-22)</button>` : ''}
                ${viewer.canApproveOwnRow ? `
                  <button id="tt-review-reject" type="button" class="btn-out" style="padding:8px 16px;font-size:12.5px;font-weight:600;color:#991b1b;border-color:#fca5a5;">Reject Push</button>
                  <button id="tt-review-approve" type="button" class="btn-pri" style="padding:8px 20px;font-size:12.5px;font-weight:700;">Approve Department Row</button>
                ` : (!viewer.canCommit ? '<span style="font-size:12px;color:#64748b;">Approve/Reject appears only on an approving HoD’s pending row.</span>' : '')}
              </div>
            </div>
          </div>
        `;

        const doneCallback = async () => {
          if (typeof opts.onUpdated === 'function') await opts.onUpdated();
          else if (window.location) window.location.reload();
        };

        const reviewRejectBtn = containerEl.querySelector('#tt-review-reject');
        reviewRejectBtn?.addEventListener('click', async () => {
          const dlg = await openActionDialog({
            eyebrow: 'REJECT PUSH (RULE PUB-5)',
            title: `Reject ${commitTrackId}`,
            inputLabel: 'Rejection Reason *',
            placeholder: 'Specify required changes…',
            confirmText: 'Reject Push',
            danger: true,
            requireInput: true
          });
          if (!dlg.confirmed) return;
          try {
            const runReject = async () => {
              await TimetableApprovals.rejectCommit(commitTrackId, dlg.value);
              await doneCallback();
            };
            if (typeof withBtn === 'function') {
              await withBtn(reviewRejectBtn, { busy: 'Rejecting…', done: 'Rejected' }, runReject);
            } else {
              await runReject();
            }
          } catch (e) {
            if (typeof dbToast === 'function') dbToast('Couldn’t reject the push. Please try again.', 'error');
          }
        });

        const reviewApproveBtn = containerEl.querySelector('#tt-review-approve');
        reviewApproveBtn?.addEventListener('click', async () => {
          const dlg = await openActionDialog({
            eyebrow: 'APPROVE DEPARTMENT ROW (RULE PUB-4)',
            title: `Approve ${commitTrackId}`,
            message: 'Record your department approval? Production stays unchanged until all HoDs approve and the coordinator commits.',
            inputLabel: 'Comment (optional)',
            confirmText: 'Approve'
          });
          if (!dlg.confirmed) return;
          try {
            await TimetableApprovals.approveCommit(commitTrackId, { comment: dlg.value || 'Approved' }, reviewApproveBtn);
            await doneCallback();
          } catch (e) {
            // dbToast already shown by approveCommit
          }
        });

        const reviewCommitBtn = containerEl.querySelector('#tt-review-commit');
        reviewCommitBtn?.addEventListener('click', async () => {
          const dlg = await openActionDialog({
            eyebrow: 'COORDINATOR COMMIT (RULE PUB-22)',
            title: `Commit ${commitTrackId}?`,
            message: 'Schedules Phase 10 view run at each class break and opens maintenance window booking. Live Production stays unchanged.',
            confirmText: 'Commit Push'
          });
          if (!dlg.confirmed) return;
          try {
            const runCommit = async () => {
              await TimetableApprovals.commitPush(commitTrackId);
              await doneCallback();
            };
            if (typeof withBtn === 'function') {
              await withBtn(reviewCommitBtn, { busy: 'Committing…', done: 'Committed' }, runCommit);
            } else {
              reviewCommitBtn.disabled = true;
              await runCommit();
            }
          } catch (e) {
            if (typeof dbToast === 'function') dbToast('Couldn’t commit the push. Please try again.', 'error');
          }
        });

        const reviewWithdrawBtn = containerEl.querySelector('#tt-review-withdraw');
        reviewWithdrawBtn?.addEventListener('click', async () => {
          const dlg = await openActionDialog({
            eyebrow: 'WITHDRAW PUSH (RULE PUB-13)',
            title: `Withdraw ${commitTrackId}?`,
            confirmText: 'Withdraw Push',
            danger: true
          });
          if (!dlg.confirmed) return;
          try {
            const runWithdraw = async () => {
              await TimetableApprovals.withdrawCommit(commitTrackId);
              await doneCallback();
            };
            if (typeof withBtn === 'function') {
              await withBtn(reviewWithdrawBtn, { busy: 'Withdrawing…', done: 'Withdrawn' }, runWithdraw);
            } else {
              await runWithdraw();
            }
          } catch (e) {
            if (typeof dbToast === 'function') dbToast('Couldn’t withdraw the push. Please try again.', 'error');
          }
        });

        containerEl.querySelector('#tt-review-pick-date')?.addEventListener('click', async () => {
          await TimetableApprovals.openPickNewEffectiveDateModal(commit, doneCallback);
        });

        containerEl.querySelector('#tt-review-pin-comment')?.addEventListener('click', async () => {
          await TimetableApprovals.openPinSlotCommentModal(commit, doneCallback);
        });
      } catch (err) {
        containerEl.innerHTML = `
          <div style="padding:24px;background:#fee2e2;border:1px solid #fca5a5;border-radius:8px;color:#991b1b;">
            <b>Error loading review console:</b> ${esc(err.message)}
          </div>
        `;
      }
    },

    /**
     * Phase 8.1 & 8.3: Mount calendar-aware Effective Date picker, combined sibling indicator,
     * and live 9-check preview inside any Submit dialog container.
     */
    async mountSubmitControls(containerEl, opts = {}) {
      if (!containerEl) return null;
      const workspaceId = opts.workspaceId || '';
      const draftsList = Array.isArray(opts.drafts) ? opts.drafts : [];
      const hasDraftList = draftsList.length > 0;
      const showNoteField = Boolean(opts.withNoteField);
      let classIds = hasDraftList
        ? draftsList.map(d => String(d.classId)).filter(Boolean)
        : (Array.isArray(opts.classIds) ? opts.classIds.map(String).filter(Boolean) : []);
      let pickedIds = new Set(classIds);

      const validator = window.TTEffectiveDate || null;
      let calendarData = null;
      let selectedDate = opts.initialDate || '';
      let previewData = null;
      let fixResult = null;
      let fixBusy = false;
      let calOpen = false;
      let viewMonth = null;
      let openCheckKey = null;
      let previewReqSeq = 0;

      const chevSvg = '<svg class="tt-pub-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>';

      const isProjectDevEnv = () => Boolean(
        (calendarData && (calendarData.allowAnyDate === true || Number(calendarData.minLeadDays) === 0)) ||
        (window._publicSettings && window._publicSettings.isDev) ||
        (window._pubSettings && window._pubSettings.isDev) ||
        (window.Guard && window.Guard.publicSettings && window.Guard.publicSettings.isDev)
      );
      const isAnyDateDev = () => isProjectDevEnv();
      const getEffectiveLeadDays = () => {
        if (calendarData && Number.isFinite(Number(calendarData.minLeadDays))) {
          return Number(calendarData.minLeadDays);
        }
        return isProjectDevEnv() ? 0 : 7;
      };

      const toIso = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      const parseKey = key => {
        const parts = String(key || '').split('-').map(Number);
        if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
        return new Date(parts[0], parts[1] - 1, parts[2]);
      };
      const addDays = (dt, n) => {
        const next = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + n);
        return next;
      };
      const fmtKey = key => {
        const dt = parseKey(key);
        if (!dt) return key || '';
        return dt.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
      };

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      function isDateKeyValid(key) {
        if (!key) return { ok: false, reason: 'Choose a working date' };
        if (isAnyDateDev()) {
          const dt = parseKey(key);
          if (!dt) return { ok: false, reason: 'Invalid date' };
          return { ok: true, reason: '', dayType: calendarData?.days?.[key]?.dayType || 'working' };
        }
        const info = calendarData?.days?.[key] || null;
        if (info) return { ok: Boolean(info.ok), reason: info.reason || '', dayType: info.dayType || '' };
        if (validator) {
          return validator.validateEffectiveDate(key, new Date(), opts.calendarRows || [], {
            classYears: opts.classYears || [],
            minLeadDays: getEffectiveLeadDays()
          });
        }
        const dt = parseKey(key);
        if (!dt || dt < today || dt.getDay() === 0) return { ok: false, reason: 'Unavailable date' };
        return { ok: true, reason: '' };
      }

      function computeQuickDates() {
        const allowAny = isAnyDateDev();
        const lead = getEffectiveLeadDays();
        let tomDt = addDays(today, Math.max(1, lead));
        if (!allowAny) {
          while (tomDt.getDay() === 0) tomDt = addDays(tomDt, 1);
        }
        let tomKey = toIso(tomDt);
        let tomIsTomorrow = tomKey === toIso(addDays(today, 1)) || (!allowAny && addDays(today, 1).getDay() === 0 && tomKey === toIso(addDays(today, 2)));
        if (!isDateKeyValid(tomKey).ok && calendarData?.earliestDateKey) {
          tomKey = calendarData.earliestDateKey;
          const tomorrowIso = toIso(addDays(today, 1));
          tomIsTomorrow = tomKey === tomorrowIso;
        }
        let nextMon = addDays(today, 7);
        while (nextMon.getDay() !== 1) nextMon = addDays(nextMon, 1);
        if (lead > 0) {
          const minDt = addDays(today, lead);
          while (nextMon < minDt) nextMon = addDays(nextMon, 7);
        }
        let wkKey = toIso(nextMon);
        for (let i = 0; i < 14; i++) {
          const candidate = toIso(addDays(nextMon, i));
          if (isDateKeyValid(candidate).ok) {
            wkKey = candidate;
            break;
          }
        }
        return {
          tomKey,
          tomLabel: tomIsTomorrow ? 'Tomorrow' : 'Earliest date',
          wkKey
        };
      }

      containerEl.innerHTML = `
        <div class="tt-pub-bd">
          <div>
            ${hasDraftList ? `
              <section class="tt-pub-sec">
                <div class="tt-pub-sh">
                  <h3>Drafts to submit</h3>
                  <span><small id="tt-pub-count"></small><button type="button" class="tt-pub-link" id="tt-pub-all"></button></span>
                </div>
                <div class="tt-pub-drafts" id="tt-pub-drafts"></div>
                <div id="tt-combined-siblings-note" class="tt-pub-comb" hidden></div>
              </section>
            ` : `
              <div id="tt-combined-siblings-note" class="tt-pub-comb" hidden></div>
            `}
            <section class="tt-pub-sec">
              <div class="tt-pub-sh">
                <h3>Effective from</h3>
                <small id="tt-effective-date-hint">${isProjectDevEnv() ? 'Working days only' : 'Working days only'}</small>
              </div>
              <input type="hidden" id="prod-effective-date" value="${esc(selectedDate)}">
              <div class="tt-pub-pills">
                <button type="button" class="tt-pub-pill" data-k="tom">Tomorrow</button>
                <button type="button" class="tt-pub-pill" data-k="wk">Next week</button>
                <button type="button" class="tt-pub-pill" data-k="pick">Pick a date</button>
              </div>
              <p class="tt-pub-eff" id="tt-effective-date-status">Checking available dates…</p>
              <div class="tt-pub-cal" id="tt-effective-cal-wrap" hidden>
                <div class="tt-pub-cm">
                  <button type="button" id="tt-cal-prev" aria-label="Previous month">&lsaquo;</button>
                  <span id="tt-cal-mlabel"></span>
                  <button type="button" id="tt-cal-next" aria-label="Next month">&rsaquo;</button>
                </div>
                <div class="tt-pub-days" id="tt-cal-days"></div>
              </div>
            </section>
            ${showNoteField ? `
              <section class="tt-pub-sec tt-pub-fld">
                <label for="tt-push-message">Note for the HoD <em>(optional)</em></label>
                <input type="text" id="tt-push-message" maxlength="200" placeholder="e.g. Sem III &amp; IV balanced timetable ready for approval">
              </section>
            ` : ''}
            <div id="tt-push-err" class="tt-pub-err" role="alert"></div>
          </div>
          <aside class="tt-pub-rd" aria-label="Readiness checks" id="tt-submit-checks-slot">
            <div class="tt-pub-rd-loading">Running readiness checks…</div>
          </aside>
        </div>
      `;

      const hiddenDateInput = containerEl.querySelector('#prod-effective-date');
      const hintEl = containerEl.querySelector('#tt-effective-date-hint');
      const statusEl = containerEl.querySelector('#tt-effective-date-status');
      const calEl = containerEl.querySelector('#tt-effective-cal-wrap');
      const daysGridEl = containerEl.querySelector('#tt-cal-days');
      const mlabelEl = containerEl.querySelector('#tt-cal-mlabel');
      const prevBtn = containerEl.querySelector('#tt-cal-prev');
      const nextBtn = containerEl.querySelector('#tt-cal-next');
      const combNoteEl = containerEl.querySelector('#tt-combined-siblings-note');
      const checksSlotEl = containerEl.querySelector('#tt-submit-checks-slot');
      const draftsWrapEl = containerEl.querySelector('#tt-pub-drafts');
      const countEl = containerEl.querySelector('#tt-pub-count');
      const allBtnEl = containerEl.querySelector('#tt-pub-all');

      function renderDraftsList() {
        if (!hasDraftList || !draftsWrapEl) return;
        draftsWrapEl.innerHTML = draftsList.map(d => {
          const cid = String(d.classId);
          const checked = pickedIds.has(cid) ? 'checked' : '';
          return `
            <label class="tt-pub-dr">
              <input class="tt-pub-cb" type="checkbox" value="${esc(cid)}" ${checked}>
              <span><b>${esc(d.className || cid)}</b><small>${esc(d.trackId || 'Main draft')}</small></span>
              <span class="tt-pub-to">TR-PTT pending</span>
            </label>
          `;
        }).join('');
        syncDraftCount();
      }

      function syncDraftCount() {
        if (!hasDraftList) return;
        const n = pickedIds.size;
        if (countEl) countEl.textContent = `${n} of ${draftsList.length} selected`;
        if (allBtnEl) allBtnEl.textContent = n === draftsList.length ? 'Clear all' : 'Select all';
      }

      if (draftsWrapEl) {
        draftsWrapEl.addEventListener('change', async e => {
          const cb = e.target;
          if (!cb || !cb.matches('.tt-pub-cb')) return;
          if (cb.checked) pickedIds.add(cb.value);
          else pickedIds.delete(cb.value);
          classIds = [...pickedIds];
          syncDraftCount();
          if (classIds.length === 0) {
            renderEmptyDraftChecks();
            notifyChange();
            return;
          }
          await loadCalendarData();
          renderDateControls();
          await loadPreviewChecks();
        });
      }
      if (allBtnEl) {
        allBtnEl.addEventListener('click', async () => {
          if (pickedIds.size === draftsList.length) {
            pickedIds = new Set();
          } else {
            pickedIds = new Set(draftsList.map(d => String(d.classId)));
          }
          classIds = [...pickedIds];
          renderDraftsList();
          if (classIds.length === 0) {
            renderEmptyDraftChecks();
            notifyChange();
            return;
          }
          await loadCalendarData();
          renderDateControls();
          await loadPreviewChecks();
        });
      }

      async function loadCalendarData() {
        if (opts.calendarData) {
          calendarData = opts.calendarData;
        } else if (workspaceId && classIds.length > 0) {
          try {
            const url = `/api/timetable/workspaces/${encodeURIComponent(workspaceId)}/calendar-dates?classIds=${encodeURIComponent(classIds.join(','))}&days=35`;
            const res = await fetch(url, { headers: getAuthHeaders() });
            if (res.ok) calendarData = await res.json();
          } catch (_) {}
        }
        if (!calendarData && validator) {
          const minLeadDays = getEffectiveLeadDays();
          const allowAnyDate = isAnyDateDev();
          const daysMap = validator.buildCalendarDateMap(new Date(), 35, opts.calendarRows || [], { classYears: opts.classYears || [], minLeadDays, allowAnyDate });
          calendarData = {
            minLeadDays,
            allowAnyDate,
            earliestDateKey: validator.earliestEffectiveDateKey(new Date(), opts.calendarRows || [], { classYears: opts.classYears || [], minLeadDays, allowAnyDate }),
            addedCombinedClasses: [],
            days: daysMap
          };
        }
        if (hintEl) {
          const lead = getEffectiveLeadDays();
          hintEl.textContent = isAnyDateDev()
            ? 'Any date allowed (dev env)'
            : (lead === 0 ? 'Working days only' : `Working days (${lead}+ days ahead)`);
        }
        if (calendarData && combNoteEl) {
          if (Array.isArray(calendarData.addedCombinedClasses) && calendarData.addedCombinedClasses.length) {
            const names = calendarData.addedCombinedClasses.map(x => esc(x.className || x.classId)).join(', ');
            combNoteEl.hidden = false;
            combNoteEl.innerHTML = `<b>Combined classes:</b> Linked section(s) included automatically: <b>${names}</b>`;
          } else {
            combNoteEl.hidden = true;
          }
        }
        if (!selectedDate || !isDateKeyValid(selectedDate).ok) {
          selectedDate = (calendarData && calendarData.earliestDateKey) || computeQuickDates().tomKey;
        }
        if (!viewMonth) {
          const selDt = parseKey(selectedDate) || today;
          viewMonth = new Date(selDt.getFullYear(), selDt.getMonth(), 1);
        }
      }

      function renderDateControls() {
        if (hiddenDateInput) hiddenDateInput.value = selectedDate || '';
        const qd = computeQuickDates();
        const tomPill = containerEl.querySelector('.tt-pub-pill[data-k="tom"]');
        if (tomPill) tomPill.textContent = qd.tomLabel;

        containerEl.querySelectorAll('.tt-pub-pill').forEach(p => {
          const k = p.dataset.k;
          const active = k === 'pick'
            ? calOpen
            : (!calOpen && selectedDate === (k === 'tom' ? qd.tomKey : qd.wkKey));
          p.classList.toggle('on', active);
        });

        const v = isDateKeyValid(selectedDate);
        if (statusEl) {
          statusEl.classList.toggle('is-bad', !v.ok);
          if (v.ok && selectedDate) {
            statusEl.innerHTML = `Effective from <b>${esc(fmtKey(selectedDate))}</b>`;
          } else {
            statusEl.innerHTML = `Effective date unavailable: <b>${esc(v.reason || 'Please select a working day')}</b>`;
          }
        }

        if (calEl) calEl.hidden = !calOpen;
        if (!calOpen || !daysGridEl) return;

        const y = viewMonth.getFullYear();
        const m = viewMonth.getMonth();
        const daysInMonth = new Date(y, m + 1, 0).getDate();
        const leadBlanks = (new Date(y, m, 1).getDay() + 6) % 7;
        const headers = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<span>${d}</span>`).join('');
        let html = headers + '<i></i>'.repeat(leadBlanks);

        for (let d = 1; d <= daysInMonth; d++) {
          const dt = new Date(y, m, d);
          const key = toIso(dt);
          const check = isDateKeyValid(key);
          const isSel = key === selectedDate;
          const isTd = dt.getTime() === today.getTime();
          const tip = check.ok ? `Select ${fmtKey(key)}` : (check.reason || 'Unavailable');
          html += `<button type="button" data-date="${esc(key)}" class="${isSel ? 'sel' : ''} ${isTd ? 'td' : ''}" title="${esc(tip)}" ${check.ok ? '' : 'disabled aria-disabled="true"'}>${d}</button>`;
        }
        daysGridEl.innerHTML = html;
        if (mlabelEl) {
          mlabelEl.textContent = viewMonth.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
        }
        if (prevBtn) {
          prevBtn.disabled = !isAnyDateDev() && viewMonth <= new Date(today.getFullYear(), today.getMonth(), 1);
        }
      }

      containerEl.querySelectorAll('.tt-pub-pill').forEach(pill => {
        pill.addEventListener('click', () => {
          const k = pill.dataset.k;
          const qd = computeQuickDates();
          if (k === 'pick') {
            calOpen = !calOpen;
          } else {
            calOpen = false;
            selectedDate = k === 'tom' ? qd.tomKey : qd.wkKey;
          }
          const selDt = parseKey(selectedDate) || today;
          viewMonth = new Date(selDt.getFullYear(), selDt.getMonth(), 1);
          renderDateControls();
          loadPreviewChecks();
        });
      });

      if (daysGridEl) {
        daysGridEl.addEventListener('click', e => {
          const btn = e.target.closest('button[data-date]');
          if (!btn || btn.disabled) return;
          selectedDate = btn.dataset.date || selectedDate;
          renderDateControls();
          loadPreviewChecks();
        });
      }
      if (prevBtn) {
        prevBtn.addEventListener('click', () => {
          viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1);
          renderDateControls();
        });
      }
      if (nextBtn) {
        nextBtn.addEventListener('click', () => {
          viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1);
          renderDateControls();
        });
      }

      function buildClashFixMap() {
        const resolutions = Array.isArray(fixResult?.resolutions) ? fixResult.resolutions : [];
        const clashes = Array.isArray(previewData?.clashes) ? previewData.clashes : [];
        const byKind = { faculty: [], room: [] };
        for (const c of clashes) {
          const kind = String(c.kind || c.type || '').toLowerCase();
          const isTeacher = kind === 'faculty' || kind === 'teacher';
          const isRoom = kind === 'room' || kind === 'hall';
          const pNum = Number(c.period || c.periodA || 0);
          const match = resolutions.find(r => r?.clash?.key && c.key && r.clash.key === c.key)
            || resolutions.find(r => {
              const rc = r?.clash;
              if (!rc) return false;
              if (rc.day !== c.day || Number(rc.periodA || rc.period) !== pNum) return false;
              if (isTeacher) return Boolean(c.teacherName && rc.teacherName && rc.teacherName === c.teacherName);
              if (isRoom) {
                const rn = c.roomName || c.hallName;
                const rcn = rc.hallName || rc.roomName;
                return Boolean(rn && rcn && rcn === rn);
              }
              return false;
            }) || null;
          if (match) {
            if (isTeacher) byKind.faculty.push(match);
            if (isRoom) byKind.room.push(match);
          }
        }
        return byKind;
      }

      async function runWorkspaceClashFixTester(previewOnly) {
        if (!workspaceId || fixBusy || !classIds.length) return;
        fixBusy = true;
        renderChecks();
        try {
          const res = await fetch(`/api/timetable/workspaces/${encodeURIComponent(workspaceId)}/test-fix-clashes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
            body: JSON.stringify({ classIds, previewOnly })
          });
          const payload = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(payload?.error || payload?.message || 'Clash Fix Tester failed');
          fixResult = payload?.data || payload;
          if (!previewOnly && fixResult && fixResult.resolvedCount > 0) {
            if (typeof window.dbToast === 'function') {
              window.dbToast(`Applied ${fixResult.resolvedCount} clash fix(es). Re-checking readiness…`, 'success');
            }
            await loadPreviewChecks();
            return;
          }
        } catch (err) {
          fixResult = { error: err.message || 'Clash Fix Tester failed' };
        } finally {
          fixBusy = false;
          renderChecks();
        }
      }

      function renderEmptyDraftChecks() {
        if (!checksSlotEl) return;
        checksSlotEl.innerHTML = `
          <div class="tt-pub-rh">
            <div class="tt-pub-rt"><h3>Readiness checks</h3><span class="tt-pub-badge">0 selected</span></div>
            <p style="margin-top:8px;">Select one or more drafts on the left to run readiness checks.</p>
          </div>
        `;
      }

      const CHECK_DISPLAY_LABELS = {
        periodCount: 'Period coverage',
        teacherClash: 'Teacher clashes',
        hallClash: 'Hall clashes',
        workload: 'Staff workload',
        staffing: 'Staffing',
        doublesAndLabs: 'Doubles and labs',
        combinedClasses: 'Combined classes',
        completeness: 'Completeness',
        effectiveDate: 'Effective date'
      };

      function formatFindingRow(f, fallbackTag, fixItem) {
        const tag = (f.details && f.details.className) || f.className || f.ruleId || f.id || fallbackTag || 'Check';
        const raw = String(f.message || 'Issue detected.');
        const colonIdx = raw.indexOf(':');
        let contentHtml = esc(raw);
        if (colonIdx > 1 && colonIdx < 36) {
          const head = raw.slice(0, colonIdx).trim();
          const tail = raw.slice(colonIdx + 1).trim().replace(/(\d+)\s+below minimum/i, '$1, below minimum');
          contentHtml = `<b>${esc(head)}</b> ${esc(tail)}`;
        }
        const fixHtml = fixItem
          ? (fixItem.resolved
            ? `<div class="tt-pub-fixhint">↳ Suggested fix (${esc(fixItem.label || fixItem.strategy)}): ${esc(fixItem.summary || '')}</div>`
            : `<div class="tt-pub-fixhint is-bad">↳ Could not auto-fix: ${esc(fixItem.summary || 'Please adjust this slot in Timetable Matrix.')}</div>`)
          : '';
        return `<li><span class="tt-pub-tag">${esc(tag)}</span>${contentHtml}${fixHtml}</li>`;
      }

      function renderChecks() {
        if (!checksSlotEl || !previewData || !Array.isArray(previewData.checks)) return;
        const checks = previewData.checks;
        const passedAll = Boolean(previewData.ok);
        const passedCount = checks.filter(c => c.ok).length;
        const totalChecks = checks.length;

        const decorated = checks.map((chk, idx) => {
          const id = chk.id || chk.key || String(idx);
          const findings = Array.isArray(chk.findings) ? chk.findings : [];
          const fails = findings.filter(f => f && f.level !== 'Warning');
          const warns = findings.filter(f => f && f.level === 'Warning');
          const isFail = !chk.ok;
          const isWarn = chk.ok && warns.length > 0;
          const displayCount = isFail ? (fails.length || 1) : (isWarn ? warns.length : 0);
          return {
            chk,
            key: id,
            displayLabel: CHECK_DISPLAY_LABELS[id] || chk.label || 'Check',
            findings: isFail ? (fails.length ? fails : findings) : (isWarn ? warns : []),
            isFail,
            isWarn,
            displayCount
          };
        });

        const sorted = [...decorated].sort((a, b) => (Number(b.isFail) - Number(a.isFail)) || (Number(b.isWarn) - Number(a.isWarn)));
        const totalWarns = decorated.reduce((s, d) => s + (d.isWarn ? d.displayCount : 0), 0);
        const flaggedChecks = decorated.filter(d => d.isWarn).length;
        const failChecks = decorated.filter(d => d.isFail).length;
        const clashes = Array.isArray(previewData?.clashes) ? previewData.clashes : [];
        const canRunTester = clashes.length > 0 || decorated.some(d => d.isFail && (d.key === 'teacherClash' || d.key === 'hallClash'));
        const resolvedCount = Number(fixResult?.resolvedCount || 0);
        const unresolvedCount = Number(fixResult?.unresolvedCount || 0);
        const clashFixMap = buildClashFixMap();

        let sumText = 'No warnings. Ready for HoD approval.';
        if (!passedAll) {
          sumText = `${failChecks} blocking ${failChecks === 1 ? 'issue' : 'issues'} found. Expand the flagged ${failChecks === 1 ? 'check' : 'checks'} below to resolve before submitting.`;
        } else if (totalWarns > 0) {
          sumText = `${totalWarns} ${totalWarns === 1 ? 'warning' : 'warnings'} across ${flaggedChecks} ${flaggedChecks === 1 ? 'check' : 'checks'}. None block publishing, but review them before submitting.`;
        }

        const fixWord = n => (n === 1 ? 'clash fix' : 'clash fixes');
        const manualWord = n => (n === 1 ? 'requires a manual edit' : 'require manual edits');
        let fixMsgHtml = '';
        if (fixResult?.error) {
          fixMsgHtml = `<div class="tt-pub-fixmsg is-bad">${esc(fixResult.error)}</div>`;
        } else if (fixResult && fixResult.previewOnly) {
          const totalTested = Number(fixResult.totalInitialClashes || clashes.length);
          fixMsgHtml = resolvedCount > 0
            ? `<div class="tt-pub-fixmsg">Found <b>${resolvedCount}</b> automatic ${fixWord(resolvedCount)}${unresolvedCount > 0 ? ` (${unresolvedCount} ${manualWord(unresolvedCount)})` : ''}. Click <b>Apply fixes</b> to update your drafts.</div>`
            : `<div class="tt-pub-fixmsg is-bad">Checked ${totalTested} ${totalTested === 1 ? 'clash' : 'clashes'} — no automatic slot move or room change satisfies all constraints. Please edit manually in Timetable Matrix.</div>`;
        } else if (fixResult && !fixResult.previewOnly && resolvedCount > 0) {
          fixMsgHtml = `<div class="tt-pub-fixmsg">Applied <b>${resolvedCount}</b> ${fixWord(resolvedCount)} to your drafts.</div>`;
        }

        const listHtml = sorted.map(item => {
          const stateCls = item.isFail ? 'f' : (item.isWarn ? 'w' : '');
          const icon = item.isFail ? '&#10005;' : (item.isWarn ? '!' : '&#10003;');
          const resLabel = item.isFail
            ? `${item.displayCount} ${item.displayCount === 1 ? 'issue' : 'issues'}`
            : (item.isWarn ? `${item.displayCount} ${item.displayCount === 1 ? 'warning' : 'warnings'}` : 'Clear');
          const isOpen = openCheckKey === item.key;

          let detailHtml = '<li class="ok">No issues found.</li>';
          if (item.findings.length > 0) {
            const shown = item.findings.slice(0, 40);
            const kindFixes = item.key === 'teacherClash' ? clashFixMap.faculty : (item.key === 'hallClash' ? clashFixMap.room : []);
            detailHtml = shown.map((f, fIdx) => formatFindingRow(f, item.displayLabel, kindFixes[fIdx] || null)).join('')
              + (item.findings.length > shown.length ? `<li class="more">Showing ${shown.length} of ${item.findings.length}</li>` : '');
          } else if (item.isFail) {
            detailHtml = '<li><span class="tt-pub-tag">Blocked</span>This readiness check did not pass.</li>';
          }

          return `
            <div class="tt-pub-ck ${stateCls}${isOpen ? ' open' : ''}" data-ck="${esc(item.key)}">
              <button type="button" aria-expanded="${isOpen ? 'true' : 'false'}">
                <span class="tt-pub-ic">${icon}</span>
                <span>${esc(item.displayLabel)}</span>
                <span class="tt-pub-res">${esc(resLabel)}</span>
                ${chevSvg}
              </button>
              <ul class="tt-pub-det">${detailHtml}</ul>
            </div>
          `;
        }).join('');

        checksSlotEl.innerHTML = `
          <div class="tt-pub-rh">
            <div class="tt-pub-rt">
              <h3>Readiness checks</h3>
              <span class="tt-pub-badge${passedAll ? '' : ' is-fail'}">${passedCount} of ${totalChecks} passed</span>
            </div>
            <div class="tt-pub-meter" style="grid-template-columns:repeat(${Math.max(1, totalChecks)}, 1fr)">
              ${sorted.map(item => `<i class="${item.isFail ? 'f' : (item.isWarn ? 'w' : '')}" title="${esc(item.displayLabel)}"></i>`).join('')}
            </div>
            <p>${esc(sumText)}</p>
            ${(canRunTester || fixResult) ? `
              <div class="tt-pub-fixbar">
                ${canRunTester ? `<button type="button" class="tt-pub-fixbtn" id="tt-push-test-fix-btn" ${fixBusy ? 'disabled' : ''}>${fixBusy ? 'Checking fixes…' : 'Suggest clash fixes'}</button>` : ''}
                ${resolvedCount > 0 && fixResult?.previewOnly ? `<button type="button" class="tt-pub-fixbtn sec" id="tt-push-apply-fix-btn" ${fixBusy ? 'disabled' : ''}>Apply fixes (${resolvedCount})</button>` : ''}
              </div>
              ${fixMsgHtml}
            ` : ''}
          </div>
          <div id="tt-pub-list">${listHtml}</div>
        `;

        const listEl = checksSlotEl.querySelector('#tt-pub-list');
        if (listEl) {
          listEl.addEventListener('click', e => {
            const ck = e.target.closest('.tt-pub-ck');
            if (!ck || e.target.closest('.tt-pub-det')) return;
            const wasOpen = ck.classList.contains('open');
            checksSlotEl.querySelectorAll('.tt-pub-ck.open').forEach(el => {
              el.classList.remove('open');
              if (el.firstElementChild) el.firstElementChild.setAttribute('aria-expanded', 'false');
            });
            if (wasOpen) {
              openCheckKey = null;
            } else {
              openCheckKey = ck.dataset.ck || null;
              ck.classList.add('open');
              if (ck.firstElementChild) ck.firstElementChild.setAttribute('aria-expanded', 'true');
            }
          });
        }

        const testBtn = checksSlotEl.querySelector('#tt-push-test-fix-btn');
        if (testBtn) testBtn.addEventListener('click', () => runWorkspaceClashFixTester(true));
        const applyBtn = checksSlotEl.querySelector('#tt-push-apply-fix-btn');
        if (applyBtn) applyBtn.addEventListener('click', () => runWorkspaceClashFixTester(false));
      }

      async function loadPreviewChecks() {
        if (!workspaceId || !classIds.length) {
          if (!classIds.length) renderEmptyDraftChecks();
          notifyChange();
          return;
        }
        const reqId = ++previewReqSeq;
        fixResult = null;
        try {
          const url = `/api/timetable/workspaces/${encodeURIComponent(workspaceId)}/submit-preview?classIds=${encodeURIComponent(classIds.join(','))}&effectiveDate=${encodeURIComponent(selectedDate || '')}`;
          const res = await fetch(url, { headers: getAuthHeaders() });
          if (reqId !== previewReqSeq) return;
          if (res.ok) {
            previewData = await res.json();
            if (combNoteEl && Array.isArray(previewData.addedCombinedClasses) && previewData.addedCombinedClasses.length) {
              const names = previewData.addedCombinedClasses.map(x => esc(x.className || x.classId)).join(', ');
              combNoteEl.hidden = false;
              combNoteEl.innerHTML = `<b>Combined classes:</b> Linked section(s) included automatically: <b>${names}</b>`;
            }
            renderChecks();
          }
        } catch (_) {}
        notifyChange();
      }

      function notifyChange() {
        const v = isDateKeyValid(selectedDate);
        const hasDraftSelected = classIds.length > 0;
        const checksOk = previewData && Array.isArray(previewData.checks) ? Boolean(previewData.ok) : true;
        if (typeof opts.onChange === 'function') {
          opts.onChange({
            effectiveDate: selectedDate,
            selectedClassIds: [...classIds],
            valid: Boolean(hasDraftSelected && v.ok && checksOk),
            dateValid: Boolean(v.ok),
            checksOk,
            reason: !hasDraftSelected
              ? 'Select at least one draft'
              : (!v.ok ? v.reason : (!checksOk ? 'Resolve blocked readiness checks before submitting' : '')),
            calendarData,
            previewData
          });
        }
      }

      renderDraftsList();
      await loadCalendarData();
      renderDateControls();
      await loadPreviewChecks();

      return {
        getDate: () => selectedDate,
        getFormattedDate: () => fmtKey(selectedDate),
        getSelectedClassIds: () => [...classIds],
        isValid: () => classIds.length > 0 && isDateKeyValid(selectedDate).ok && (!previewData || previewData.ok !== false),
        getReason: () => {
          if (!classIds.length) return 'Select at least one draft';
          const v = isDateKeyValid(selectedDate);
          if (!v.ok) return v.reason;
          if (previewData && previewData.ok === false) return 'Submit checks failed';
          return '';
        },
        getAddedCombined: () => calendarData?.addedCombinedClasses || [],
        getPreview: () => previewData,
        refresh: async (nextOpts = {}) => {
          if (Array.isArray(nextOpts.classIds)) {
            classIds = nextOpts.classIds.map(String);
            pickedIds = new Set(classIds);
            renderDraftsList();
          }
          await loadCalendarData();
          renderDateControls();
          await loadPreviewChecks();
        }
      };
    }
  };

  window.TimetableApprovals = TimetableApprovals;
})(typeof window !== 'undefined' ? window : global);
