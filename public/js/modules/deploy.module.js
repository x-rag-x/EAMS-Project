/**
 * public/js/modules/deploy.module.js
 * EAMS Timetable v3 — Animated Deploy Progress Panel Modal (Stages 0–7)
 * Implements 8-stage progress tracker, live timers, retry handling, and status reports.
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

  const STAGE_LABELS = [
    { key: 0, label: 'Last check of the rules' },
    { key: 1, label: 'Timetable saved to Production' },
    { key: 2, label: 'Teachers and subjects linked' },
    { key: 3, label: 'Combined classes matched' },
    { key: 4, label: 'Notice boards updated' },
    { key: 5, label: 'Messages sent' },
    { key: 6, label: 'Teacher schedules refreshed' },
    { key: 7, label: 'History written' }
  ];

  class DeployProgressPanel {
    constructor() {
      this.modalEl = null;
      this.pollInterval = null;
      this.startTime = null;
      this.timerInterval = null;
    }

    /**
     * Show modal and begin tracking deploy progress
     * @param {string} runId
     * @param {Object} options { commitTrackId, className, onComplete }
     */
    show(runId, options = {}) {
      this.runId = runId;
      this.options = options;
      this.startTime = Date.now();

      this._renderModal();
      this._startTimer();
      this._pollProgress();
    }

    _renderModal() {
      if (document.getElementById('tt-deploy-modal')) {
        document.getElementById('tt-deploy-modal').remove();
      }

      const modal = document.createElement('div');
      modal.id = 'tt-deploy-modal';
      modal.className = 'modal-bg open no-escape-close no-backdrop-close'; // until the last step is through
      modal.dataset.pop = 'md';
      modal.setAttribute('aria-labelledby', 'tt-deploy-title');

      modal.innerHTML = `
        <div class="tt-modal-container">
          <div class="tt-modal-header mp-hd">
            <div>
              <h3 class="mp-ttl" id="tt-deploy-title">Publishing ${typeof escapeHtml === 'function' ? escapeHtml(this.options.commitTrackId || 'the timetable') : String(this.options.commitTrackId || 'the timetable').replace(/[<>&"']/g, '')}</h3>
              <p class="mp-sub" id="tt-deploy-timer">0.0 seconds</p>
            </div>
            <button type="button" class="mp-x" id="tt-deploy-x" hidden aria-label="Close"></button>
          </div>

          <div class="tt-modal-body mp-bd">
            <ul class="tp-stages" id="tt-stage-list">
              ${STAGE_LABELS.map(s => `
                <li id="tt-stage-${s.key}" class="tt-stage-item">
                  <span class="tt-stage-badge" aria-hidden="true">${s.key + 1}</span>
                  <span class="tt-stage-text"><b class="tt-stage-name">${s.label}</b><small class="tt-stage-detail">Waiting</small></span>
                  <span class="tt-stage-action"></span>
                </li>
              `).join('')}
            </ul>
          </div>

          <div class="tt-modal-footer mp-ft" id="tt-deploy-foot" hidden>
            <button type="button" class="btn-pri" id="tt-deploy-close-btn">Close</button>
          </div>
        </div>
      `;

      document.body.appendChild(modal);
      this.modalEl = modal;
      this._canDismiss = false;
      modal.addEventListener('click', (e) => {
        if (e.target === modal && this._canDismiss) this.close();
      });

      ['tt-deploy-close-btn', 'tt-deploy-x'].forEach(id => document.getElementById(id).addEventListener('click', () => this.close()));
    }

    _startTimer() {
      const timerEl = document.getElementById('tt-deploy-timer');
      this.timerInterval = setInterval(() => {
        if (!timerEl || !this.startTime) return;
        const elapsed = ((Date.now() - this.startTime) / 1000).toFixed(1);
        timerEl.textContent = `${elapsed} seconds`;
      }, 100);
    }

    async _pollProgress() {
      if (!this.runId) return;

      try {
        const res = await fetch(`/api/timetable/deploys/${this.runId}`, {
          headers: getAuthHeaders()
        });
        if (!res.ok) throw new Error('Failed to fetch deploy status');
        const data = await res.json();
        const run = data.deployRun || data.data || data;

        this._updateUI(run);

        if (run.status === 'success' || run.status === 'success_with_warnings' || run.status === 'failed') {
          this._finalize(run);
        } else {
          this.pollInterval = setTimeout(() => this._pollProgress(), 800);
        }
      } catch (err) {
        console.warn('[DeployProgressPanel] Poll error:', err.message);
        this.pollInterval = setTimeout(() => this._pollProgress(), 1500);
      }
    }

    _updateUI(run) {
      if (!run || !Array.isArray(run.stages)) return;

      run.stages.forEach(stage => {
        const itemEl = document.getElementById(`tt-stage-${stage.key}`);
        if (!itemEl) return;

        const badge = itemEl.querySelector('.tt-stage-badge');
        const detail = itemEl.querySelector('.tt-stage-detail');
        const action = itemEl.querySelector('.tt-stage-action');

        // [sign in the circle, line under the name]
        const look = {
          success: ['✓', 'Done'],
          running: ['', 'Working on it'],
          warning: ['!', stage.error || 'Done, with a warning'],
          failed: ['✕', stage.error || 'This step failed']
        }[stage.status];
        if (!look) return;
        itemEl.className = `tt-stage-item is-${stage.status}`;
        badge.textContent = look[0];
        detail.textContent = look[1];
        action.innerHTML = stage.retryable && ['warning', 'failed'].includes(stage.status) ? '<button type="button" class="btn-out tt-btn-retry">Try again</button>' : '';
        const retryBtn = action.querySelector('.tt-btn-retry');
        if (retryBtn) retryBtn.onclick = () => this._retryStage(stage.key, retryBtn);
      });
    }

    async _retryStage(stageKey, btn = null) {
      const run = async () => {
        const res = await fetch(`/api/timetable/deploys/${this.runId}/retry`, {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ stage: stageKey })
        });
        if (!res.ok) throw new Error('Retry request failed');
        this._pollProgress();
      };
      try {
        if (typeof withBtn === 'function') {
          await withBtn(btn || null, { busy: 'Retrying…', done: 'Retried' }, run);
        } else {
          await run();
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('The step wasn’t retried', 'error', err);
      }
    }

    _finalize(run) {
      if (this.timerInterval) clearInterval(this.timerInterval);
      this._canDismiss = true;
      ['tt-deploy-foot', 'tt-deploy-x'].forEach(id => { const el = document.getElementById(id); if (el) el.hidden = false; });
      if (this.modalEl) this.modalEl.classList.remove('no-escape-close', 'no-backdrop-close');

      if (typeof this.options.onComplete === 'function') {
        this.options.onComplete(run);
      }
    }

    close() {
      if (this.timerInterval) clearInterval(this.timerInterval);
      if (this.pollInterval) clearTimeout(this.pollInterval);
      if (this.modalEl) this.modalEl.remove();
      this.modalEl = null;
    }
  }

  window.DeployProgressPanel = DeployProgressPanel;
})(window);
