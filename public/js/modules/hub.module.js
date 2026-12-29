/**
 * public/js/modules/hub.module.js
 * Muster Timetable — Workspaces Hub
 *
 * List of workspaces, and the page of one workspace: its class drafts with Share, Publish and History.
 * - A workspace has its own draft of each of its classes, opened only from here (or from the Timetable
 *   Matrix after choosing the workspace there).
 * - The main drafts are the ones the Development toggle opens. Publishing a workspace copies its drafts
 *   into the main drafts, and the main drafts are then submitted to the HoD for Production.
 */

(function (window, document) {
  'use strict';

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // Toasts and confirmations turn text with "<" into markup; names are people's input, so it is dropped.
  const plain = v => String(v === null || v === undefined ? '' : v).replace(/[<>]/g, '');

  function api(method, path, body, opts) {
    return window.apiCall(method, path, body, opts);
  }

  const get = path => api('GET', path, undefined, { cache: false, dedupe: false });

  async function ask(message, title, confirmText, danger) {
    if (typeof window.showConfirm !== 'function') return true;
    return window.showConfirm(plain(message), title, null, null, { confirmText, danger: Boolean(danger) });
  }

  function when(d) {
    if (!d) return '';
    return new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }

  function masterClasses() {
    const md = typeof window.getTimetableMasterData === 'function' ? window.getTimetableMasterData() : null;
    return (md && Array.isArray(md.classes)) ? md.classes : [];
  }

  const byName = (a, b) => String(a.className || a.name || '').localeCompare(String(b.className || b.name || ''), 'en', { numeric: true });

  function shortBatch(raw) {
    const s = String(raw || '').trim().replace(/^batch\s*/i, '');
    const m4 = s.match(/^(\d{4})\s*[-–]\s*(\d{2})(\d{2})$/);
    if (m4) return `${m4[1]}-${m4[3]}`;
    const m2 = s.match(/^(\d{2})\s*[-–]\s*(\d{2})$/);
    if (m2) return `20${m2[1]}-${m2[2]}`;
    return s;
  }

  function initialsOf(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '—';
    return parts.slice(0, 2).map(p => p[0].toUpperCase()).join('');
  }

  function draftMeta(d, clsById) {
    const cls = clsById.get(String(d.classId)) || null;
    const name = String(d.className || (cls && cls.name) || '');
    let batch = shortBatch(cls && (cls.batch || cls.year));
    if (!batch) {
      const mNameBatch = name.match(/^(\d{2,4}\s*[-–]\s*\d{2,4})\b/);
      if (mNameBatch) batch = shortBatch(mNameBatch[1]);
    }
    let section = (cls && cls.section) || '';
    if (!section && name) {
      const mSec = name.match(/(?:SEC\s*|[- ])([A-Za-z0-9]{1,3})$/i);
      if (mSec) section = mSec[1].toUpperCase();
    }
    return {
      batch,
      section: section || 'A'
    };
  }

  function groupDraftsByBatch(drafts) {
    const clsById = new Map(masterClasses().map(c => [String(c._id), c]));
    const groups = new Map();
    drafts.forEach(d => {
      const meta = draftMeta(d, clsById);
      const key = meta.batch || '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ draft: d, meta });
    });
    const keys = [...groups.keys()].sort((a, b) => {
      if (!a) return 1;
      if (!b) return -1;
      return String(b).localeCompare(String(a));
    });
    return keys.map(key => ({
      key,
      items: groups.get(key).sort((a, b) => byName(a.draft, b.draft))
    }));
  }

  const isComing = ws => Boolean(ws && ws.targetTerm && ws.targetTerm.half);

  const DRAFT_STATE = {
    submitted: 'Waiting for approval',
    approved: 'Approved',
    committed: 'Going live',
    rejected: 'Rejected'
  };

  function draftBadge(d) {
    if (DRAFT_STATE[d.state]) return `<span class="tt-hub-badge is-wait">${DRAFT_STATE[d.state]}</span>`;
    if (d.isEmpty) return '<span class="tt-hub-badge">Empty</span>';
    if (d.edited === false) return '<span class="tt-hub-badge">Same as Production</span>';
    return `<span class="tt-hub-badge is-ok">${d.edited ? 'Edited' : 'Draft'}</span>`;
  }

  /** A dialog that closes on ✕, Cancel and Escape. Returns its element and a close function. */
  function dialog({ id, eyebrow, title, subtitle = '', body, foot = '', wide = false }) {
    const old = document.getElementById(id);
    if (old) old.remove();
    const el = document.createElement('div');
    el.id = id;
    el.className = 'modal-bg open tt-hub-dialog';
    el.dataset.pop = wide ? 'lg' : 'md';
    el.setAttribute('aria-label', title);
    el.innerHTML = `
      <div class="modal ${wide ? 'modal-lg' : 'modal-md'}">
        <div class="modal-hd">
          <div>
            <div class="modal-eyebrow">${esc(eyebrow)}</div>
            <h2 class="modal-title">${esc(title)}</h2>
            ${subtitle ? `<p class="modal-sub">${esc(subtitle)}</p>` : ''}
          </div>
          <button type="button" class="modal-close" data-close aria-label="Close">×</button>
        </div>
        <div class="modal-body">${body}</div>
        <div class="modal-ft">${foot}</div>
      </div>`;
    function close() { el.remove(); }
    el.addEventListener('click', e => { if (e.target.closest('[data-close]')) close(); });
    document.body.appendChild(el);
    const first = el.querySelector('input:not([type=checkbox]), select, button:not([data-close])');
    if (first) first.focus();
    return { el, close, $: sel => el.querySelector(sel), $$: sel => Array.from(el.querySelectorAll(sel)) };
  }

  // ── Class picker: whole batches or single classes ──

  function classPickerHtml(classes) {
    if (!classes.length) return '<div class="tt-hub-note"><re-icon icon="info" size="15"></re-icon><span>No classes found in your department.</span></div>';
    const groups = new Map();
    classes.forEach(c => {
      const k = c.batch || 'Other classes';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    });
    return `<div class="tt-hub-picker">${[...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([batch, list], i) => `
      <fieldset class="tt-hub-batch">
        <div class="tt-hub-batch-hd">
          <label class="tt-hub-batch-toggle"><input type="checkbox" data-batch="${i}"><span>Batch ${esc(batch)}</span></label>
          <span class="tt-hub-batch-meta" data-batch-meta="${i}">${list.length} ${list.length === 1 ? 'class' : 'classes'}</span>
        </div>
        <div class="tt-hub-batch-list">
          ${list.sort(byName).map(c => `<label class="tt-hub-class-chip"><input type="checkbox" data-class="${esc(c._id)}" data-in-batch="${i}"><span>${esc(c.name)}</span></label>`).join('')}
        </div>
      </fieldset>`).join('')}</div>`;
  }

  function bindClassPicker(root, onChange) {
    const picked = () => Array.from(root.querySelectorAll('[data-class]:checked')).map(x => x.dataset.class);
    const sync = () => {
      root.querySelectorAll('[data-class]').forEach(box => {
        const chip = box.closest('.tt-hub-class-chip');
        if (chip) chip.classList.toggle('is-checked', box.checked);
      });
      root.querySelectorAll('[data-batch]').forEach(b => {
        const boxes = Array.from(root.querySelectorAll(`[data-in-batch="${b.dataset.batch}"]`));
        const on = boxes.filter(x => x.checked).length;
        const allOn = on > 0 && on === boxes.length;
        const partial = on > 0 && on < boxes.length;
        b.checked = allOn;
        b.indeterminate = partial;
        const fieldset = b.closest('.tt-hub-batch');
        if (fieldset) {
          fieldset.classList.toggle('is-all', allOn);
          fieldset.classList.toggle('is-partial', partial);
        }
        const meta = root.querySelector(`[data-batch-meta="${b.dataset.batch}"]`);
        if (meta) {
          meta.textContent = on > 0
            ? `${on} / ${boxes.length} selected`
            : `${boxes.length} ${boxes.length === 1 ? 'class' : 'classes'}`;
          meta.classList.toggle('is-active', on > 0);
        }
      });
      const toggleBtn = root.querySelector('[data-pick-toggle]');
      if (toggleBtn) {
        const allBoxes = Array.from(root.querySelectorAll('[data-class]'));
        const allChecked = allBoxes.length > 0 && allBoxes.every(x => x.checked);
        toggleBtn.textContent = allChecked ? 'Clear all' : 'Select all';
        toggleBtn.hidden = allBoxes.length === 0;
      }
      if (onChange) onChange(picked());
    };
    root.addEventListener('change', e => {
      if (e.target.matches('[data-batch]')) {
        root.querySelectorAll(`[data-in-batch="${e.target.dataset.batch}"]`).forEach(x => { x.checked = e.target.checked; });
      }
      if (e.target.matches('[data-batch], [data-class]')) sync();
    });
    root.addEventListener('click', e => {
      const toggleBtn = e.target.closest('[data-pick-toggle]');
      if (!toggleBtn) return;
      const allBoxes = Array.from(root.querySelectorAll('[data-class]'));
      const selectAll = !allBoxes.every(x => x.checked);
      allBoxes.forEach(x => { x.checked = selectAll; });
      sync();
    });
    sync();
    return { picked, sync };
  }

  class WorkspaceHubView {
    constructor(containerEl, options = {}) {
      this.containerEl = typeof containerEl === 'string' ? document.querySelector(containerEl) : containerEl;
      this.options = options || {};
      this.workspaces = [];
      this.main = null;          // the main drafts; null when the caller is not the coordinator
      this.coming = [];          // the coming semesters this coordinator can prepare
      this.currentAcademicYear = '';
      this.currentFilter = 'all'; // all | mine | shared | archived
      this.searchQuery = '';
      this.searchTimer = null;
      this.loading = false;
      this.pageLoading = false;
      this._hasLoadedOnce = false;
      this._listReqSeq = 0;
      this._detailReqSeq = 0;
      this.error = '';
      this.page = null;          // the open workspace: { workspace, drafts, capabilities, isMain, copies }
    }

    async load() {
      if (!this.containerEl) return;
      this._bind();
      const open = window.TTHubOpen;
      window.TTHubOpen = null;
      this.loading = true;
      this.pageLoading = false;
      this.render();
      if (open && open.workspaceId) {
        await Promise.all([
          this.refresh({ skipRender: true }),
          this.openWorkspace(open.workspaceId)
        ]);
        if (open.publish && this.page && this.page.canPublish) this.showPublishDialog();
        return;
      }
      await this.refresh();
    }

    /** True while this view is mounted in an active Hub or Matrix Development container. */
    _alive() {
      if (!this.containerEl || !this.containerEl.isConnected || !window.state) return false;
      if (typeof this.options.isAlive === 'function') return Boolean(this.options.isAlive());
      return window.state.view === 'hub' || (window.state.view === 'grid' && window.state.env === 'development');
    }

    onVisible() {
      if (this._alive() && !this.page && !this.pageLoading) {
        this._syncFilterGlider(false);
      }
    }

    destroy() {
      this._listReqSeq++;
      this._detailReqSeq++;
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
      if (this.containerEl && this.containerEl._hubAbort) {
        this.containerEl._hubAbort.abort();
        this.containerEl._hubAbort = null;
      }
    }

    async _fetchCurrentAcademicYear() {
      try {
        const res = await get('/year/current');
        const yr = typeof res === 'string'
          ? res.trim()
          : (res && typeof res.academicYear === 'string' ? res.academicYear.trim() : '');
        if (yr) this.currentAcademicYear = yr;
      } catch (_) {}
      return this.currentAcademicYear;
    }

    async refresh(opts = {}) {
      const seq = ++this._listReqSeq;
      this.loading = !opts.silent;
      this.error = '';
      if (!opts.silent && !opts.skipRender && !this.page && !this.pageLoading && this._hasLoadedOnce) {
        this._syncFilterButtons();
        this._renderListResults();
      }
      try {
        const needMain = !this.main || !opts.filterOnly;
        const needYear = !this.currentAcademicYear;
        const [list, main, coming] = await Promise.all([
          get(`/timetable/workspaces?${this._query()}`),
          needMain ? get('/timetable/main-drafts').catch(() => this.main || null) : Promise.resolve(this.main),
          needMain ? get('/timetable/workspaces/coming').catch(() => null) : Promise.resolve(null),
          needYear ? this._fetchCurrentAcademicYear() : Promise.resolve(this.currentAcademicYear)
        ]);
        if (seq !== this._listReqSeq) return;
        this.workspaces = (list && list.workspaces) || [];
        if (needMain) this.main = main && main.ok ? main : null;
        if (coming) this.coming = coming.canOpen ? coming.semesters : [];
        this._hasLoadedOnce = true;
      } catch (err) {
        if (seq !== this._listReqSeq) return;
        this.error = err.message || 'Workspaces could not be loaded.';
        this._hasLoadedOnce = true;
      } finally {
        if (seq === this._listReqSeq) {
          this.loading = false;
          if (this._alive() && !this.page && !this.pageLoading && !opts.skipRender) {
            this.render();
          }
        }
      }
    }

    _query() {
      const p = new URLSearchParams();
      p.set('scope', { mine: 'mine', shared: 'shared', archived: 'archived' }[this.currentFilter] || 'dept');
      if (this.searchQuery.trim()) p.set('q', this.searchQuery.trim());
      return p.toString();
    }

    // ── Rendering & Skeletons ──

    _cardsForList() {
      const cards = [];
      if (this._showDefaultCard()) cards.push(this._defaultCardHtml(cards.length));
      this.workspaces.forEach(w => cards.push(this._cardHtml(w, cards.length)));
      return cards;
    }

    _workspaceSkeletonCardHtml(idx = 0) {
      return `
        <div class="tt-workspace-card is-skeleton" style="--tt-card-i:${Number(idx)};" aria-hidden="true">
          <div class="tt-ws-tp">
            <span class="tt-skel-b tt-skel-ib"></span>
            <span class="tt-skel-b tt-skel-cd"></span>
            <span class="tt-skel-b tt-skel-tg"></span>
          </div>
          <span class="tt-skel-b tt-skel-ey"></span>
          <span class="tt-skel-b tt-skel-h3"></span>
          <span class="tt-skel-b tt-skel-ds"></span>
          <div class="tt-ws-hero">
            <div><span class="tt-skel-b tt-skel-lbl"></span><span class="tt-skel-b tt-skel-num"></span></div>
            <div><span class="tt-skel-b tt-skel-lbl"></span><span class="tt-skel-b tt-skel-num"></span></div>
          </div>
          <div class="tt-ws-sc2">
            <span><span class="tt-skel-b tt-skel-mini"></span></span>
            <span><span class="tt-skel-b tt-skel-mini"></span></span>
          </div>
          <div class="tt-ws-hd2">
            <span class="tt-skel-b tt-skel-av"></span>
            <span class="tt-ws-hd2-txt"><span class="tt-skel-b tt-skel-own"></span></span>
            <span class="tt-skel-b tt-skel-stamp"></span>
          </div>
        </div>`;
    }

    _listSkeletonGridHtml(count = 6) {
      let html = '';
      for (let i = 0; i < count; i++) html += this._workspaceSkeletonCardHtml(i);
      return `<div class="tt-hub-grid is-loading" aria-busy="true" aria-label="Loading workspaces">${html}</div>`;
    }

    _fullListSkeletonHtml() {
      return `
        <div class="tt-hub-skel-page" aria-busy="true" aria-label="Loading workspaces hub">
          <div class="tt-hub-header">
            <div class="tt-hub-skel-titlecol">
              <span class="tt-skel-b tt-skel-h1"></span>
              <span class="tt-skel-b tt-skel-sub"></span>
            </div>
            <span class="tt-skel-b tt-skel-cta"></span>
          </div>
          <div class="tt-hub-filter-bar is-skeleton">
            <div class="tt-hub-pills is-skeleton">
              <span class="tt-skel-b tt-skel-pill is-wide"></span>
              <span class="tt-skel-b tt-skel-pill"></span>
              <span class="tt-skel-b tt-skel-pill is-long"></span>
              <span class="tt-skel-b tt-skel-pill"></span>
            </div>
            <span class="tt-skel-b tt-skel-search"></span>
          </div>
          ${this._listSkeletonGridHtml(6)}
        </div>`;
    }

    _draftSkeletonCardHtml(idx = 0) {
      return `
        <div class="tt-hub-draft is-skeleton" style="--tt-card-i:${Number(idx)};" aria-hidden="true">
          <div class="tt-hub-draft-r1">
            <span class="tt-skel-b tt-skel-sec"></span>
            <div class="tt-hub-draft-nm">
              <span class="tt-skel-b tt-skel-dtitle"></span>
              <div class="tt-hub-draft-dp"><span class="tt-skel-b tt-skel-dcode"></span><span class="tt-skel-b tt-skel-dbatch"></span></div>
            </div>
            <span class="tt-skel-b tt-skel-dotbtn"></span>
          </div>
          <div class="tt-hub-draft-tb">
            <div><span class="tt-skel-b tt-skel-lbl"></span><span class="tt-skel-b tt-skel-dnum"></span></div>
            <div><span class="tt-skel-b tt-skel-lbl"></span><span class="tt-skel-b tt-skel-dbadge"></span></div>
            <div class="tt-hub-draft-ad">
              <div class="tt-hub-draft-ad-info">
                <span class="tt-skel-b tt-skel-lbl"></span>
                <p><span class="tt-skel-b tt-skel-dav"></span><span class="tt-skel-b tt-skel-dwho"></span></p>
              </div>
            </div>
          </div>
        </div>`;
    }

    _pageSkeletonHtml() {
      let rowA = '';
      let rowB = '';
      for (let i = 0; i < 3; i++) rowA += this._draftSkeletonCardHtml(i);
      for (let j = 0; j < 3; j++) rowB += this._draftSkeletonCardHtml(j + 3);
      return `
        <div class="tt-hub-skel-page" aria-busy="true" aria-label="Loading workspace drafts">
          <span class="tt-skel-b tt-skel-back"></span>
          <div class="tt-hub-header">
            <div class="tt-hub-skel-titlecol">
              <span class="tt-skel-b tt-skel-h1"></span>
              <span class="tt-skel-b tt-skel-sub"></span>
            </div>
            <div class="tt-hub-actions">
              <span class="tt-skel-b tt-skel-btn"></span>
              <span class="tt-skel-b tt-skel-btn"></span>
              <span class="tt-skel-b tt-skel-btn is-pri"></span>
            </div>
          </div>
          <section class="tt-hub-batch-grp">
            <span class="tt-skel-b tt-skel-batchgl"></span>
            <div class="tt-hub-batch-grid">${rowA}</div>
          </section>
          <section class="tt-hub-batch-grp">
            <span class="tt-skel-b tt-skel-batchgl"></span>
            <div class="tt-hub-batch-grid">${rowB}</div>
          </section>
        </div>`;
    }

    render() {
      if (!this.containerEl) return;
      if (this.pageLoading) {
        this.containerEl.innerHTML = `<div class="tt-hub" data-hub-mode="page-loading">${this._pageSkeletonHtml()}</div>`;
        return;
      }
      if (this.page) {
        this.containerEl.innerHTML = `<div class="tt-hub" data-hub-mode="page">${this._pageHtml()}</div>`;
        return;
      }
      if (!this._hasLoadedOnce && this.loading) {
        this.containerEl.innerHTML = `<div class="tt-hub" data-hub-mode="list-skeleton">${this._fullListSkeletonHtml()}</div>`;
        return;
      }
      const existingList = this.containerEl.querySelector('.tt-hub[data-hub-mode="list"]');
      const hasButtons = this.containerEl.querySelectorAll('#btn-create-workspace, #btn-coming-semester').length;
      const wantButtons = Number(Boolean(this.main)) + Number(this.coming.length > 0);
      const cards = (!this.loading && !this.error) ? this._cardsForList() : null;
      const activeCount = cards ? cards.length : undefined;
      if (existingList && hasButtons === wantButtons) {
        this._syncFilterButtons(activeCount);
        this._renderListResults(cards);
        this._syncFilterGlider(true);
        return;
      }
      this.containerEl.innerHTML = `<div class="tt-hub" data-hub-mode="list">${this._listShellHtml(activeCount)}</div>`;
      this._renderListResults(cards);
      this._syncFilterGlider(false);
    }

    _pillMarkup(key, label, icon, activeCount) {
      const active = this.currentFilter === key;
      const showCount = active && !this.loading && !this.error && typeof activeCount === 'number';
      return `<button type="button" class="tt-hub-filter-btn ${active ? 'is-active' : ''}" data-filter="${key}" aria-pressed="${active}"><re-icon icon="${icon}" size="14"></re-icon><span>${label}</span><span class="tt-hub-pill-count" ${showCount ? '' : 'hidden'}>${showCount ? activeCount : ''}</span></button>`;
    }

    _listShellHtml(activeCount) {
      return `
        <div class="tt-hub-header">
          <div>
            <h1>Workspaces</h1>
            <p>Each workspace keeps its own drafts of the classes you add to it.</p>
          </div>
          <div class="tt-hub-actions">
            ${this.coming.length ? '<button type="button" class="btn-out" id="btn-coming-semester"><re-icon icon="calendar" size="14"></re-icon> Prepare next semester</button>' : ''}
            ${this.main ? '<button type="button" class="btn-pri" id="btn-create-workspace"><re-icon icon="plus" size="16"></re-icon> New Workspace</button>' : ''}
          </div>
        </div>
        <div class="tt-hub-filter-bar">
          <div class="tt-hub-pills has-glider" role="group" aria-label="Filter workspaces">
            <span class="tt-hub-pill-glider" aria-hidden="true"></span>
            ${this._pillMarkup('all', 'All', 'layers', activeCount)}
            ${this._pillMarkup('mine', 'Mine', 'user', activeCount)}
            ${this._pillMarkup('shared', 'Shared with me', 'users', activeCount)}
            ${this._pillMarkup('archived', 'Archived', 'archive', activeCount)}
          </div>
          <div class="tt-hub-search-wrap">
            <span class="tt-hub-search-ico" aria-hidden="true"><re-icon icon="search" size="15"></re-icon></span>
            <input type="search" id="tt-hub-search-input" placeholder="Search workspaces, track IDs..." value="${esc(this.searchQuery)}" aria-label="Search workspaces">
            <button type="button" id="tt-hub-search-clear" class="tt-hub-search-clear" aria-label="Clear search" ${this.searchQuery ? '' : 'hidden'}><re-icon icon="x" size="13"></re-icon></button>
          </div>
        </div>
        <div id="tt-hub-results" class="tt-hub-results"></div>`;
    }

    _listResultsHtml(precomputedCards) {
      if (this.loading) return this._listSkeletonGridHtml(4);
      if (this.error) {
        return `<div class="tt-hub-empty is-error is-entering">${esc(this.error)} <button type="button" class="btn-out" data-retry>Try again</button></div>`;
      }
      const cards = Array.isArray(precomputedCards) ? precomputedCards : this._cardsForList();
      if (cards.length) {
        return `<div class="tt-hub-grid">${cards.join('')}</div>`;
      }
      return `<div class="tt-hub-empty is-entering"><b>No workspaces found</b><span>${this.searchQuery ? 'Nothing matches your search.' : 'Create a workspace to prepare a new timetable without touching the main drafts.'}</span></div>`;
    }

    _renderListResults(precomputedCards) {
      if (!this.containerEl) return;
      const box = this.containerEl.querySelector('#tt-hub-results');
      if (!box) return;
      box.innerHTML = this._listResultsHtml(precomputedCards);
    }

    _syncFilterButtons(activeCount) {
      if (!this.containerEl) return;
      const buttons = this.containerEl.querySelectorAll('.tt-hub-filter-btn[data-filter]');
      buttons.forEach(btn => {
        const active = btn.dataset.filter === this.currentFilter;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
        const badge = btn.querySelector('.tt-hub-pill-count');
        if (badge) {
          if (active && !this.loading && !this.error && typeof activeCount === 'number') {
            badge.textContent = String(activeCount);
            badge.hidden = false;
          } else {
            badge.textContent = '';
            badge.hidden = true;
          }
        }
      });
    }

    _syncFilterGlider(animate = true) {
      if (!this.containerEl) return;
      const rail = this.containerEl.querySelector('.tt-hub-pills');
      const glider = rail ? rail.querySelector('.tt-hub-pill-glider') : null;
      const activeBtn = rail ? rail.querySelector('.tt-hub-filter-btn.is-active') : null;
      if (!rail || !glider || !activeBtn) return;

      const x = activeBtn.offsetLeft;
      const w = activeBtn.offsetWidth;
      if (!w) return;

      if (!animate) {
        glider.classList.add('no-anim');
      } else {
        glider.classList.remove('no-anim');
      }
      rail.style.setProperty('--tt-glider-x', `${x}px`);
      rail.style.setProperty('--tt-glider-w', `${w}px`);
      glider.style.opacity = '1';
      if (!animate) {
        void glider.offsetWidth;
        const restore = () => glider.classList.remove('no-anim');
        if (typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(restore);
        } else {
          restore();
        }
      }
    }

    _selectFilter(nextFilter) {
      if (!nextFilter) return null;
      if (this.currentFilter === nextFilter && !this.error && !this.loading) {
        this._syncFilterGlider(true);
        return null;
      }
      this.currentFilter = nextFilter;
      this.loading = true;
      this.error = '';

      this._syncFilterButtons();
      this._syncFilterGlider(true);
      this._renderListResults();

      if (typeof window.requestAnimationFrame === 'function') {
        const seqTarget = nextFilter;
        window.requestAnimationFrame(() => {
          if (this._alive() && !this.page && this.currentFilter === seqTarget) {
            this.refresh({ filterOnly: true });
          }
        });
        return null;
      }
      return this.refresh({ filterOnly: true });
    }

    _showDefaultCard() {
      if (!this.main || (this.currentFilter !== 'all' && this.currentFilter !== 'mine')) return false;
      const q = this.searchQuery.trim().toLowerCase();
      if (!q) return true;
      const ws = this.main.workspace || {};
      return ['default workspace', 'main drafts', 'development', ws.trackId, ws.name, ws.deptName]
        .some(v => v && String(v).toLowerCase().includes(q));
    }

    _wsMenuHtml(ws, { isDefault = false } = {}) {
      const id = esc(ws._id);
      const archived = ws.status === 'archived';
      const item = (key, label, icon, cls = '') =>
        `<button type="button" class="tt-card-action ${cls}" data-action="${key}" data-ws-id="${id}" ${isDefault ? 'data-ws-default="1"' : ''} role="menuitem"><re-icon icon="${icon}" size="16"></re-icon><span>${label}</span></button>`;
      const items = isDefault
        ? item('open', 'Open', 'external-link') +
          item('open-all', 'Open Matrix', 'grid') +
          item('details', 'Details', 'info-circle') +
          item('share', 'Share', 'users') +
          item('export', 'Export XLSX', 'download') +
          item('duplicate', 'Duplicate', 'copy') +
          '<div class="tt-card-menu-sep" role="separator"></div>' +
          item('clear-all', 'Clear All', 'rotate-ccw', 'is-danger')
        : archived
          ? item('unarchive', 'Restore', 'refresh') +
            item('export', 'Export XLSX', 'download') +
            item('details', 'Details', 'info-circle') +
            item('rename', 'Rename', 'edit') +
            item('duplicate', 'Duplicate', 'copy') +
            '<div class="tt-card-menu-sep" role="separator"></div>' +
            item('delete', 'Delete', 'trash2', 'is-danger')
          : item('open', 'Open', 'external-link') +
            item('open-all', 'Open Matrix', 'grid') +
            item('export', 'Export XLSX', 'download') +
            item('details', 'Details', 'info-circle') +
            item('rename', 'Rename', 'edit') +
            item('share', 'Share', 'users') +
            item('duplicate', 'Duplicate', 'copy') +
            '<div class="tt-card-menu-sep" role="separator"></div>' +
            item('clear-all', 'Clear All', 'rotate-ccw', 'is-danger') +
            item('archive', 'Archive', 'archive') +
            item('delete', 'Delete', 'trash2', 'is-danger');
      return `
        <div class="tt-card-menu-wrap">
          <button type="button" class="tt-card-menu-btn" aria-label="Workspace actions" aria-haspopup="menu" aria-expanded="false"><re-icon icon="more-vertical" size="18"></re-icon></button>
          <div class="tt-card-dropdown" role="menu" hidden>${items}</div>
        </div>`;
    }

    _wsCardMarkup({ ws, title, eyebrow, subtitle, tag, icon, hero, strip, owner, footMeta, isDefault = false, cardIndex = 0 }) {
      const id = esc(ws._id || '');
      const styleIdx = `style="--tt-card-i:${Number(cardIndex)};"`;
      const attrs = isDefault
        ? `class="tt-workspace-card is-default is-entering" ${styleIdx} data-open-main tabindex="0" role="button" aria-label="Open ${esc(title)}"`
        : `class="tt-workspace-card is-entering" ${styleIdx} data-ws-id="${id}" tabindex="0" role="button" aria-label="Open workspace ${esc(title)}"`;
      const statBox = s => `<div><span><re-icon icon="${s.icon}" size="13"></re-icon> ${esc(s.label)}</span><b>${esc(s.value)}</b></div>`;
      const miniBox = s => `<span><re-icon icon="${s.icon}" size="13"></re-icon> ${esc(s.label)}<b>${esc(s.value)}</b></span>`;
      return `
        <article ${attrs}>
          <div class="tt-ws-tp">
            <i class="tt-ws-ib" aria-hidden="true"><re-icon icon="${icon}" size="20"></re-icon></i>
            ${ws.trackId ? `<code class="tt-ws-cd">${esc(ws.trackId)}</code>` : ''}
            <span class="tt-ws-tg">${esc(tag)}</span>
            ${ws._id ? this._wsMenuHtml(ws, { isDefault }) : ''}
          </div>
          <small class="tt-ws-ey">${esc(eyebrow)}</small>
          <h3>${esc(title)}</h3>
          <p class="tt-ws-ds">${esc(subtitle)}</p>
          <div class="tt-ws-hero">${hero.map(statBox).join('')}</div>
          <div class="tt-ws-sc2">${strip.map(miniBox).join('')}</div>
          <div class="tt-ws-hd2">
            <span class="tt-ws-av2" aria-hidden="true">${esc(initialsOf(owner))}</span>
            <span class="tt-ws-hd2-txt"><b>${esc(owner)}</b><i>${esc(footMeta)}</i></span>
            ${ws._id ? `<div class="tt-ws-hd2-acts"><button type="button" class="tt-ws-export-btn" data-ws-export="${id}" ${isDefault ? 'data-ws-default="1"' : ''} data-ws-name="${esc(title)}" title="Export all classes as Shareable XLSX" aria-label="Export ${esc(title)}"><re-icon icon="download" size="13"></re-icon><span>Export</span></button><button type="button" class="tt-ws-details-btn" data-ws-details="${id}" ${isDefault ? 'data-ws-default="1"' : ''} aria-label="Details for ${esc(title)}"><re-icon icon="info-circle" size="13"></re-icon><span>Details</span></button></div>` : ''}
          </div>
        </article>`;
    }

    _defaultCardHtml(cardIndex = 0) {
      const ws = (this.main && this.main.workspace) || {};
      const drafts = (this.main && this.main.drafts) || [];
      const edited = drafts.filter(d => d.edited).length;
      const started = drafts.filter(d => !d.isEmpty).length;
      const empty = drafts.length - started;
      const stamp = ws.lastActivityAt || ws.updatedAt;
      return this._wsCardMarkup({
        ws,
        isDefault: true,
        cardIndex,
        icon: 'layout',
        tag: 'Default',
        eyebrow: 'DEFAULT WORKSPACE',
        title: 'Default Workspace',
        subtitle: 'Main drafts · opened by the Development toggle',
        hero: [
          { icon: 'grid', label: 'Classes', value: drafts.length },
          { icon: 'edit', label: 'Edited', value: edited }
        ],
        strip: [
          { icon: 'check-circle', label: 'Started', value: started },
          { icon: 'clock', label: 'Empty', value: empty }
        ],
        owner: ws.ownerName || 'Development',
        footMeta: stamp ? `Updated ${when(stamp)}` : (ws.deptName || 'Department')
      });
    }

    _cardHtml(ws, cardIndex = 0) {
      const n = (ws.classIds || []).length;
      const shared = (ws.collaborators || []).length;
      const archived = ws.status === 'archived';
      const stamp = ws.lastActivityAt || ws.updatedAt;
      const dept = ws.deptName || '';
      return this._wsCardMarkup({
        ws,
        isDefault: false,
        cardIndex,
        icon: isComing(ws) ? 'calendar' : 'folder',
        tag: archived ? 'Archived' : (isComing(ws) ? 'Upcoming' : 'Active'),
        eyebrow: dept ? `${dept} Workspace` : 'TIMETABLE WORKSPACE',
        title: ws.name,
        subtitle: (ws.comingNotes || []).join(' · ') || `${dept || 'Department'}${ws.semester ? ` · ${ws.semester} Semester` : ''}`,
        hero: [
          { icon: 'grid', label: 'Classes', value: n },
          { icon: 'users', label: 'Shared', value: shared }
        ],
        strip: [
          { icon: 'calendar', label: 'Semester', value: ws.semester || '—' },
          { icon: 'layers', label: 'Year', value: ws.academicYear || '—' }
        ],
        owner: ws.ownerName || 'Coordinator',
        footMeta: stamp ? `Updated ${when(stamp)}` : 'Workspace'
      });
    }

    _pageHtml() {
      const p = this.page;
      const ws = p.workspace;
      const drafts = p.drafts;
      const ready = drafts.filter(d => !d.isEmpty).length;
      const edited = drafts.filter(d => d.edited).length;
      const summary = p.isMain
        ? `${drafts.length} classes · ${edited} edited`
        : `${drafts.length} ${drafts.length === 1 ? 'class' : 'classes'} · ${ready} ready${ready < drafts.length ? `, ${drafts.length - ready} still empty` : ''}`;
      const canPublishNow = p.isMain ? edited > 0 : ready > 0;
      return `
        <button type="button" class="tt-hub-back" data-back><re-icon icon="arrow-left" size="14"></re-icon> Workspaces</button>
        <div class="tt-hub-header">
          <div>
            <h1>${esc(p.isMain ? 'Default Workspace' : ws.name)}</h1>
            <p><code>${esc(ws.trackId || '')}</code>${p.isMain ? ' · Main drafts' : ''} · ${summary}</p>
          </div>
          <div class="tt-hub-actions">
            ${p.canStructure && !p.isMain ? '<button type="button" class="btn-out" data-page="add"><re-icon icon="plus" size="14"></re-icon> Add classes</button>' : ''}
            ${drafts.length ? '<button type="button" class="btn-out" data-page="open-all" title="Open every class of this workspace as a tab in the Timetable Matrix"><re-icon icon="grid" size="14"></re-icon> Open all in Matrix</button>' : ''}
            ${drafts.length ? '<button type="button" class="btn-out" data-page="export" title="Export every class in this workspace as a single Shareable XLSX workbook (one tab per class)"><re-icon icon="download" size="14"></re-icon> Export</button>' : ''}
            ${p.canAutogen && !p.isMain && drafts.length ? '<button type="button" class="btn-out" data-page="autogen"><re-icon icon="sparkles" size="14"></re-icon> AutoGen</button>' : ''}
            ${p.canShare ? '<button type="button" class="btn-out" data-page="share"><re-icon icon="users" size="14"></re-icon> Share</button>' : ''}
            <button type="button" class="btn-out" data-page="details"><re-icon icon="info-circle" size="14"></re-icon> Details</button>
            ${p.canPublish ? `<button type="button" class="btn-pri" data-page="publish" ${canPublishNow ? '' : 'disabled'} title="${canPublishNow ? '' : (p.isMain ? 'No class was edited' : 'Every draft is still empty')}"><re-icon icon="${isComing(ws) ? 'send' : 'rocket'}" size="14"></re-icon> ${isComing(ws) ? 'Submit to HoD' : 'Publish'}</button>` : ''}
          </div>
        </div>
        ${(() => {
          if (!drafts.length) {
            return '<div class="tt-hub-empty is-entering"><b>No classes in this workspace</b><span>Add classes to start their drafts.</span></div>';
          }
          let cardIdx = 0;
          return groupDraftsByBatch(drafts).map((g, gi) => {
            const label = g.key ? `BATCH ${g.key}` : 'NO BATCH';
            const countLabel = `${g.items.length} ${g.items.length === 1 ? 'CLASS' : 'CLASSES'}`;
            return `
              <section class="tt-hub-batch-grp is-entering" style="--tt-grp-i:${Number(gi)};">
                <h2 class="tt-hub-batch-gl">${esc(label)} · ${countLabel}</h2>
                <div class="tt-hub-batch-grid">${g.items.map(({ draft, meta }) => this._draftCardHtml(draft, meta, cardIdx++)).join('')}</div>
              </section>`;
          }).join('');
        })()}`;
    }

    _draftMenuHtml(d) {
      const p = this.page;
      const cid = esc(d.classId);
      const cname = esc(d.className);
      const item = (key, label, icon, cls = '') =>
        `<button type="button" class="tt-card-action ${cls}" data-draft-action="${key}" data-class-id="${cid}" data-class-name="${cname}" role="menuitem"><re-icon icon="${icon}" size="16"></re-icon><span>${label}</span></button>`;
      return `
        <div class="tt-card-menu-wrap">
          <button type="button" class="tt-card-menu-btn" aria-label="Draft actions for ${cname}" aria-haspopup="menu" aria-expanded="false"><re-icon icon="more-vertical" size="18"></re-icon></button>
          <div class="tt-card-dropdown" role="menu" hidden>
            ${item('open', 'Open', 'external-link')}
            ${p.canShare ? item('share', 'Share', 'users') : ''}
            ${item('details', 'Details', 'info-circle')}
            ${p.canStructure && !p.isMain ? `<div class="tt-card-menu-sep" role="separator"></div>${item('delete', 'Delete', 'trash2', 'is-danger')}` : ''}
          </div>
        </div>`;
    }

    _draftCardHtml(d, meta, cardIndex = 0) {
      const p = this.page;
      const copies = (p.copies || []).filter(c => c.classId === String(d.classId));
      const n = Number(d.slotCount || 0);
      const info = meta || draftMeta(d, new Map(masterClasses().map(c => [String(c._id), c])));
      const batchText = info.batch ? `Batch ${info.batch}` : 'No batch';
      const who = d.isEmpty ? 'Not started' : `${d.updatedByName || 'Updated'} · ${when(d.updatedAt)}`;
      const av = d.isEmpty ? '—' : initialsOf(d.updatedByName || 'U');
      return `
        <article class="tt-hub-draft is-entering" style="--tt-card-i:${Number(cardIndex)};" data-open-draft="${esc(d.className)}" tabindex="0" role="button" aria-label="Open the draft of ${esc(d.className)}">
          <div class="tt-hub-draft-r1">
            <i class="tt-hub-draft-sec" aria-hidden="true">${esc(info.section)}</i>
            <div class="tt-hub-draft-nm">
              <h3>${esc(d.className)}</h3>
              <div class="tt-hub-draft-dp"><code>${esc(d.trackId || '')}</code><span>${esc(d.comingNote || batchText)}</span></div>
            </div>
            ${this._draftMenuHtml(d)}
          </div>
          <div class="tt-hub-draft-tb">
            <div><s>Sessions</s><b>${n}</b></div>
            <div><s>Status</s><div>${draftBadge(d)}</div></div>
            <div class="tt-hub-draft-ad">
              <div class="tt-hub-draft-ad-info">
                <s>${d.isStale ? 'Production changed since draft started' : 'Last activity'}</s>
                <p><i class="tt-hub-draft-av ${d.isEmpty ? 'is-muted' : ''}" aria-hidden="true">${esc(av)}</i><b class="${d.isEmpty ? 'is-muted' : ''}">${esc(who)}</b></p>
              </div>
              ${copies.length && p.canStructure ? `<span class="tt-hub-draft-links">
                <button type="button" class="tt-hub-link" data-copies="${esc(d.classId)}">${copies.length} other ${copies.length === 1 ? 'draft' : 'drafts'}</button>
              </span>` : ''}
            </div>
          </div>
        </article>`;
    }

    // ── Events (one listener on the container, removed with the view) ──

    _closeMenus() {
      if (!this.containerEl) return;
      this.containerEl.querySelectorAll('.tt-card-dropdown').forEach(d => { d.hidden = true; });
      this.containerEl.querySelectorAll('.tt-card-menu-btn[aria-expanded="true"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
      this.containerEl.querySelectorAll('.has-open-menu').forEach(el => el.classList.remove('has-open-menu'));
    }

    _bind() {
      const c = this.containerEl;
      if (c._hubAbort) c._hubAbort.abort();
      c._hubAbort = new AbortController();
      const on = (type, fn) => c.addEventListener(type, e => { if (this._alive()) fn(e); }, { signal: c._hubAbort.signal });
      document.addEventListener('click', e => {
        if (this._alive() && !this.containerEl.hidden && !c.contains(e.target)) this._closeMenus();
      }, { signal: c._hubAbort.signal });
      window.addEventListener('resize', () => {
        if (this._alive() && !this.containerEl.hidden && !this.page && !this.pageLoading) this._syncFilterGlider(false);
      }, { signal: c._hubAbort.signal });
      on('click', e => this._onClick(e));
      on('keydown', e => {
        if (e.key === 'Escape') {
          this._closeMenus();
          if (e.target.id === 'tt-hub-search-input' && this.searchQuery) {
            e.preventDefault();
            this.searchQuery = '';
            e.target.value = '';
            const clr = c.querySelector('#tt-hub-search-clear');
            if (clr) clr.hidden = true;
            clearTimeout(this.searchTimer);
            this.refresh({ filterOnly: true });
            return;
          }
        }
        if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.tt-workspace-card:not(.is-skeleton), .tt-hub-draft:not(.is-skeleton)')) {
          e.preventDefault();
          e.target.click();
        }
      });
      on('input', e => {
        if (e.target.id !== 'tt-hub-search-input') return;
        this.searchQuery = e.target.value;
        const clr = c.querySelector('#tt-hub-search-clear');
        if (clr) clr.hidden = !this.searchQuery;
        clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => {
          this.refresh({ filterOnly: true });
        }, 280);
      });
    }

    _onClick(e) {
      const t = sel => e.target.closest(sel);
      const menuBtn = t('.tt-card-menu-btn');
      const targetDrop = menuBtn ? menuBtn.nextElementSibling : null;
      const wasHidden = targetDrop ? targetDrop.hidden : true;
      this._closeMenus();
      if (menuBtn && targetDrop) {
        targetDrop.hidden = !wasHidden;
        menuBtn.setAttribute('aria-expanded', String(!targetDrop.hidden));
        const host = menuBtn.closest('.tt-workspace-card, .tt-hub-draft');
        if (host) host.classList.toggle('has-open-menu', !targetDrop.hidden);
        return null;
      }
      const act = t('[data-action]');
      if (act) return this._cardAction(act.dataset.action, act.dataset.wsId, act.dataset.wsDefault === '1', act);
      const draftAct = t('[data-draft-action]');
      if (draftAct) return this._draftAction(draftAct.dataset.draftAction, draftAct.dataset.classId, draftAct.dataset.className, draftAct);
      if (t('#tt-hub-search-clear')) {
        this.searchQuery = '';
        const box = this.containerEl.querySelector('#tt-hub-search-input');
        const clr = this.containerEl.querySelector('#tt-hub-search-clear');
        if (box) { box.value = ''; box.focus(); }
        if (clr) clr.hidden = true;
        clearTimeout(this.searchTimer);
        return this.refresh({ filterOnly: true });
      }
      if (t('#btn-create-workspace')) return this.showCreateDialog();
      if (t('#btn-coming-semester')) return this.showComingDialog();
      if (t('[data-retry]')) return this.refresh({ filterOnly: true });
      const filter = t('[data-filter]');
      if (filter) return this._selectFilter(filter.dataset.filter);
      const exportBtn = t('[data-ws-export]');
      if (exportBtn) {
        e.stopPropagation();
        return this._exportWorkspace({
          workspaceId: exportBtn.dataset.wsExport,
          workspaceName: exportBtn.dataset.wsName || '',
          isDefault: exportBtn.dataset.wsDefault === '1',
          button: exportBtn
        });
      }
      const detailsBtn = t('[data-ws-details]');
      if (detailsBtn) {
        e.stopPropagation();
        return this._openWorkspaceDetails({
          workspaceId: detailsBtn.dataset.wsDetails,
          isMain: detailsBtn.dataset.wsDefault === '1'
        });
      }
      if (t('[data-open-main]')) return this.openMain();
      if (t('[data-back]')) {
        this._detailReqSeq++;
        this.page = null;
        this.pageLoading = false;
        this.loading = true;
        // Clear workspace state
        if (window.state) {
          window.state.activeWorkspaceId = null;
          window.state.activeWorkspaceTrackId = null;
        }
        // Sync URL to workspace list
        if (this._alive() && typeof window.syncAddress === 'function') {
          window.syncAddress('grid');
        }
        this.render();
        return this.refresh({ filterOnly: true });
      }
      const copies = t('[data-copies]');
      if (copies) return this.showCopiesDialog(copies.dataset.copies);
      const remove = t('[data-remove]');
      if (remove) return this.removeClass(remove.dataset.remove, remove);
      const pageBtn = t('[data-page]');
      if (pageBtn && !pageBtn.disabled) return this._pageAction(pageBtn.dataset.page, pageBtn);
      const draft = t('[data-open-draft]');
      if (draft) return this.openDraft(draft.dataset.openDraft);
      const card = t('.tt-workspace-card:not(.is-skeleton)');
      if (card && this.currentFilter !== 'archived') return this.openWorkspace(card.dataset.wsId);
      return null;
    }

    /** Opens every class of a workspace (or of the main drafts) as its own tab in the Timetable Matrix. */
    async _openAllInMatrix(ws, isMain, drafts) {
      const names = (drafts || []).map(d => d.className).filter(Boolean);
      if (!names.length) {
        if (typeof dbToast === 'function') dbToast('This workspace has no classes yet.', 'error');
        return null;
      }
      try {
        if (isMain) {
          if (typeof window.openMainDraft !== 'function') return null;
          for (const name of names) await window.openMainDraft(name);
        } else if (typeof window.openAllWorkspaceClassesInMatrix === 'function') {
          await window.openAllWorkspaceClassesInMatrix({
            workspaceId: String(ws._id),
            workspaceName: ws.name || '',
            classNames: names
          });
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t open the classes in the Matrix', 'error', err);
      }
      return null;
    }

    async _cardAction(action, wsId, isDefault = false, btn = null) {
      if (action === 'open') return isDefault ? this.openMain() : this.openWorkspace(wsId);
      const ws = isDefault
        ? ((this.main && this.main.workspace) || { _id: wsId, name: 'Default Workspace', isDefault: true })
        : (this.workspaces.find(w => String(w._id) === String(wsId)) || { _id: wsId, name: 'Workspace' });
      if (action === 'share') {
        if (window.TimetableShare) {
          window.TimetableShare.openShareModal({
            workspaceId: String(ws._id),
            workspaceName: isDefault ? 'Default Workspace' : ws.name
          });
        }
        return null;
      }
      if (action === 'export') {
        return this._exportWorkspace({
          workspaceId: String(ws._id),
          workspaceName: isDefault ? 'Default Workspace' : ws.name,
          isDefault,
          button: btn
        });
      }
      if (action === 'details' || action === 'history') {
        return this._openWorkspaceDetails({
          workspaceId: String(ws._id),
          workspace: ws,
          isMain: isDefault,
          initialTab: action === 'history' ? 'history' : 'details'
        });
      }
      const wsLabel = isDefault ? 'Default Workspace' : ws.name;
      if (action === 'open-all') {
        if (isDefault && this.main) return this._openAllInMatrix(ws, true, this.main.drafts);
        try {
          const res = await get(`/timetable/workspaces/${encodeURIComponent(wsId)}`);
          return this._openAllInMatrix(res.workspace || ws, Boolean(res.workspace && res.workspace.isDefault), res.drafts || []);
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Couldn’t load the classes of this workspace', 'error', err);
          return null;
        }
      }
      if (action === 'rename') {
        if (isDefault) return null;
        const dlg = dialog({
          id: 'tt-rename-ws-modal',
          eyebrow: 'TIMETABLE WORKSPACE',
          title: 'Rename workspace',
          body: `
            <div class="tt-hub-form">
              <div class="fg">
                <label class="fl" for="ws-rename-input"><span>Workspace name <span class="tt-hub-req">*</span></span></label>
                <input type="text" id="ws-rename-input" maxlength="120" value="${esc(ws.name || '')}">
              </div>
              <div class="tt-hub-form-error" role="alert"></div>
            </div>`,
          foot: '<button type="button" class="btn-out" data-close>Cancel</button><button type="button" class="btn-pri" id="tt-rename-ok">Rename</button>'
        });
        const input = dlg.$('#ws-rename-input');
        const okBtn = dlg.$('#tt-rename-ok');
        const fail = msg => { dlg.$('.tt-hub-form-error').textContent = msg; };
        input.select();
        const submit = async () => {
          const name = input.value.trim();
          fail('');
          if (!name) return fail('Enter a workspace name.');
          if (name === String(ws.name || '').trim()) { dlg.close(); return null; }
          const runRename = () => api('PATCH', `/timetable/workspaces/${encodeURIComponent(wsId)}`, { name });
          try {
            if (typeof withBtn === 'function') {
              await withBtn(okBtn, { busy: 'Renaming…', done: 'Renamed', doneMs: 500, onDone: () => dlg.close() }, runRename);
            } else {
              okBtn.disabled = true;
              await runRename();
              dlg.close();
            }
            if (this.page && this.page.workspace && String(this.page.workspace._id) === String(wsId)) await this.reloadPage();
            else await this.refresh();
          } catch (err) {
            if (typeof dbToast === 'function') dbToast('Couldn’t rename the workspace', 'error', err);
            fail(err.message || 'The workspace could not be renamed.');
            okBtn.disabled = false;
          }
          return null;
        };
        okBtn.addEventListener('click', submit);
        input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
        return null;
      }
      if (action === 'delete') {
        const ok = await ask(
          `Permanently delete "${wsLabel}" and all of its class drafts, comments, and history? This cannot be undone.`,
          'Delete workspace',
          'Delete the workspace',
          true
        );
        if (!ok) return null;
        try {
          const runDelete = async () => {
            await api('DELETE', `/timetable/workspaces/${encodeURIComponent(wsId)}`);
            if (typeof window.invalidateTimetableCaches === 'function') window.invalidateTimetableCaches();
          };
          if (typeof withBtn === 'function') {
            await withBtn(btn || null, { busy: 'Deleting…', done: 'Deleted' }, runDelete);
          } else {
            await runDelete();
          }
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Couldn’t complete that action', 'error', err);
        }
        return this.refresh();
      }
      const todo = {
        duplicate: { q: `Copy "${wsLabel}" and its drafts into a new workspace?`, title: 'Duplicate workspace', ok: 'Duplicate', busy: 'Duplicating…', done: 'Duplicated' },
        'clear-all': { q: `Reset all drafts in "${wsLabel}" to empty? All draft slots in this workspace will be cleared.`, title: 'Clear all drafts', ok: 'Clear All', danger: true, busy: 'Clearing…', done: 'Cleared' },
        archive: { q: `Move "${wsLabel}" to Archived? Its drafts are kept and it can be restored.`, title: 'Archive workspace', ok: 'Archive', danger: true, busy: 'Archiving…', done: 'Archived' },
        unarchive: { busy: 'Restoring…', done: 'Restored' }
      }[action];
      if (!todo) return null;
      if (todo.q && !(await ask(todo.q, todo.title, todo.ok, todo.danger))) return null;
      try {
        const runTodo = async () => {
          const res = await api('POST', `/timetable/workspaces/${encodeURIComponent(wsId)}/${action}`);
          if (action === 'clear-all' && typeof window.invalidateTimetableCaches === 'function') {
            window.invalidateTimetableCaches();
          }
          return res;
        };
        if (typeof withBtn === 'function') {
          await withBtn(btn || null, { busy: todo.busy, done: todo.done }, runTodo);
        } else {
          await runTodo();
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast(err?.message || 'Couldn’t complete that action. Give it another try.', 'error');
      }
      return this.refresh();
    }

    _draftAction(action, classId, className, btn = null) {
      const p = this.page;
      if (!p) return null;
      if (action === 'open') return this.openDraft(className);
      if (action === 'share') {
        if (window.TimetableShare) {
          window.TimetableShare.openShareModal({
            workspaceId: String(p.workspace._id),
            workspaceName: p.isMain ? 'Default Workspace' : p.workspace.name,
            classId,
            className
          });
        }
        return null;
      }
      if (action === 'details' || action === 'history') {
        return this._openWorkspaceDetails({
          workspaceId: String(p.workspace._id),
          workspace: p.workspace,
          isMain: Boolean(p.isMain),
          classId,
          className,
          initialTab: action === 'history' ? 'history' : 'details'
        });
      }
      if (action === 'delete') return this.removeClass(classId, btn);
      return null;
    }

    async _exportWorkspace({ workspaceId, workspaceName = '', isDefault = false, button = null } = {}) {
      if (!workspaceId) return null;
      if (typeof window.exportWorkspaceTimetable !== 'function') {
        if (typeof dbToast === 'function') dbToast('Export tool is still loading. Please try again in a moment.', 'warn');
        return null;
      }
      return window.exportWorkspaceTimetable({ workspaceId, workspaceName, isDefault, button });
    }

    _pageAction(key, btn = null) {
      const p = this.page;
      const ws = p.workspace;
      if (key === 'export') {
        return this._exportWorkspace({
          workspaceId: String(ws._id),
          workspaceName: p.isMain ? 'Default Workspace' : ws.name,
          isDefault: Boolean(p.isMain),
          button: btn
        });
      }
      if (key === 'publish') return p.isMain ? this.showPushDialog({ workspaceId: String(ws._id), classes: p.drafts.filter(d => d.edited) }) : this.showPublishDialog();
      if (key === 'details' || key === 'history') {
        return this._openWorkspaceDetails({
          workspaceId: String(ws._id),
          workspace: ws,
          isMain: Boolean(p.isMain),
          initialTab: key === 'history' ? 'history' : 'details'
        });
      }
      if (key === 'open-all') return this._openAllInMatrix(ws, Boolean(p.isMain && p.canStructure), p.drafts);
      if (key === 'add') return this.showAddClassesDialog();
      if (key === 'share') {
        if (window.TimetableShare) window.TimetableShare.openShareModal({ workspaceId: String(ws._id), workspaceName: ws.name });
        return null;
      }
      if (key === 'autogen') {
        window.TTAutogenOpen = { fresh: true, workspaceId: String(ws._id) };
        window.switchTab('autogen');
      }
      return null;
    }

    // ── Opening ──

    async openWorkspace(wsId, opts = {}) {
      const seq = ++this._detailReqSeq;
      if (!opts.silent) {
        this.page = null;
        this.pageLoading = true;
        this.render();
      }
      try {
        const res = await get(`/timetable/workspaces/${encodeURIComponent(wsId)}`);
        if (seq !== this._detailReqSeq) return null;
        const caps = res.capabilities || {};
        if (res.workspace && res.workspace.isDefault && caps.isCoordinator) {
          return this.openMain({ silent: true, seq });
        }
        this.pageLoading = false;
        this.page = {
          workspace: res.workspace,
          drafts: (res.drafts || []).slice().sort(byName),
          isMain: Boolean(res.workspace && res.workspace.isDefault),
          canPublish: Boolean(caps.canSubmit),
          canShare: Boolean(caps.canShare),
          canStructure: Boolean(caps.isCoordinator),
          canAutogen: Boolean(caps.canRunAutogen)
        };
        // Sync workspace state to main state for URL tracking
        if (window.state && res.workspace) {
          window.state.activeWorkspaceId = String(res.workspace._id);
          window.state.activeWorkspaceTrackId = res.workspace.trackId || null;
        }
        // Sync workspace to URL
        if (this._alive() && typeof window.syncAddress === 'function' && !opts.skipUrlSync) {
          window.syncAddress('grid');
        }
        if (this._alive()) this.render();
      } catch (err) {
        if (seq !== this._detailReqSeq) return null;
        this.pageLoading = false;
        if (this._alive() && !this.page) this.render();
        if (typeof dbToast === 'function') dbToast('Couldn’t open the workspace', 'error', err);
      }
      return null;
    }

    async openMain(opts = {}) {
      const seq = opts.seq || ++this._detailReqSeq;
      if (!opts.silent) {
        this.page = null;
        this.pageLoading = true;
        this.render();
      }
      try {
        const res = await get('/timetable/main-drafts');
        if (seq !== this._detailReqSeq) return;
        this.main = res;
        this.pageLoading = false;
        this.page = {
          workspace: res.workspace,
          drafts: (res.drafts || []).slice().sort(byName),
          copies: res.copies || [],
          isMain: true,
          canPublish: true,
          canShare: true,
          canStructure: true,
          canAutogen: false
        };
        // Sync workspace state to main state for URL tracking
        if (window.state && res.workspace) {
          window.state.activeWorkspaceId = String(res.workspace._id);
          window.state.activeWorkspaceTrackId = res.workspace.trackId || null;
        }
        // Sync workspace to URL
        if (this._alive() && typeof window.syncAddress === 'function' && !opts.skipUrlSync) {
          window.syncAddress('grid');
        }
        if (this._alive()) this.render();
      } catch (err) {
        if (seq !== this._detailReqSeq) return;
        this.pageLoading = false;
        if (this._alive() && !this.page) this.render();
        if (typeof dbToast === 'function') dbToast('Couldn’t open the main drafts', 'error', err);
      }
    }

    reloadPage() {
      if (!this.page) return this.refresh({ silent: true });
      return this.page.isMain ? this.openMain({ silent: true }) : this.openWorkspace(this.page.workspace._id, { silent: true });
    }

    openDraft(className) {
      const p = this.page;
      if (p.isMain && p.canStructure) return window.openMainDraft(className);
      return window.openWorkspaceDraft({ workspaceId: String(p.workspace._id), workspaceName: p.workspace.name, className });
    }

    // ── Create, add and remove classes ──

    _departmentClasses() {
      const ids = new Set(((this.main && this.main.drafts) || []).map(d => String(d.classId)));
      const named = new Map(((this.main && this.main.drafts) || []).map(d => [String(d.classId), d.className]));
      const known = masterClasses().filter(c => ids.has(String(c._id)));
      const missing = [...ids].filter(id => !known.some(c => String(c._id) === id)).map(id => ({ _id: id, name: named.get(id), batch: '' }));
      return [...known, ...missing];
    }

    showCreateDialog() {
      const classes = this._departmentClasses();
      const dlg = dialog({
        id: 'tt-create-workspace-modal',
        eyebrow: 'DEVELOPMENT WORKSPACE',
        title: 'New workspace',
        subtitle: 'Create an isolated Development draft space without touching your main drafts.',
        wide: true,
        body: `
          <div class="tt-hub-form">
            <div class="fg">
              <label class="fl" for="ws-input-name"><span>Workspace name <span class="tt-hub-req">*</span></span></label>
              <input type="text" id="ws-input-name" maxlength="120" placeholder="e.g. Sem IV New TT 29 Batch">
            </div>
            <div class="tt-hub-form-row">
              <div class="fg">
                <label class="fl" for="ws-input-semester"><span>Semester</span></label>
                <select id="ws-input-semester"><option value="Odd">Odd Semester</option><option value="Even">Even Semester</option></select>
              </div>
              <div class="fg">
                <label class="fl" for="ws-input-year"><span>Academic year</span><span class="tt-hub-auto-tag" id="ws-year-tag" ${this.currentAcademicYear ? '' : 'hidden'}>Current</span></label>
                <input type="text" id="ws-input-year" maxlength="9" placeholder="e.g. 2026-2027" value="${esc(this.currentAcademicYear || '')}">
              </div>
            </div>
            <div class="fg">
              <div class="tt-hub-picker-bar">
                <span class="fl">Classes <span class="tt-hub-req">*</span></span>
                <div class="tt-hub-picker-tools">
                  <button type="button" class="tt-hub-text-btn" data-pick-toggle>Select all</button>
                  <span class="tt-hub-picked-pill" id="ws-picked-count">0 selected</span>
                </div>
              </div>
              ${classPickerHtml(classes)}
            </div>
            <div class="tt-hub-note"><re-icon icon="info" size="15"></re-icon><span>Each selected class gets a fresh empty Development draft inside this workspace.</span></div>
            <div class="tt-hub-form-error" role="alert"></div>
          </div>`,
        foot: '<button type="button" class="btn-out" data-close>Cancel</button><button type="button" class="btn-pri" id="submit-create-ws">Create workspace</button>'
      });
      const yearInput = dlg.$('#ws-input-year');
      const yearTag = dlg.$('#ws-year-tag');
      const syncYearTag = () => {
        if (!yearTag || !yearInput) return;
        const val = yearInput.value.trim();
        yearTag.hidden = !this.currentAcademicYear || val !== this.currentAcademicYear;
      };
      if (yearInput) {
        let userEditedYear = false;
        yearInput.addEventListener('input', () => {
          userEditedYear = true;
          syncYearTag();
        });
        if (!this.currentAcademicYear) {
          this._fetchCurrentAcademicYear().then(yr => {
            if (yr && yearInput.isConnected && !userEditedYear && !yearInput.value.trim()) {
              yearInput.value = yr;
              syncYearTag();
            }
          });
        }
      }
      const pickedPill = dlg.$('#ws-picked-count');
      const picker = bindClassPicker(dlg.el, ids => {
        if (!pickedPill) return;
        pickedPill.textContent = `${ids.length} selected`;
        pickedPill.classList.toggle('has-selection', ids.length > 0);
      });
      const fail = msg => { dlg.$('.tt-hub-form-error').textContent = msg; };
      dlg.$('#submit-create-ws').addEventListener('click', async e => {
        const name = dlg.$('#ws-input-name').value.trim();
        const classIds = picker.picked();
        fail('');
        if (!name) return fail('Enter a workspace name.');
        if (!classIds.length) return fail('Select at least one class.');
        try {
          await withBtn(e.target, {
            busy: 'Creating workspace…',
            done: 'Created workspace',
            doneMs: 600,
            onDone: () => dlg.close()
          }, async () => {
            const res = await api('POST', '/timetable/workspaces', {
              name, classIds,
              semester: dlg.$('#ws-input-semester').value,
              academicYear: dlg.$('#ws-input-year').value.trim()
            });
            await this.openWorkspace(res.workspace._id);
            return res;
          });
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Unable to create the workspace right now', 'error', err);
          fail(err.message || 'The workspace could not be created.');
        }
        return null;
      });
    }

    /** The coming semesters whose dates are planned. Opening one makes its workspace the first time. */
    showComingDialog() {
      const dlg = dialog({
        id: 'tt-coming-modal',
        eyebrow: 'NEXT SEMESTER',
        title: 'Prepare next semester',
        subtitle: 'The running timetable stays as it is. The new one starts on the first day of the new semester.',
        body: `
          <div class="tt-hub-list">
            ${this.coming.map((c, i) => `<div class="tt-hub-row"><div><b>${esc(c.label)}</b><br><small>${[...new Set(c.classes.map(x => x.note))].map(esc).join('<br>')}</small><br><small>${c.classes.map(x => esc(x.name)).join(', ')}</small></div>
              <button type="button" class="${c.workspaceId ? 'btn-out' : 'btn-pri'}" data-coming="${i}">${c.workspaceId ? 'Open' : 'Start drafts'}</button></div>`).join('')}
          </div>
          <div class="tt-hub-form-error" role="alert"></div>`,
        foot: '<button type="button" class="btn-out" data-close>Close</button>'
      });
      dlg.el.addEventListener('click', async e => {
        const btn = e.target.closest('[data-coming]');
        if (!btn) return;
        const { academicYear, half } = this.coming[Number(btn.dataset.coming)];
        try {
          await withBtn(btn, { busy: 'Opening…', done: 'Opened', doneMs: 400, onDone: () => dlg.close() }, async () => {
            const res = await api('POST', '/timetable/workspaces/coming', { academicYear, half });
            await this.openWorkspace(res.workspace._id);
            this.refresh({ silent: true, skipRender: true });
          });
        } catch (err) {
          dlg.$('.tt-hub-form-error').textContent = err.message || 'The semester could not be opened.';
        }
      });
    }

    showAddClassesDialog() {
      const have = new Set(this.page.drafts.map(d => String(d.classId)));
      const classes = this._departmentClasses().filter(c => !have.has(String(c._id)));
      const dlg = dialog({
        id: 'tt-add-classes-modal',
        eyebrow: 'TIMETABLE WORKSPACE',
        title: 'Add classes',
        body: `${classes.length ? classPickerHtml(classes) : '<div class="tt-hub-note">Every class of your department is already in this workspace.</div>'}<div class="tt-hub-form-error" role="alert"></div>`,
        foot: `<button type="button" class="btn-out" data-close>Cancel</button>${classes.length ? '<button type="button" class="btn-pri" id="tt-add-classes-ok">Add</button>' : ''}`
      });
      const picker = bindClassPicker(dlg.el);
      const ok = dlg.$('#tt-add-classes-ok');
      if (!ok) return;
      ok.addEventListener('click', async () => {
        const classIds = picker.picked();
        if (!classIds.length) { dlg.$('.tt-hub-form-error').textContent = 'Select at least one class.'; return; }
        const runAdd = async () => {
          await api('POST', `/timetable/workspaces/${encodeURIComponent(this.page.workspace._id)}/classes`, { classIds });
          await this.reloadPage();
        };
        try {
          if (typeof withBtn === 'function') {
            await withBtn(ok, { busy: 'Adding…', done: 'Added', doneMs: 600, onDone: () => dlg.close() }, runAdd);
          } else {
            ok.disabled = true;
            await runAdd();
            dlg.close();
          }
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Couldn’t add the classes', 'error', err);
          dlg.$('.tt-hub-form-error').textContent = err.message || 'The classes could not be added.';
          ok.disabled = false;
        }
      });
    }

    async removeClass(classId, btn = null) {
      const d = this.page.drafts.find(x => String(x.classId) === String(classId));
      if (!d) return;
      const label = plain(d.className);
      const ok = await ask(`Remove ${label} from this workspace? Its draft ${d.trackId || ''} in this workspace is deleted. The main draft and Production are not affected.`, 'Remove class', 'Remove', true);
      if (!ok) return;
      try {
        const runRemove = () => api('DELETE', `/timetable/workspaces/${encodeURIComponent(this.page.workspace._id)}/classes/${encodeURIComponent(classId)}`);
        if (typeof withBtn === 'function') {
          await withBtn(btn || null, { busy: 'Removing…', done: 'Removed' }, runRemove);
        } else {
          await runRemove();
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t remove the class from the workspace', 'error', err);
      }
      await this.reloadPage();
    }

    // ── Publish: workspace drafts -> main drafts -> Production ──

    async showPublishDialog() {
      const ws = this.page.workspace;
      // A coming semester has no main drafts to copy into: its drafts go to the HoD from here
      if (isComing(ws)) {
        this.showPushDialog({ workspaceId: String(ws._id), classes: this.page.drafts.filter(d => !d.isEmpty && !DRAFT_STATE[d.state]), step: 'NEXT SEMESTER', single: true });
        return null;
      }
      let plan;
      try {
        plan = await get(`/timetable/workspaces/${encodeURIComponent(ws._id)}/publish-plan`);
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Couldn’t check the workspace drafts for publishing', 'error', err);
        return null;
      }
      const rows = plan.classes || [];
      const usable = r => r.ready && !r.mainLocked;
      const what = r => {
        if (!r.ready) return '<span class="tt-hub-badge">Draft is empty</span>';
        if (r.mainLocked) return '<span class="tt-hub-badge is-wait">Main draft is waiting for approval or go-live</span>';
        if (r.mainSame) return '<span class="tt-hub-badge is-ok">Main draft already has this</span>';
        if (r.mainEmpty) return '<span class="tt-hub-badge is-ok">Copy into the empty main draft</span>';
        return `<select data-mode="${esc(r.classId)}" aria-label="Main draft of ${esc(r.className)}">
          <option value="">Choose…</option>
          <option value="replace">Replace ${esc(r.mainTrackId || 'the main draft')}</option>
          <option value="new">Create a new draft, keep ${esc(r.mainTrackId || 'the present one')}</option>
        </select>`;
      };
      const notReady = rows.filter(r => !r.ready).length;
      const dlg = dialog({
        id: 'tt-publish-ws-modal',
        eyebrow: 'PUBLISH',
        title: `Publish "${ws.name}"`,
        wide: true,
        body: `
          <div class="fg" role="radiogroup" aria-label="Publish destination">
            <span class="fl">Publish to</span>
            <label style="display:flex;gap:8px;align-items:flex-start;margin:6px 0;cursor:pointer;">
              <input type="radio" name="tt-pub-dest" value="draft" checked>
              <span><b>Default draft (Development)</b><br><small>Copy into the main drafts only. Nothing is sent to the HoD.</small></span>
            </label>
            <label style="display:flex;gap:8px;align-items:flex-start;margin:6px 0;cursor:pointer;">
              <input type="radio" name="tt-pub-dest" value="production">
              <span><b>Production</b><br><small>Copy into the main drafts, then submit them to the HoD for approval.</small></span>
            </label>
          </div>
          ${notReady ? `<div class="tt-hub-note">${notReady} of ${rows.length} drafts are still empty and stay in the workspace.</div>` : ''}
          <div class="tt-hub-table-wrap"><table class="table tt-hub-table">
            <thead><tr><th></th><th>Class</th><th>Workspace draft</th><th>Main draft</th><th>On publish</th></tr></thead>
            <tbody>${rows.map(r => `
              <tr>
                <td><input type="checkbox" data-row="${esc(r.classId)}" ${usable(r) ? 'checked' : 'disabled'} aria-label="Publish ${esc(r.className)}"></td>
                <td><b>${esc(r.className)}</b></td>
                <td><code>${esc(r.trackId || '')}</code><br><small>${r.slotCount} sessions</small></td>
                <td><code>${esc(r.mainTrackId || '')}</code><br><small>${r.mainEmpty ? 'Empty' : `${r.mainSlotCount} sessions`}</small></td>
                <td>${what(r)}</td>
              </tr>`).join('')}</tbody>
          </table></div>
          <div class="tt-hub-form-error" role="alert"></div>`,
        foot: `<button type="button" class="btn-out" data-close>Cancel</button><button type="button" class="btn-pri" id="tt-publish-ok" ${rows.some(usable) ? '' : 'disabled'}>Copy to default draft</button>`
      });
      const ok = dlg.$('#tt-publish-ok');
      const fail = msg => { dlg.$('.tt-hub-form-error').textContent = msg; };
      const destination = () => { const r = dlg.$('[name="tt-pub-dest"]:checked'); return r ? r.value : 'draft'; };
      const okLabel = () => (destination() === 'production' ? 'Copy and continue' : 'Copy to default draft');
      dlg.$$('[name="tt-pub-dest"]').forEach(r => r.addEventListener('change', () => { ok.textContent = okLabel(); }));
      ok.addEventListener('click', async () => {
        fail('');
        const toProduction = destination() === 'production';
        const afterCopy = res => {
          if (toProduction) {
            this.showPushDialog({ workspaceId: res.mainWorkspaceId, classes: res.published, step: 'PUBLISH · STEP 2 OF 2' });
          } else {
            if (typeof dbToast === 'function') dbToast(`${(res.published || []).length} draft(s) copied into the default draft.`, 'success');
            this.reloadPage();
          }
        };
        const classes = dlg.$$('[data-row]:checked').map(box => {
          const sel = dlg.$(`[data-mode="${box.dataset.row}"]`);
          return { classId: box.dataset.row, ...(sel ? { mode: sel.value } : {}) };
        });
        if (!classes.length) return fail('Select at least one class.');
        const open = classes.filter(c => c.mode === '');
        if (open.length) {
          return fail(`Choose to replace or create a new draft for: ${open.map(c => (rows.find(r => r.classId === c.classId) || {}).className).join(', ')}.`);
        }
        const runPublish = async () => {
          const res = await api('POST', `/timetable/workspaces/${encodeURIComponent(ws._id)}/publish`, { classes }, { timeout: 120000, retries: 1 });
          if (typeof window.invalidateTimetableCaches === 'function') window.invalidateTimetableCaches();
          return res;
        };
        try {
          if (typeof withBtn === 'function') {
            await withBtn(ok, {
              busy: 'Copying…',
              done: 'Copied',
              doneMs: 600,
              onDone: (res) => {
                dlg.close();
                afterCopy(res);
              }
            }, runPublish);
          } else {
            ok.disabled = true;
            ok.textContent = 'Copying…';
            const res = await runPublish();
            dlg.close();
            afterCopy(res);
          }
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Couldn’t copy the drafts into the main drafts', 'error', err);
          const rawMsg = String((err && err.message) || '');
          const cleanMsg = /failed to fetch|networkerror|load failed/i.test(rawMsg)
            ? 'Connection to the server was interrupted while copying drafts. Please try again.'
            : (rawMsg || 'The drafts could not be copied.');
          fail(cleanMsg);
          ok.disabled = false;
          ok.textContent = okLabel();
        }
        return null;
      });
      return null;
    }

    /** The push of main drafts to Production: checks, effective date, HoD approval. */
    showPushDialog({ workspaceId, classes, step = 'PUBLISH', single = false }) {
      const existing = document.getElementById('tt-push-modal');
      if (existing) existing.remove();
      const drafts = Array.isArray(classes) ? classes : [];
      const classIds = drafts.map(c => String(c.classId));
      const stepText = 'Step 2 of 2';

      const backdrop = document.createElement('div');
      backdrop.id = 'tt-push-modal';
      backdrop.className = 'modal-bg open tt-pub-backdrop';
      backdrop.dataset.pop = 'lg';
      backdrop.innerHTML = `
        <div class="tt-pub-modal" role="dialog" aria-modal="true" aria-labelledby="tt-pub-ttl">
          <header class="tt-pub-hd mp-hd">
            <div>
              ${single ? '' : `<div class="tt-pub-steps" aria-label="${esc(stepText)}"><i></i><i></i><span>${esc(stepText)}</span></div>`}
              <h2 class="mp-ttl" id="tt-pub-ttl">Push drafts to Production</h2>
              <p>The HoD reviews the drafts you select. Each class gets its live Production ID (TR-PTT) once approved and deployed.</p>
            </div>
            <button type="button" class="tt-pub-x mp-x" id="tt-pub-close" data-close aria-label="Close">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </header>
          <div id="tt-push-controls" class="tt-pub-bd-host mp-bd"></div>
          <footer class="tt-pub-ft mp-ft">
            <button type="button" class="tt-pub-btn ghost" id="tt-pub-later" data-close>Later</button>
            <button type="button" class="tt-pub-btn" id="tt-push-recheck">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7M21 4v5h-5"/></svg>
              Re-check
            </button>
            <span class="tt-pub-sp"></span>
            <button type="button" class="tt-pub-btn pri" id="tt-push-ok" disabled><span>${classIds.length ? `Submit ${classIds.length} draft${classIds.length === 1 ? '' : 's'} to HoD` : 'Select a draft'}</span></button>
          </footer>
          <div class="tt-pub-done" data-pop-wide>
            <div class="tt-pub-done-ok">&#10003;</div>
            <h2>Sent to the HoD</h2>
            <p id="tt-pub-done-msg"></p>
            <button type="button" class="tt-pub-btn pri" id="tt-pub-done-btn" data-close>Done</button>
          </div>
        </div>
      `;

      const modalCard = backdrop.querySelector('.tt-pub-modal');
      const ok = backdrop.querySelector('#tt-push-ok');
      const okLabel = ok.querySelector('span');
      const recheckBtn = backdrop.querySelector('#tt-push-recheck');
      const doneMsg = backdrop.querySelector('#tt-pub-done-msg');
      const doneBtn = backdrop.querySelector('#tt-pub-done-btn');
      let controls = null;
      let submitting = false;
      let submitted = false;

      function closeDialog(shouldReload = false) {
        backdrop.remove();
        if (shouldReload) {
          this.reloadPage().catch(() => {});
        }
      }
      const closeBound = closeDialog.bind(this);

      backdrop.addEventListener('click', e => {
        if (e.target.closest('[data-close]')) closeBound(!submitted);
      });
      document.body.appendChild(backdrop);
      const closeX = backdrop.querySelector('#tt-pub-close');
      if (closeX) closeX.focus();

      const setError = msg => {
        const errEl = backdrop.querySelector('#tt-push-err');
        if (errEl) errEl.textContent = msg || '';
      };

      const sync = st => {
        const selCount = Array.isArray(st?.selectedClassIds) ? st.selectedClassIds.length : classIds.length;
        if (!submitting) {
          ok.disabled = !(st && st.valid && selCount > 0);
          ok.title = st && !st.valid ? (st.reason || '') : '';
          okLabel.textContent = selCount > 0
            ? `Submit ${selCount} draft${selCount === 1 ? '' : 's'} to HoD`
            : 'Select a draft';
        }
      };

      if (window.TimetableApprovals && typeof window.TimetableApprovals.mountSubmitControls === 'function') {
        window.TimetableApprovals.mountSubmitControls(backdrop.querySelector('#tt-push-controls'), {
          workspaceId,
          classIds,
          drafts: drafts.map(c => ({
            classId: String(c.classId),
            className: c.className || '',
            trackId: c.trackId || ''
          })),
          withNoteField: true,
          onChange: sync
        })
          .then(c => {
            controls = c;
            if (c) {
              sync({
                valid: c.isValid(),
                reason: c.getReason(),
                selectedClassIds: typeof c.getSelectedClassIds === 'function' ? c.getSelectedClassIds() : classIds
              });
            }
          })
          .catch(() => {
            setError('Unable to load readiness checks. Please click Re-check or try again.');
          });
      }

      if (recheckBtn) {
        recheckBtn.addEventListener('click', async () => {
          if (!controls || typeof controls.refresh !== 'function' || recheckBtn.disabled) return;
          setError('');
          recheckBtn.classList.add('spin');
          recheckBtn.disabled = true;
          try {
            await controls.refresh();
            const pv = typeof controls.getPreview === 'function' ? controls.getPreview() : null;
            if (pv && Array.isArray(pv.checks) && typeof dbToast === 'function') {
              const passed = pv.checks.filter(c => c.ok).length;
              dbToast(`Checks re-run. ${passed} of ${pv.checks.length} passed.`, 'success');
            }
          } finally {
            recheckBtn.classList.remove('spin');
            recheckBtn.disabled = false;
          }
        });
      }

      ok.addEventListener('click', async () => {
        if (submitting || ok.disabled) return;
        const selectedIds = controls && typeof controls.getSelectedClassIds === 'function'
          ? controls.getSelectedClassIds()
          : classIds;
        if (!selectedIds.length) {
          setError('Select at least one draft to submit.');
          return;
        }
        setError('');
        submitting = true;
        ok.disabled = true;
        okLabel.textContent = 'Submitting…';
        try {
          const msgEl = backdrop.querySelector('#tt-push-message');
          const message = msgEl ? msgEl.value.trim() : '';
          const effDate = controls ? controls.getDate() : '';
          await api('POST', `/timetable/workspaces/${encodeURIComponent(workspaceId)}/submit`, {
            classIds: selectedIds,
            effectiveDate: effDate,
            ...(message ? { message } : {})
          }, { timeout: 120000 });
          submitted = true;
          const dateLabel = controls && typeof controls.getFormattedDate === 'function'
            ? controls.getFormattedDate()
            : effDate;
          if (doneMsg) {
            doneMsg.textContent = `${selectedIds.length} draft${selectedIds.length === 1 ? '' : 's'} will go live from ${dateLabel} once approved. Each class gets its TR-PTT ID on deployment.`;
          }
          if (modalCard) modalCard.classList.add('sent');
          if (doneBtn) doneBtn.focus();
          this.reloadPage().catch(() => {});
        } catch (err) {
          submitting = false;
          if (typeof dbToast === 'function') dbToast('Could not submit the drafts for approval', 'error', err);
          setError(err.message || 'Submission failed. Please try again.');
          ok.disabled = false;
          okLabel.textContent = `Submit ${selectedIds.length} draft${selectedIds.length === 1 ? '' : 's'} to HoD`;
        }
      });
    }

    // ── Other main drafts of a class ──

    showCopiesDialog(classId) {
      const d = this.page.drafts.find(x => String(x.classId) === String(classId));
      const copies = (this.page.copies || []).filter(c => c.classId === String(classId));
      const dlg = dialog({
        id: 'tt-copies-modal',
        eyebrow: 'MAIN DRAFTS',
        title: d ? d.className : 'Drafts',
        body: `
          <div class="tt-hub-list">
            <div class="tt-hub-row"><div><code>${esc((d && d.trackId) || '')}</code> <span class="tt-hub-badge is-ok">Main draft</span><br><small>${Number((d && d.slotCount) || 0)} sessions</small></div></div>
            ${copies.map(c => `<div class="tt-hub-row"><div><code>${esc(c.trackId)}</code><br><small>${c.slotCount} sessions · ${esc(c.reason)} · ${esc(when(c.savedAt))}</small></div>
              <button type="button" class="btn-out" data-activate="${esc(c.trackId)}">Make main draft</button></div>`).join('')}
          </div>
          <div class="tt-hub-form-error" role="alert"></div>`,
        foot: '<button type="button" class="btn-out" data-close>Close</button>'
      });
      dlg.el.addEventListener('click', async e => {
        const btn = e.target.closest('[data-activate]');
        if (!btn) return;
        const runActivate = async () => {
          await api('POST', `/timetable/main-drafts/${encodeURIComponent(classId)}/activate`, { trackId: btn.dataset.activate });
          if (typeof window.invalidateTimetableCaches === 'function') window.invalidateTimetableCaches();
          await this.openMain();
        };
        try {
          if (typeof withBtn === 'function') {
            await withBtn(btn, { busy: 'Activating…', done: 'Activated', doneMs: 600, onDone: () => dlg.close() }, runActivate);
          } else {
            btn.disabled = true;
            await runActivate();
            dlg.close();
          }
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Couldn’t switch the main draft', 'error', err);
          dlg.$('.tt-hub-form-error').textContent = err.message || 'The draft could not be switched.';
          btn.disabled = false;
        }
      });
    }

    // ── Details Drawer (Details / Clashes / Shared Users / History / Versions) ──

    _openWorkspaceDetails({ workspaceId, workspace = null, isMain = false, classId = '', className = '', initialTab = 'details' } = {}) {
      const targetId = String(workspaceId || workspace?._id || '');
      if (!targetId) return null;
      const resolvedWs = workspace || (isMain && this.main?.workspace) || this.workspaces.find(w => String(w._id) === targetId) || (this.page?.workspace && String(this.page.workspace._id) === targetId ? this.page.workspace : null);
      if (!window.WorkspaceDetails) {
        if (typeof dbToast === 'function') dbToast('Workspace details module is still loading.', 'error');
        return null;
      }
      window.WorkspaceDetails.open({
        workspaceId: targetId,
        workspace: resolvedWs,
        isMain: Boolean(isMain || resolvedWs?.isDefault),
        classId,
        className,
        initialTab,
        onOpenShare: (shareWs, onClosed) => {
          if (window.TimetableShare) {
            window.TimetableShare.openShareModal({
              workspaceId: String(shareWs?._id || targetId),
              workspaceName: (isMain || shareWs?.isDefault) ? 'Default Workspace' : (shareWs?.name || 'Workspace'),
              workspace: shareWs
            });
            const bg = document.getElementById('tt-share-modal-bg');
            if (bg && typeof onClosed === 'function') {
              const obs = new MutationObserver(() => {
                if (bg.hidden || !bg.classList.contains('open')) {
                  obs.disconnect();
                  onClosed();
                }
              });
              obs.observe(bg, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
            }
          }
        },
        onOpenClass: (_clsId, cname) => {
          if (cname) this.openDraft(cname);
        },
        onRestored: async () => {
          if (typeof window.invalidateTimetableCaches === 'function') window.invalidateTimetableCaches();
          if (this.page && String(this.page.workspace?._id) === targetId) {
            await this.reloadPage();
          } else {
            await this.refresh({ filterOnly: true });
          }
        }
      });
      return null;
    }

    async showHistoryDialog(opts = null) {
      const p = (opts && opts.workspace) ? opts : this.page;
      if (!p || !p.workspace) return null;
      return this._openWorkspaceDetails({
        workspaceId: String(p.workspace._id),
        workspace: p.workspace,
        isMain: Boolean(p.isMain),
        classId: opts && opts.classId ? String(opts.classId) : '',
        className: (opts && opts.className) || '',
        initialTab: 'versions'
      });
    }
  }

  window.WorkspaceHubView = WorkspaceHubView;
  window.TTClassPicker = { html: classPickerHtml, bind: bindClassPicker };
})(window, document);
