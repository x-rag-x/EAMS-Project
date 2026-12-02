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

  function toast(msg, type) {
    if (typeof window.showToast === 'function') window.showToast(plain(msg), type || 'info');
  }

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
  function dialog({ id, eyebrow, title, body, foot = '', wide = false }) {
    const old = document.getElementById(id);
    if (old) old.remove();
    const el = document.createElement('div');
    el.id = id;
    el.className = 'modal-bg open tt-hub-dialog';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', title);
    el.innerHTML = `
      <div class="modal ${wide ? 'modal-lg' : 'modal-md'}">
        <div class="modal-hd">
          <div>
            <div class="modal-eyebrow">${esc(eyebrow)}</div>
            <h2 class="modal-title">${esc(title)}</h2>
          </div>
          <button type="button" class="modal-close" data-close aria-label="Close">×</button>
        </div>
        <div class="modal-body">${body}</div>
        <div class="modal-ft">${foot}</div>
      </div>`;
    const onKey = e => { if (e.key === 'Escape') close(); };
    function close() {
      document.removeEventListener('keydown', onKey);
      el.remove();
    }
    el.addEventListener('click', e => { if (e.target.closest('[data-close]')) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(el);
    const first = el.querySelector('input:not([type=checkbox]), select, button:not([data-close])');
    if (first) first.focus();
    return { el, close, $: sel => el.querySelector(sel), $$: sel => Array.from(el.querySelectorAll(sel)) };
  }

  // ── Class picker: whole batches or single classes ──

  function classPickerHtml(classes) {
    if (!classes.length) return '<div class="tt-hub-note">No classes found in your department.</div>';
    const groups = new Map();
    classes.forEach(c => {
      const k = c.batch || 'Other classes';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(c);
    });
    return `<div class="tt-hub-picker">${[...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([batch, list], i) => `
      <fieldset class="tt-hub-batch">
        <label class="tt-hub-batch-hd"><input type="checkbox" data-batch="${i}"> <b>Batch ${esc(batch)}</b> <span>${list.length} ${list.length === 1 ? 'class' : 'classes'}</span></label>
        <div class="tt-hub-batch-list">
          ${list.sort(byName).map(c => `<label><input type="checkbox" data-class="${esc(c._id)}" data-in-batch="${i}"> ${esc(c.name)}</label>`).join('')}
        </div>
      </fieldset>`).join('')}</div>`;
  }

  function bindClassPicker(root, onChange) {
    const sync = () => {
      root.querySelectorAll('[data-batch]').forEach(b => {
        const boxes = Array.from(root.querySelectorAll(`[data-in-batch="${b.dataset.batch}"]`));
        const on = boxes.filter(x => x.checked).length;
        b.checked = on > 0 && on === boxes.length;
        b.indeterminate = on > 0 && on < boxes.length;
      });
      if (onChange) onChange(picked());
    };
    const picked = () => Array.from(root.querySelectorAll('[data-class]:checked')).map(x => x.dataset.class);
    root.addEventListener('change', e => {
      if (e.target.matches('[data-batch]')) {
        root.querySelectorAll(`[data-in-batch="${e.target.dataset.batch}"]`).forEach(x => { x.checked = e.target.checked; });
      }
      if (e.target.matches('[data-batch], [data-class]')) sync();
    });
    return { picked };
  }

  class WorkspaceHubView {
    constructor(containerEl) {
      this.containerEl = typeof containerEl === 'string' ? document.querySelector(containerEl) : containerEl;
      this.workspaces = [];
      this.main = null;          // the main drafts; null when the caller is not the coordinator
      this.currentFilter = 'all'; // all | mine | shared | archived
      this.searchQuery = '';
      this.searchTimer = null;
      this.loading = false;
      this.error = '';
      this.page = null;          // the open workspace: { workspace, drafts, capabilities, isMain, copies }
    }

    async load() {
      if (!this.containerEl) return;
      this._bind();
      const open = window.TTHubOpen;
      window.TTHubOpen = null;
      this.loading = true;
      this.render();
      await this.refresh();
      if (open && open.workspaceId) {
        await this.openWorkspace(open.workspaceId);
        if (open.publish && this.page && this.page.canPublish) this.showPublishDialog();
      }
    }

    /** True while this view is the one on screen (the container is shared by every full-page view). */
    _alive() {
      return Boolean(this.containerEl && this.containerEl.isConnected && window.state && window.state.view === 'hub');
    }

    async refresh() {
      this.loading = true;
      this.error = '';
      try {
        const [list, main] = await Promise.all([
          get(`/timetable/workspaces?${this._query()}`),
          get('/timetable/main-drafts').catch(() => null)
        ]);
        this.workspaces = (list && list.workspaces) || [];
        this.main = main && main.ok ? main : null;
      } catch (err) {
        this.error = err.message || 'Workspaces could not be loaded.';
      } finally {
        this.loading = false;
        if (this._alive()) this.render();
      }
    }

    _query() {
      const p = new URLSearchParams();
      p.set('scope', { mine: 'mine', shared: 'shared', archived: 'archived' }[this.currentFilter] || 'dept');
      if (this.searchQuery.trim()) p.set('q', this.searchQuery.trim());
      return p.toString();
    }

    // ── Rendering ──

    render() {
      if (!this.containerEl) return;
      this.containerEl.innerHTML = `<div class="tt-hub">${this.page ? this._pageHtml() : this._listHtml()}</div>`;
    }

    _listHtml() {
      const pill = (key, label) => `<button type="button" class="tt-hub-filter-btn ${this.currentFilter === key ? 'is-active' : ''}" data-filter="${key}" aria-pressed="${this.currentFilter === key}">${label}</button>`;
      return `
        <div class="tt-hub-header">
          <div>
            <h1>Workspaces</h1>
            <p>Each workspace keeps its own drafts of the classes you add to it.</p>
          </div>
          ${this.main ? '<button type="button" class="btn-pri" id="btn-create-workspace"><re-icon icon="plus" size="16"></re-icon> New Workspace</button>' : ''}
        </div>
        ${this.main ? this._mainCardHtml() : ''}
        <div class="tt-hub-filter-bar">
          <div class="tt-hub-pills">${pill('all', 'All')}${pill('mine', 'Mine')}${pill('shared', 'Shared with me')}${pill('archived', 'Archived')}</div>
          <input type="search" id="tt-hub-search-input" placeholder="Search workspaces, track IDs..." value="${esc(this.searchQuery)}" aria-label="Search workspaces">
        </div>
        ${this.loading ? '<div class="tt-hub-empty">Loading workspaces...</div>'
          : this.error ? `<div class="tt-hub-empty is-error">${esc(this.error)} <button type="button" class="btn-out" data-retry>Try again</button></div>`
          : this.workspaces.length ? `<div class="tt-hub-grid">${this.workspaces.map(w => this._cardHtml(w)).join('')}</div>`
          : `<div class="tt-hub-empty"><b>No workspaces found</b><span>${this.searchQuery ? 'Nothing matches your search.' : 'Create a workspace to prepare a new timetable without touching the main drafts.'}</span></div>`}`;
    }

    _mainCardHtml() {
      const drafts = this.main.drafts || [];
      const edited = drafts.filter(d => d.edited).length;
      return `
        <button type="button" class="tt-hub-main-card" data-open-main>
          <span class="tt-hub-main-ico"><re-icon icon="layout" size="20"></re-icon></span>
          <span class="tt-hub-main-text">
            <b>Development · main drafts</b>
            <span>${drafts.length} ${drafts.length === 1 ? 'class' : 'classes'} · ${edited} edited · opened by the Development toggle</span>
          </span>
          <span class="tt-hub-open">Open →</span>
        </button>`;
    }

    _cardHtml(ws) {
      const n = (ws.classIds || []).length;
      const id = esc(ws._id);
      const archived = ws.status === 'archived';
      const action = (key, label, cls) => `<button type="button" class="tt-card-action ${cls || ''}" data-action="${key}" data-ws-id="${id}" role="menuitem">${label}</button>`;
      return `
        <div class="tt-workspace-card" data-ws-id="${id}" tabindex="0" role="button" aria-label="Open workspace ${esc(ws.name)}">
          <div class="tt-hub-card-top">
            <div>
              <h3>${esc(ws.name)}</h3>
              <code>${esc(ws.trackId || '')}</code>
            </div>
            <div class="tt-card-menu-wrap">
              <button type="button" class="tt-card-menu-btn" aria-label="Workspace actions" aria-haspopup="menu"><re-icon icon="more-horizontal" size="18"></re-icon></button>
              <div class="tt-card-dropdown" role="menu" hidden>
                ${archived ? action('unarchive', 'Restore workspace') : action('open', 'Open workspace') + action('duplicate', 'Duplicate') + action('archive', 'Delete (archive)', 'is-danger')}
              </div>
            </div>
          </div>
          <div class="tt-hub-card-meta">${esc(ws.deptName || 'Department')}${ws.semester ? ` · ${esc(ws.semester)} Semester` : ''}</div>
          <span class="tt-hub-badge">${n} ${n === 1 ? 'class' : 'classes'}</span>
          <div class="tt-hub-card-foot"><span>Updated ${esc(when(ws.lastActivityAt || ws.updatedAt))}</span><span class="tt-hub-open">Open →</span></div>
        </div>`;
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
            <h1>${esc(p.isMain ? 'Development · main drafts' : ws.name)}</h1>
            <p><code>${esc(ws.trackId || '')}</code> · ${summary}</p>
          </div>
          <div class="tt-hub-actions">
            ${p.canStructure && !p.isMain ? '<button type="button" class="btn-out" data-page="add"><re-icon icon="plus" size="14"></re-icon> Add classes</button>' : ''}
            ${p.canAutogen && !p.isMain && drafts.length ? '<button type="button" class="btn-out" data-page="autogen"><re-icon icon="sparkles" size="14"></re-icon> AutoGen</button>' : ''}
            ${p.canShare ? '<button type="button" class="btn-out" data-page="share"><re-icon icon="users" size="14"></re-icon> Share</button>' : ''}
            <button type="button" class="btn-out" data-page="history"><re-icon icon="history" size="14"></re-icon> History</button>
            ${p.canPublish ? `<button type="button" class="btn-pri" data-page="publish" ${canPublishNow ? '' : 'disabled'} title="${canPublishNow ? '' : (p.isMain ? 'No class was edited' : 'Every draft is still empty')}"><re-icon icon="rocket" size="14"></re-icon> Publish</button>` : ''}
          </div>
        </div>
        ${drafts.length ? `<div class="tt-hub-grid">${drafts.map(d => this._draftCardHtml(d)).join('')}</div>`
          : `<div class="tt-hub-empty"><b>No classes in this workspace</b><span>Add classes to start their drafts.</span></div>`}`;
    }

    _draftCardHtml(d) {
      const p = this.page;
      const copies = (p.copies || []).filter(c => c.classId === String(d.classId));
      const n = Number(d.slotCount || 0);
      return `
        <div class="tt-hub-draft" data-open-draft="${esc(d.className)}" tabindex="0" role="button" aria-label="Open the draft of ${esc(d.className)}">
          <div class="tt-hub-card-top">
            <div>
              <h3>${esc(d.className)}</h3>
              <code>${esc(d.trackId || '')}</code>
            </div>
            ${draftBadge(d)}
          </div>
          <div class="tt-hub-card-meta">${n} ${n === 1 ? 'session' : 'sessions'}${d.isStale ? ' · Production changed since this draft was started' : ''}</div>
          <div class="tt-hub-card-foot">
            <span>${d.isEmpty ? 'Not started' : `${esc(d.updatedByName || '')} ${esc(when(d.updatedAt))}`}</span>
            <span class="tt-hub-draft-links">
              ${copies.length && p.canStructure ? `<button type="button" class="tt-hub-link" data-copies="${esc(d.classId)}">${copies.length} other ${copies.length === 1 ? 'draft' : 'drafts'}</button>` : ''}
              ${p.canStructure && !p.isMain ? `<button type="button" class="tt-hub-link is-danger" data-remove="${esc(d.classId)}">Remove</button>` : ''}
              <span class="tt-hub-open">Open matrix →</span>
            </span>
          </div>
        </div>`;
    }

    // ── Events (one listener on the container, removed with the view) ──

    _bind() {
      const c = this.containerEl;
      if (c._hubAbort) c._hubAbort.abort();
      c._hubAbort = new AbortController();
      const on = (type, fn) => c.addEventListener(type, e => { if (this._alive()) fn(e); }, { signal: c._hubAbort.signal });
      on('click', e => this._onClick(e));
      on('keydown', e => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.tt-workspace-card, .tt-hub-draft')) {
          e.preventDefault();
          e.target.click();
        }
      });
      on('input', e => {
        if (e.target.id !== 'tt-hub-search-input') return;
        this.searchQuery = e.target.value;
        clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => this.refresh().then(() => {
          const box = c.querySelector('#tt-hub-search-input');
          if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
        }), 300);
      });
    }

    _onClick(e) {
      const t = sel => e.target.closest(sel);
      const menuBtn = t('.tt-card-menu-btn');
      this.containerEl.querySelectorAll('.tt-card-dropdown').forEach(d => { if (!menuBtn || d !== menuBtn.nextElementSibling) d.hidden = true; });
      if (menuBtn) { menuBtn.nextElementSibling.hidden = !menuBtn.nextElementSibling.hidden; return; }
      const act = t('.tt-card-action');
      if (act) return this._cardAction(act.dataset.action, act.dataset.wsId);
      if (t('#btn-create-workspace')) return this.showCreateDialog();
      if (t('[data-retry]')) return this.refresh();
      const filter = t('[data-filter]');
      if (filter) { this.currentFilter = filter.dataset.filter; return this.refresh(); }
      if (t('[data-open-main]')) return this.openMain();
      if (t('[data-back]')) { this.page = null; this.render(); return this.refresh(); }
      const copies = t('[data-copies]');
      if (copies) return this.showCopiesDialog(copies.dataset.copies);
      const remove = t('[data-remove]');
      if (remove) return this.removeClass(remove.dataset.remove);
      const pageBtn = t('[data-page]');
      if (pageBtn && !pageBtn.disabled) return this._pageAction(pageBtn.dataset.page);
      const draft = t('[data-open-draft]');
      if (draft) return this.openDraft(draft.dataset.openDraft);
      const card = t('.tt-workspace-card');
      if (card && this.currentFilter !== 'archived') return this.openWorkspace(card.dataset.wsId);
      return null;
    }

    async _cardAction(action, wsId) {
      if (action === 'open') return this.openWorkspace(wsId);
      const ws = this.workspaces.find(w => String(w._id) === String(wsId)) || {};
      const todo = {
        duplicate: { q: `Copy "${ws.name}" and its drafts into a new workspace?`, title: 'Duplicate workspace', ok: 'Duplicate', done: 'Workspace duplicated.' },
        archive: { q: `Move "${ws.name}" to Archived? Its drafts are kept and it can be restored.`, title: 'Delete workspace', ok: 'Archive', danger: true, done: 'Workspace archived.' },
        unarchive: { done: 'Workspace restored.' }
      }[action];
      if (!todo) return null;
      if (todo.q && !(await ask(todo.q, todo.title, todo.ok, todo.danger))) return null;
      try {
        await api('POST', `/timetable/workspaces/${encodeURIComponent(wsId)}/${action}`);
        toast(todo.done, 'success');
      } catch (err) {
        toast(err.message || 'That did not work.', 'error');
      }
      return this.refresh();
    }

    _pageAction(key) {
      const p = this.page;
      const ws = p.workspace;
      if (key === 'publish') return p.isMain ? this.showPushDialog({ workspaceId: String(ws._id), classes: p.drafts.filter(d => d.edited) }) : this.showPublishDialog();
      if (key === 'history') return this.showHistoryDialog();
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

    async openWorkspace(wsId) {
      try {
        const res = await get(`/timetable/workspaces/${encodeURIComponent(wsId)}`);
        const caps = res.capabilities || {};
        if (res.workspace && res.workspace.isDefault && caps.isCoordinator) return this.openMain();
        this.page = {
          workspace: res.workspace,
          drafts: (res.drafts || []).slice().sort(byName),
          isMain: Boolean(res.workspace && res.workspace.isDefault),
          canPublish: Boolean(caps.canSubmit),
          canShare: Boolean(caps.canShare),
          canStructure: Boolean(caps.isCoordinator),
          canAutogen: Boolean(caps.canRunAutogen)
        };
        if (this._alive()) this.render();
      } catch (err) {
        toast(err.message || 'The workspace could not be opened.', 'error');
      }
      return null;
    }

    async openMain() {
      try {
        const res = await get('/timetable/main-drafts');
        this.main = res;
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
        if (this._alive()) this.render();
      } catch (err) {
        toast(err.message || 'The main drafts could not be opened.', 'error');
      }
    }

    reloadPage() {
      if (!this.page) return this.refresh();
      return this.page.isMain ? this.openMain() : this.openWorkspace(this.page.workspace._id);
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
        eyebrow: 'TIMETABLE WORKSPACE',
        title: 'New workspace',
        wide: true,
        body: `
          <div class="tt-hub-form">
            <div class="fg"><label class="fl" for="ws-input-name">Workspace name *</label>
              <input type="text" id="ws-input-name" maxlength="120" placeholder="e.g. Sem IV New TT 29 Batch"></div>
            <div class="tt-hub-form-row">
              <div class="fg"><label class="fl" for="ws-input-semester">Semester</label>
                <select id="ws-input-semester"><option value="Odd">Odd Semester</option><option value="Even">Even Semester</option></select></div>
              <div class="fg"><label class="fl" for="ws-input-year">Academic year</label>
                <input type="text" id="ws-input-year" maxlength="9" placeholder="e.g. 2026-2027"></div>
            </div>
            <div class="fg"><span class="fl">Classes * <small id="ws-picked-count">None selected</small></span>${classPickerHtml(classes)}</div>
            <div class="tt-hub-note">Each class gets a new empty draft that stays inside this workspace.</div>
            <div class="tt-hub-form-error" role="alert"></div>
          </div>`,
        foot: '<button type="button" class="btn-out" data-close>Cancel</button><button type="button" class="btn-pri" id="submit-create-ws">Create workspace</button>'
      });
      const picker = bindClassPicker(dlg.el, ids => {
        dlg.$('#ws-picked-count').textContent = ids.length ? `${ids.length} selected` : 'None selected';
      });
      const fail = msg => { dlg.$('.tt-hub-form-error').textContent = msg; };
      dlg.$('#submit-create-ws').addEventListener('click', async e => {
        const name = dlg.$('#ws-input-name').value.trim();
        const classIds = picker.picked();
        fail('');
        if (!name) return fail('Enter a workspace name.');
        if (!classIds.length) return fail('Select at least one class.');
        e.target.disabled = true;
        e.target.textContent = 'Creating…';
        try {
          const res = await api('POST', '/timetable/workspaces', {
            name, classIds,
            semester: dlg.$('#ws-input-semester').value,
            academicYear: dlg.$('#ws-input-year').value.trim()
          });
          dlg.close();
          toast('Workspace created.', 'success');
          await this.openWorkspace(res.workspace._id);
        } catch (err) {
          fail(err.message || 'The workspace could not be created.');
          e.target.disabled = false;
          e.target.textContent = 'Create workspace';
        }
        return null;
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
        ok.disabled = true;
        try {
          await api('POST', `/timetable/workspaces/${encodeURIComponent(this.page.workspace._id)}/classes`, { classIds });
          dlg.close();
          toast('Classes added.', 'success');
          await this.reloadPage();
        } catch (err) {
          dlg.$('.tt-hub-form-error').textContent = err.message || 'The classes could not be added.';
          ok.disabled = false;
        }
      });
    }

    async removeClass(classId) {
      const d = this.page.drafts.find(x => String(x.classId) === String(classId));
      if (!d) return;
      const label = plain(d.className);
      const ok = await ask(`Remove ${label} from this workspace? Its draft ${d.trackId || ''} in this workspace is deleted. The main draft and Production are not affected.`, 'Remove class', 'Remove', true);
      if (!ok) return;
      try {
        await api('DELETE', `/timetable/workspaces/${encodeURIComponent(this.page.workspace._id)}/classes/${encodeURIComponent(classId)}`);
        toast(`${label} removed.`, 'success');
      } catch (err) {
        toast(err.message || 'The class could not be removed.', 'error');
      }
      await this.reloadPage();
    }

    // ── Publish: workspace drafts -> main drafts -> Production ──

    async showPublishDialog() {
      const ws = this.page.workspace;
      let plan;
      try {
        plan = await get(`/timetable/workspaces/${encodeURIComponent(ws._id)}/publish-plan`);
      } catch (err) {
        return toast(err.message || 'The publish check failed.', 'error');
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
        eyebrow: 'PUBLISH · STEP 1 OF 2',
        title: `Copy "${ws.name}" into the main drafts`,
        wide: true,
        body: `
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
        foot: `<button type="button" class="btn-out" data-close>Cancel</button><button type="button" class="btn-pri" id="tt-publish-ok" ${rows.some(usable) ? '' : 'disabled'}>Copy and continue</button>`
      });
      const ok = dlg.$('#tt-publish-ok');
      const fail = msg => { dlg.$('.tt-hub-form-error').textContent = msg; };
      ok.addEventListener('click', async () => {
        fail('');
        const classes = dlg.$$('[data-row]:checked').map(box => {
          const sel = dlg.$(`[data-mode="${box.dataset.row}"]`);
          return { classId: box.dataset.row, ...(sel ? { mode: sel.value } : {}) };
        });
        if (!classes.length) return fail('Select at least one class.');
        const open = classes.filter(c => c.mode === '');
        if (open.length) {
          return fail(`Choose to replace or create a new draft for: ${open.map(c => (rows.find(r => r.classId === c.classId) || {}).className).join(', ')}.`);
        }
        ok.disabled = true;
        ok.textContent = 'Copying…';
        try {
          const res = await api('POST', `/timetable/workspaces/${encodeURIComponent(ws._id)}/publish`, { classes }, { timeout: 120000 });
          if (typeof window.invalidateTimetableCaches === 'function') window.invalidateTimetableCaches();
          dlg.close();
          toast(`${res.published.length} ${res.published.length === 1 ? 'draft' : 'drafts'} copied into the main drafts.`, 'success');
          this.showPushDialog({ workspaceId: res.mainWorkspaceId, classes: res.published, step: 'PUBLISH · STEP 2 OF 2' });
        } catch (err) {
          fail(err.message || 'The drafts could not be copied.');
          ok.disabled = false;
          ok.textContent = 'Copy and continue';
        }
        return null;
      });
      return null;
    }

    /** The push of main drafts to Production: checks, effective date, HoD approval. */
    showPushDialog({ workspaceId, classes, step = 'PUBLISH' }) {
      const classIds = classes.map(c => String(c.classId));
      const dlg = dialog({
        id: 'tt-push-modal',
        eyebrow: step,
        title: 'Push the main drafts to Production',
        wide: true,
        body: `
          <div class="tt-hub-note">${classes.map(c => `<span class="tt-hub-badge">${esc(c.className)} ${esc(c.trackId || '')}</span>`).join(' ')}</div>
          <p class="tt-hub-text">Goes to the HoD for approval. Once it goes live, each class gets its Production id (TR-PTT).</p>
          <div class="fg"><label class="fl" for="tt-push-message">Message for the HoD</label>
            <input type="text" id="tt-push-message" maxlength="200" placeholder="e.g. Sem IV timetable"></div>
          <div id="tt-push-controls"></div>
          <div class="tt-hub-form-error" role="alert"></div>`,
        foot: '<button type="button" class="btn-out" data-close>Later</button><button type="button" class="btn-pri" id="tt-push-ok" disabled>Submit to HoD</button>'
      });
      const ok = dlg.$('#tt-push-ok');
      let controls = null;
      const sync = st => { ok.disabled = !(st && st.valid); ok.title = st && !st.valid ? (st.reason || '') : ''; };
      if (window.TimetableApprovals && typeof window.TimetableApprovals.mountSubmitControls === 'function') {
        window.TimetableApprovals.mountSubmitControls(dlg.$('#tt-push-controls'), { workspaceId, classIds, onChange: sync })
          .then(c => { controls = c; if (c) sync({ valid: c.isValid(), reason: c.getReason() }); })
          .catch(() => { dlg.$('.tt-hub-form-error').textContent = 'The submit checks could not be loaded.'; });
      }
      dlg.el.addEventListener('click', e => { if (e.target.closest('[data-close]')) this.reloadPage(); });
      ok.addEventListener('click', async () => {
        ok.disabled = true;
        ok.textContent = 'Submitting…';
        try {
          const message = dlg.$('#tt-push-message').value.trim();
          const res = await api('POST', `/timetable/workspaces/${encodeURIComponent(workspaceId)}/submit`, {
            classIds,
            effectiveDate: controls ? controls.getDate() : '',
            ...(message ? { message } : {})
          }, { timeout: 120000 });
          dlg.close();
          toast(`Submitted to the HoD${res.commit && res.commit.trackId ? ` (${res.commit.trackId})` : ''}.`, 'success');
          await this.reloadPage();
        } catch (err) {
          dlg.$('.tt-hub-form-error').textContent = err.message || 'The submit failed.';
          ok.disabled = false;
          ok.textContent = 'Submit to HoD';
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
        btn.disabled = true;
        try {
          await api('POST', `/timetable/main-drafts/${encodeURIComponent(classId)}/activate`, { trackId: btn.dataset.activate });
          if (typeof window.invalidateTimetableCaches === 'function') window.invalidateTimetableCaches();
          dlg.close();
          toast(`${btn.dataset.activate} is now the main draft.`, 'success');
          await this.openMain();
        } catch (err) {
          dlg.$('.tt-hub-form-error').textContent = err.message || 'The draft could not be switched.';
          btn.disabled = false;
        }
      });
    }

    // ── History ──

    async showHistoryDialog() {
      const p = this.page;
      const wsId = encodeURIComponent(p.workspace._id);
      const nameOf = new Map(p.drafts.map(d => [String(d.classId), d.className]));
      const dlg = dialog({
        id: 'tt-ws-history-modal',
        eyebrow: 'VERSION HISTORY',
        title: p.isMain ? 'Development · main drafts' : p.workspace.name,
        wide: true,
        body: '<div class="tt-hub-list" id="tt-ws-history">Loading versions...</div><div class="tt-hub-form-error" role="alert"></div>',
        foot: '<button type="button" class="btn-out" data-close>Close</button>'
      });
      const load = async () => {
        const box = dlg.$('#tt-ws-history');
        try {
          const res = await get(`/timetable/workspaces/${wsId}/versions?limit=50`);
          const versions = res.versions || [];
          box.innerHTML = versions.length ? versions.map(v => {
            const st = v.stats || {};
            return `<div class="tt-hub-row"><div>
                <b>${esc(v.label || when(v.startedAt))}</b> ${v.pinned ? '<span class="tt-hub-badge is-ok">Saved</span>' : ''}<br>
                <small>${esc(when(v.startedAt))} · ${esc((v.authors || []).map(a => a.name).filter(Boolean).join(', '))} · ${Number(st.added || 0)} added, ${Number(st.changed || 0)} changed, ${Number(st.removed || 0)} removed</small><br>
                <small>${(v.classIds || []).map(id => esc(nameOf.get(String(id)) || '')).filter(Boolean).join(', ')}</small></div>
              ${p.canStructure ? `<span class="tt-hub-draft-links">${(v.classIds || []).filter(id => nameOf.has(String(id))).map(id => `<button type="button" class="tt-hub-link" data-restore="${esc(v._id)}" data-class="${esc(id)}">Restore ${esc(nameOf.get(String(id)))}</button>`).join('')}</span>` : ''}
            </div>`;
          }).join('') : '<div class="tt-hub-note">No changes were saved here yet.</div>';
        } catch (err) {
          box.textContent = err.message || 'The history could not be loaded.';
        }
      };
      dlg.el.addEventListener('click', async e => {
        const btn = e.target.closest('[data-restore]');
        if (!btn) return;
        const cls = nameOf.get(String(btn.dataset.class));
        if (!(await ask(`Put ${cls} back to this version? The present draft stays in the history.`, 'Restore version', 'Restore'))) return;
        btn.disabled = true;
        try {
          await api('POST', `/timetable/workspaces/${wsId}/versions/${encodeURIComponent(btn.dataset.restore)}/restore`, { scope: 'class', classId: btn.dataset.class });
          if (typeof window.invalidateTimetableCaches === 'function') window.invalidateTimetableCaches();
          toast(`${cls} restored.`, 'success');
          await load();
          await this.reloadPage();
        } catch (err) {
          dlg.$('.tt-hub-form-error').textContent = err.message || 'The version could not be restored.';
          btn.disabled = false;
        }
      });
      await load();
    }
  }

  window.WorkspaceHubView = WorkspaceHubView;
  window.TTClassPicker = { html: classPickerHtml, bind: bindClassPicker };
})(window, document);
