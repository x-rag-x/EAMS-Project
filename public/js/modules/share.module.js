/**
 * public/js/modules/share.module.js
 * Unified EAMS Timetable Sharing, Links, Access Requests, Comments & Live Collaboration Presence
 * (Phase 5 Tasks 5.2, 5.5 — light-green native UI, zero Tailwind/dark overlays, zero localStorage).
 */

(function (window, document) {
  'use strict';

  function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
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
    if (typeof TOKEN !== 'undefined' && TOKEN) return TOKEN;
    return '';
  }

  function toast(msg, kind = 'info') {
    if (typeof showToast === 'function') return showToast(msg, kind);
    if (window.toast && typeof window.toast[kind] === 'function') return window.toast[kind](msg);
    if (window.toast && typeof window.toast.info === 'function') return window.toast.info(msg);
    if (typeof notify === 'function') return notify(msg, kind);
  }

  async function apiReq(method, url, body = null) {
    const headers = { Accept: 'application/json' };
    const token = getAuthToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const opts = { method, headers };
    if (body !== null && !['GET', 'HEAD'].includes(method.toUpperCase())) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || data.message || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = data.code;
      err.data = data;
      throw err;
    }
    return data;
  }

  function formatDateInput(offsetDays = 30) {
    const d = new Date(Date.now() + offsetDays * 86400000);
    return d.toISOString().slice(0, 10);
  }

  function validateEndDateValue(val) {
    if (!val) return { ok: false, error: 'Share expiry date is required (within 90 days).' };
    const chosen = new Date(`${val}T23:59:59.999Z`);
    if (Number.isNaN(chosen.getTime())) return { ok: false, error: 'Invalid expiry date format.' };
    const now = new Date();
    if (chosen <= now) return { ok: false, error: 'Expiry date must be in the future.' };
    if (chosen.getTime() - now.getTime() > 90 * 86400000) {
      return { ok: false, error: 'Maximum share duration is 90 days (Rule SHR-4).' };
    }
    return { ok: true, iso: chosen.toISOString() };
  }

  let activeModal = null;
  let activeCommentsDrawer = null;
  let commentsWsHandler = null;
  let activePresenceSocket = null;
  let currentWorkspaceId = null;
  let currentDraftId = null;
  let currentClassId = null;
  let currentClassName = '';
  const activePeers = new Map();
  let _searchTimer = null;

  function decodeCommentText(val) {
    return String(val == null ? '' : val)
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&amp;/g, '&');
  }

  function closeShareModal() {
    if (activeModal) {
      activeModal.remove();
      activeModal = null;
    }
    document.getElementById('tt-share-modal-bg')?.remove();
  }

  function closeCommentsDrawer() {
    if (commentsWsHandler) {
      window.removeEventListener('timetable:comment-event', commentsWsHandler);
      commentsWsHandler = null;
    }
    if (activeCommentsDrawer) {
      activeCommentsDrawer.remove();
      activeCommentsDrawer = null;
    }
    document.getElementById('tt-comments-modal-bg')?.remove();
  }

  function normalizeLevelLabel(level, share) {
    const l = String(level || 'view').toLowerCase();
    if (share?.kind === 'auto-supporting') return 'Auto-Service (Edit own dept)';
    if (l === 'edit' || l === 'editor') return share?.editorMode === 'fill' ? 'Fill-in' : 'Edit';
    if (l === 'fill') return 'Fill-in';
    if (l === 'comment' || l === 'commenter') return 'Comment';
    return 'View-only';
  }

  function normalizeScopeLabel(s, classMap) {
    if (s.scope === 'fill-in' || s.editorMode === 'fill' || s.level === 'fill') return 'Reserved slots (Fill-in)';
    const ids = [...new Set([...(s.scopeClassIds || []), ...(s.classIds || []), ...(s.classId ? [s.classId] : [])].map(String))];
    if (ids.length > 0) {
      const names = ids.map(id => classMap.get(id)?.name || 'Class').join(', ');
      return `${ids.length} class(es): ${names}`;
    }
    return 'Whole workspace';
  }

  // ── 1. Unified Share Workspace Modal ──

  async function openShareModal(options = {}) {
    const wsId = options.workspaceId || options.workspace?._id || currentWorkspaceId || (window.state?.devWorkspaceId);
    if (!wsId) {
      toast('Open or create a Development workspace before sharing.', 'warn');
      return;
    }
    currentWorkspaceId = String(wsId);
    currentDraftId = options.draftId ? String(options.draftId) : currentDraftId;
    if (options.classId) currentClassId = String(options.classId);
    if (options.className) currentClassName = String(options.className);
    closeShareModal();

    const defaultDate = formatDateInput(30);
    const minDate = formatDateInput(1);
    const maxDate = formatDateInput(90);

    let wsData = options.workspace || null;
    let classes = Array.isArray(options.classes) ? options.classes : [];
    let depts = [];
    try {
      const [wsRes, deptRes] = await Promise.all([
        wsData ? Promise.resolve({ workspace: wsData, drafts: [] }) : apiReq('GET', `/api/timetable/workspaces/${wsId}`),
        apiReq('GET', '/api/departments').catch(() => [])
      ]);
      wsData = wsRes.workspace || wsData || { _id: wsId, name: options.workspaceName || 'Workspace' };
      if (!classes.length && Array.isArray(wsRes.drafts)) {
        classes = wsRes.drafts.map(d => ({ _id: d.classId, name: d.className || 'Class' }));
      }
      if (Array.isArray(deptRes)) depts = deptRes;
      else if (Array.isArray(deptRes?.departments)) depts = deptRes.departments;
      else if (Array.isArray(deptRes?.data)) depts = deptRes.data;
    } catch (err) {
      if (typeof dbToast === 'function') dbToast('Something went wrong while updating sharing. Please try again in a moment.', 'error');
      return;
    }

    if (!classes.length && window._masterData?.classes?.length && Array.isArray(wsData.classIds)) {
      const cSet = new Set(wsData.classIds.map(String));
      classes = window._masterData.classes.filter(c => cSet.has(String(c._id)));
    }
    const classMap = new Map(classes.map(c => [String(c._id), c]));
    const ownerDeptId = String(wsData.deptId || '');
    const availDepts = depts.filter(d => String(d._id) !== ownerDeptId).sort((a, b) => {
      const aSup = (a.category === 'supporting' || a.category === 'service') ? 0 : 1;
      const bSup = (b.category === 'supporting' || b.category === 'service') ? 0 : 1;
      if (aSup !== bSup) return aSup - bSup;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });

    const searchIconSvg = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
    const maxDateLabel = new Date(`${maxDate}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    document.querySelectorAll('#tt-share-modal-bg').forEach(el => el.remove());
    const bg = document.createElement('div');
    bg.id = 'tt-share-modal-bg';
    bg.className = 'modal-bg open tt-wm-modal';
    bg.innerHTML = `
      <div class="mod" style="max-width:680px;">
        <div class="mh">
          <div class="mh-ico" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/>
              <line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/>
            </svg>
          </div>
          <div style="flex:1;min-width:0;">
            <h2>Share "${esc(wsData.name || 'Timetable Workspace')}"</h2>
            <p>Invite collaborators with a role, a class scope and an end date of at most 90 days.</p>
          </div>
          <button type="button" class="ib" id="tt-share-close-btn" aria-label="Close">×</button>
        </div>
        <div style="padding:14px 26px 0;background:#fff;">
          <div class="sg pill-tabs">
            <button type="button" class="tt-share-tab-btn on" data-share-tab="invite">Invite people</button>
            <button type="button" class="tt-share-tab-btn" data-share-tab="active">
              <span>Collaborators</span>
              <span id="tt-share-collab-count" class="tag s" style="height:20px;background:rgba(29,27,58,.1);color:inherit;font-size:11px;padding:0 7px;">0</span>
            </button>
            <button type="button" class="tt-share-tab-btn" data-share-tab="links">
              <span>Share link and requests</span>
              <span id="tt-share-req-badge" class="tag s" style="display:none;height:20px;background:#ff6b4a;color:#1d1b3a;font-size:11px;padding:0 7px;">0</span>
            </button>
          </div>
        </div>
        <div class="mb">
          <!-- TAB 1: INVITE -->
          <div id="tt-share-panel-invite" style="display:flex;flex-direction:column;gap:14px;">
            <div class="r2">
              <label class="tt-wm-radio-card selected" data-target-card="person">
                <input type="radio" name="tt-share-target-type" value="person" checked style="accent-color:#16182e;margin-top:3px;">
                <div>
                  <div style="font-size:13.5px;font-weight:700;color:var(--ink);">A specific person</div>
                  <div style="font-size:12px;color:var(--mut);margin-top:1px;">Any Muster user</div>
                </div>
              </label>
              <label class="tt-wm-radio-card" data-target-card="dept">
                <input type="radio" name="tt-share-target-type" value="dept" style="accent-color:#16182e;margin-top:3px;">
                <div>
                  <div style="font-size:13.5px;font-weight:700;color:var(--ink);">A department coordinator</div>
                  <div style="font-size:12px;color:var(--mut);margin-top:1px;">They get the department's drafts</div>
                </div>
              </label>
            </div>

            <div id="tt-share-person-box" style="position:relative;">
              <label class="fl" for="tt-share-user-search">Find a colleague</label>
              <div class="fv-search-wrap">
                <input type="text" class="fv-input" id="tt-share-user-search" placeholder="Search by name, track ID, or email" autocomplete="off">
                <span class="fv-search-ico">${searchIconSvg}</span>
              </div>
              <input type="hidden" id="tt-share-selected-userid" value="">
              <div id="tt-share-selected-chip" style="display:none;margin-top:8px;padding:8px 12px;border-radius:10px;background:#ecebf7;border:1px solid #d3d0ee;font-size:12.5px;color:var(--ink);align-items:center;justify-content:space-between;"></div>
              <div id="tt-share-search-results" style="display:none;position:absolute;left:0;right:0;top:100%;z-index:30;background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 32px rgba(29,27,58,.18);max-height:200px;overflow-y:auto;margin-top:4px;"></div>
            </div>

            <div id="tt-share-dept-box" style="display:none;">
              <label class="fl" for="tt-share-dept-select">Target department</label>
              <select class="fv" id="tt-share-dept-select">
                <option value="">Select department…</option>
                ${availDepts.map(d => `<option value="${esc(d._id)}">${esc(d.name || d.code)}${(d.category === 'supporting' || d.category === 'service') ? ' (Service)' : ''}</option>`).join('')}
              </select>
            </div>

            <div class="r2">
              <div>
                <label class="fl" for="tt-share-level">Access level</label>
                <select class="fv" id="tt-share-level">
                  <option value="view">View, read-only</option>
                  <option value="comment" selected>Comment, view + comment</option>
                  <option value="fill">Fill-in, reserved slots only</option>
                  <option value="edit">Edit, draft slots</option>
                </select>
              </div>
              <div>
                <label class="fl" for="tt-share-scope">Class scope</label>
                <select class="fv" id="tt-share-scope">
                  <option value="workspace">Whole workspace</option>
                  <option value="classes">Specific class(es)</option>
                  <option value="fill-in">Reserved slots (Fill-in)</option>
                </select>
              </div>
            </div>

            <div id="tt-share-classes-wrap" class="tt-wm-box-card" style="display:none;padding:12px 14px;">
              <div style="font-size:12px;font-weight:700;color:var(--ink);margin-bottom:8px;">Select shared classes:</div>
              <div style="display:flex;flex-wrap:wrap;gap:8px;max-height:110px;overflow-y:auto;">
                ${classes.length ? classes.map(c => `
                  <label class="bt" style="cursor:pointer;">
                    <input type="checkbox" class="tt-share-class-cb" value="${esc(c._id)}" style="accent-color:#16182e;"> ${esc(c.name)}
                  </label>
                `).join('') : '<span style="font-size:12px;color:var(--mut);">No classes in workspace yet.</span>'}
              </div>
            </div>

            <div id="tt-share-fill-perms" class="tt-wm-box-card" style="display:none;padding:12px 14px;">
              <div style="font-size:12px;font-weight:700;color:var(--ink);margin-bottom:8px;">Fill-in permissions:</div>
              <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12.5px;">
                <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="tt-fill-staff" checked style="accent-color:#16182e;"> Assign staff</label>
                <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="tt-fill-subject" checked style="accent-color:#16182e;"> Assign subject</label>
                <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="tt-fill-room" style="accent-color:#16182e;"> Assign room</label>
              </div>
            </div>

            <div class="r2">
              <div>
                <label class="fl" for="tt-share-end-date">End date <em>*</em></label>
                <input type="date" class="fv-input" id="tt-share-end-date" value="${esc(defaultDate)}" min="${esc(minDate)}" max="${esc(maxDate)}" required>
                <div style="font-size:11.5px;color:var(--mut);margin-top:5px;">Latest allowed is ${esc(maxDateLabel)}, 90 days from today.</div>
              </div>
              <div>
                <label class="fl" for="tt-share-note">Invitation note (optional)</label>
                <input type="text" class="fv-input" id="tt-share-note" placeholder="Please review the maths slots for sem 4">
              </div>
            </div>

            <div id="tt-share-form-error" class="nt warn" style="display:none;"></div>
            <div style="display:flex;justify-content:flex-end;margin-top:2px;">
              <button type="button" class="btn pri" id="tt-share-submit-btn">Send invite and grant access</button>
            </div>
          </div>

          <!-- TAB 2: ACTIVE COLLABORATORS -->
          <div id="tt-share-panel-active" style="display:none;flex-direction:column;gap:12px;">
            <div id="tt-share-collab-list" style="display:flex;flex-direction:column;gap:10px;">
              ${window.MusterSkeleton ? window.MusterSkeleton.list(3) : '<div style="padding:24px;text-align:center;color:var(--mut);font-size:13px;">Loading collaborators…</div>'}
            </div>
            <div class="nt" style="margin-top:4px;">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>
              </svg>
              <span>Collaborators from service departments who teach on this draft stay attached automatically while those slots remain.</span>
            </div>
          </div>

          <!-- TAB 3: SHARE LINK & ACCESS REQUESTS -->
          <div id="tt-share-panel-links" style="display:none;flex-direction:column;gap:14px;">
            <div class="tt-wm-box-card" style="padding:14px 16px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
                <div>
                  <div style="font-size:14px;font-weight:700;color:var(--ink);">Link access</div>
                  <div style="font-size:12px;color:var(--mut);margin-top:2px;">Anyone with this link can view this workspace</div>
                </div>
                <div style="display:flex;align-items:center;gap:10px;">
                  <select class="fv" id="tt-link-level" style="height:34px;width:auto;padding:0 10px;font-size:12.5px;">
                    <option value="viewer">Can view</option>
                    <option value="commenter">Can comment</option>
                    <option value="editor">Editor (Approval required)</option>
                  </select>
                  <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;position:relative;">
                    <input type="checkbox" id="tt-link-enabled" style="position:absolute;opacity:0;width:1px;height:1px;">
                    <span class="tg-switch" id="tt-link-switch" aria-hidden="true"></span>
                    <span id="tt-link-switch-label" style="font-size:12px;font-weight:700;color:var(--ink);min-width:26px;">OFF</span>
                  </label>
                </div>
              </div>
              <div style="display:flex;gap:8px;align-items:center;">
                <input type="text" class="fv-input" id="tt-link-url" readonly value="Loading…" style="font-family:'JetBrains Mono',monospace;font-size:12px;flex:1;height:40px;">
                <button type="button" class="btn sm lt" id="tt-link-copy-btn">Copy link</button>
                <button type="button" class="btn sm lt" id="tt-link-reset-btn" style="color:#b3361b;" title="Rotate link code so old links stop working">Reset link</button>
              </div>
              <div style="font-size:11.5px;color:var(--mut);margin-top:8px;">
                Editing by link always requires your approval and an expiry date.
              </div>
              <div id="tt-link-approval-note" class="nt warn" style="display:none;margin-top:8px;">
                Editor links require coordinator approval and expiry date before editing is unlocked.
              </div>
            </div>

            <div>
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
                <span style="font-size:13.5px;font-weight:700;color:var(--ink);">Access requests</span>
                <span id="tt-share-req-inline-count" class="tag s" style="background:#ffe7df;color:#b3361b;height:20px;font-size:11px;padding:0 7px;">0</span>
              </div>
              <div id="tt-share-requests-list" style="display:flex;flex-direction:column;gap:8px;">
                ${window.MusterSkeleton ? window.MusterSkeleton.list(2) : '<div style="padding:16px;text-align:center;color:var(--mut);font-size:12.5px;">Loading requests…</div>'}
              </div>
            </div>
          </div>
        </div>
        <div class="mf">
          <button type="button" class="btn lt" id="tt-share-done-btn">Done</button>
        </div>
      </div>
    `;

    document.body.appendChild(bg);
    activeModal = bg;

    const closeAll = () => closeShareModal();
    bg.addEventListener('modal:before-close', e => { e.preventDefault(); closeAll(); });
    bg.querySelector('#tt-share-close-btn').addEventListener('click', closeAll);
    bg.querySelector('#tt-share-done-btn').addEventListener('click', closeAll);
    bg.addEventListener('click', e => { if (e.target === bg) closeAll(); });

    // Tabs
    bg.querySelectorAll('.tt-share-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.shareTab;
        bg.querySelectorAll('.tt-share-tab-btn').forEach(b => {
          b.classList.toggle('on', b === btn);
        });
        ['invite', 'active', 'links'].forEach(p => {
          const panel = bg.querySelector(`#tt-share-panel-${p}`);
          if (panel) panel.style.display = p === target ? 'flex' : 'none';
        });
      });
    });

    // Person vs Dept toggle
    bg.querySelectorAll('input[name="tt-share-target-type"]').forEach(r => {
      r.addEventListener('change', () => {
        const isDept = r.value === 'dept' && r.checked;
        bg.querySelectorAll('.tt-wm-radio-card').forEach(card => {
          card.classList.toggle('selected', card.dataset.targetCard === (isDept ? 'dept' : 'person'));
        });
        bg.querySelector('#tt-share-person-box').style.display = isDept ? 'none' : '';
        bg.querySelector('#tt-share-dept-box').style.display = isDept ? '' : 'none';
      });
    });

    // Level & Scope UI sync
    const lvlSel = bg.querySelector('#tt-share-level');
    const scopeSel = bg.querySelector('#tt-share-scope');
    const syncScopeBoxes = () => {
      const lvl = lvlSel.value;
      const sc = scopeSel.value;
      if (lvl === 'fill' && sc !== 'fill-in') scopeSel.value = 'fill-in';
      const showClasses = scopeSel.value === 'classes';
      const showFill = lvl === 'fill' || scopeSel.value === 'fill-in';
      bg.querySelector('#tt-share-classes-wrap').style.display = showClasses ? 'block' : 'none';
      bg.querySelector('#tt-share-fill-perms').style.display = showFill ? 'block' : 'none';
    };
    lvlSel.addEventListener('change', syncScopeBoxes);
    scopeSel.addEventListener('change', syncScopeBoxes);
    if (options.classId) {
      scopeSel.value = 'classes';
      syncScopeBoxes();
      const targetCb = bg.querySelector(`.tt-share-class-cb[value="${CSS.escape ? CSS.escape(String(options.classId)) : String(options.classId)}"]`);
      if (targetCb) targetCb.checked = true;
    }

    // Search collaborator candidates
    const searchInput = bg.querySelector('#tt-share-user-search');
    const searchResBox = bg.querySelector('#tt-share-search-results');
    const hiddenUid = bg.querySelector('#tt-share-selected-userid');
    const selectedChip = bg.querySelector('#tt-share-selected-chip');

    searchInput.addEventListener('input', () => {
      clearTimeout(_searchTimer);
      const q = searchInput.value.trim();
      if (q.length < 2) {
        searchResBox.style.display = 'none';
        return;
      }
      _searchTimer = setTimeout(async () => {
        try {
          const resp = await apiReq('GET', `/api/timetable/workspaces/${wsId}/collaborator-candidates?q=${encodeURIComponent(q)}`)
            .catch(() => apiReq('GET', `/api/teachers?q=${encodeURIComponent(q)}`));
          const list = resp.candidates || resp.data || (Array.isArray(resp) ? resp : []);
          if (!list.length) {
            searchResBox.innerHTML = '<div style="padding:12px;font-size:12.5px;color:var(--mut);text-align:center;">No matching faculty found</div>';
          } else {
            searchResBox.innerHTML = list.slice(0, 12).map(u => {
              const uidVal = u.userId || u._id;
              const nameVal = u.name || u.fullName || 'Muster User';
              const roleBadge = u.isTtCoordinator ? 'TT Coordinator' : (u.role || 'Staff');
              const subVal = [u.deptName || u.department, u.designation, roleBadge, u.trackId].filter(Boolean).join(' · ');
              return `
                <button type="button" class="tt-share-cand-item" data-uid="${esc(uidVal)}" data-name="${esc(nameVal)}"
                  style="display:flex;width:100%;text-align:left;padding:9px 14px;background:#fff;border:0;border-bottom:1px solid var(--line);cursor:pointer;flex-direction:column;gap:2px;">
                  <span style="font-size:13px;font-weight:600;color:var(--ink);">${esc(nameVal)}</span>
                  <span style="font-size:11.5px;color:var(--mut);">${esc(subVal || u.email || '')}</span>
                </button>`;
            }).join('');
            searchResBox.querySelectorAll('.tt-share-cand-item').forEach(item => {
              item.addEventListener('click', () => {
                hiddenUid.value = item.dataset.uid;
                searchInput.value = '';
                searchResBox.style.display = 'none';
                selectedChip.style.display = 'flex';
                selectedChip.innerHTML = `<span>Selected: <strong>${esc(item.dataset.name)}</strong></span><button type="button" id="tt-clear-picked-user" style="border:0;background:transparent;color:var(--gK);font-weight:700;cursor:pointer;font-size:16px;">×</button>`;
                selectedChip.querySelector('#tt-clear-picked-user').addEventListener('click', () => {
                  hiddenUid.value = '';
                  selectedChip.style.display = 'none';
                });
              });
            });
          }
          searchResBox.style.display = 'block';
        } catch (_) {
          searchResBox.style.display = 'none';
        }
      }, 220);
    });

    // Submit share invitation
    const errBox = bg.querySelector('#tt-share-form-error');
    const showErr = (m) => { errBox.textContent = m; errBox.style.display = 'flex'; };
    const clearErr = () => { errBox.style.display = 'none'; errBox.textContent = ''; };

    bg.querySelector('#tt-share-submit-btn').addEventListener('click', async () => {
      clearErr();
      const targetType = bg.querySelector('input[name="tt-share-target-type"]:checked')?.value || 'person';
      const userId = hiddenUid.value.trim();
      const toDeptId = bg.querySelector('#tt-share-dept-select').value;
      const endDateStr = bg.querySelector('#tt-share-end-date').value;
      const expValidation = validateEndDateValue(endDateStr);
      if (!expValidation.ok) {
        showErr(expValidation.error);
        toast(expValidation.error, 'warn');
        return;
      }

      if (targetType === 'person' && !userId) {
        showErr('Select a faculty member to share with.');
        return;
      }
      if (targetType === 'dept' && !toDeptId) {
        showErr('Select a target department to share with.');
        return;
      }

      const chosenLevel = lvlSel.value;
      const chosenScope = scopeSel.value;
      const pickedClassIds = Array.from(bg.querySelectorAll('.tt-share-class-cb:checked')).map(c => c.value);
      if (chosenScope === 'classes' && !pickedClassIds.length) {
        showErr('Select at least one class or switch Class Scope to Whole workspace.');
        return;
      }

      const payload = {
        ...(targetType === 'person' ? { userId } : { toDeptId }),
        level: chosenLevel === 'fill' ? 'edit' : chosenLevel,
        editorMode: (chosenLevel === 'fill' || chosenScope === 'fill-in') ? 'fill' : 'full',
        scope: chosenScope === 'workspace' ? 'whole' : chosenScope,
        classIds: chosenScope === 'classes' ? pickedClassIds : [],
        expiresAt: expValidation.iso,
        note: bg.querySelector('#tt-share-note').value.trim(),
        fill: {
          assignStaff: bg.querySelector('#tt-fill-staff').checked,
          assignSubject: bg.querySelector('#tt-fill-subject').checked,
          assignRoom: bg.querySelector('#tt-fill-room').checked
        }
      };

      const submitBtn = bg.querySelector('#tt-share-submit-btn');
      try {
        await withBtn(submitBtn, {
          busy: 'Sending invite…',
          done: 'Invite sent'
        }, async () => {
          await apiReq('POST', `/api/timetable/workspaces/${wsId}/shares`, payload);
          hiddenUid.value = '';
          selectedChip.style.display = 'none';
          bg.querySelector('#tt-share-note').value = '';
          await refreshSharesAndLinks();
          bg.querySelector('.tt-share-tab-btn[data-share-tab="active"]')?.click();
        });
      } catch (err) {
        showErr(err.message);
        if (typeof dbToast === 'function') dbToast('Something went wrong while updating sharing. Check your connection and try again.', 'error');
      }
    });

    const syncLinkSwitchVisual = (enabled) => {
      const sw = bg.querySelector('#tt-link-switch');
      const lbl = bg.querySelector('#tt-link-switch-label');
      if (sw) sw.classList.toggle('on', Boolean(enabled));
      if (lbl) lbl.textContent = enabled ? 'ON' : 'OFF';
    };

    // Link controls
    const syncLinkUI = async () => {
      try {
        const enabled = bg.querySelector('#tt-link-enabled').checked;
        syncLinkSwitchVisual(enabled);
        const level = bg.querySelector('#tt-link-level').value;
        bg.querySelector('#tt-link-approval-note').style.display = level === 'editor' ? 'flex' : 'none';
        const data = await apiReq('PUT', `/api/timetable/workspaces/${wsId}/link`, { enabled, level });
        if (data.code) {
          bg.querySelector('#tt-link-url').value = `${window.location.origin}/timetable?shareCode=${data.code}`;
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Something went wrong while updating the share link. Please try again.', 'error');
      }
    };
    bg.querySelector('#tt-link-enabled').addEventListener('change', syncLinkUI);
    bg.querySelector('#tt-link-level').addEventListener('change', syncLinkUI);
    const copyBtn = bg.querySelector('#tt-link-copy-btn');
    copyBtn.addEventListener('click', async () => {
      const inp = bg.querySelector('#tt-link-url');
      const runCopy = async () => {
        if (navigator.clipboard) await navigator.clipboard.writeText(inp.value);
        else { inp.select(); document.execCommand('copy'); }
      };
      try {
        if (typeof withBtn === 'function') {
          await withBtn(copyBtn, { busy: 'Copying…', done: 'Copied' }, runCopy);
        } else {
          await runCopy();
        }
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Unable to copy the share link. Please try again.', 'error');
      }
    });
    bg.querySelector('#tt-link-reset-btn').addEventListener('click', async () => {
      const ok = await showConfirm('Reset the share link? Previously copied share URLs will stop working.', 'Reset Share Link', null, null, { danger: true, confirmText: 'Reset Link' });
      if (!ok) return;
      const resetBtn = bg.querySelector('#tt-link-reset-btn');
      try {
        await withBtn(resetBtn, { busy: 'Resetting…', done: 'Reset' }, async () => {
          const data = await apiReq('POST', `/api/timetable/workspaces/${wsId}/link/reset`);
          if (data.code) {
            bg.querySelector('#tt-link-url').value = `${window.location.origin}/timetable?shareCode=${data.code}`;
          }
          return data;
        });
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Unable to reset the share link right now. Give it another try.', 'error');
      }
    });

    const getInitials = (name) => {
      const parts = String(name || 'U').trim().split(/\s+/).filter(Boolean);
      if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
      return String(parts[0] || 'U').slice(0, 2).toUpperCase();
    };

    async function refreshSharesAndLinks() {
      const [sharesRes, linkRes, reqsRes] = await Promise.all([
        apiReq('GET', `/api/timetable/workspaces/${wsId}/shares`).catch(() => ({ shares: [] })),
        apiReq('GET', `/api/timetable/workspaces/${wsId}/link`).catch(() => ({ link: null })),
        apiReq('GET', `/api/timetable/workspaces/${wsId}/access-requests`).catch(() => ({ requests: [] }))
      ]);

      const shares = Array.isArray(sharesRes.shares) ? sharesRes.shares : [];
      const activeShares = shares.filter(s => s.status === 'active');
      bg.querySelector('#tt-share-collab-count').textContent = String(activeShares.length);

      const listEl = bg.querySelector('#tt-share-collab-list');
      if (!shares.length) {
        listEl.innerHTML = '<div style="padding:24px;text-align:center;color:var(--mut);font-size:13px;">No collaborators shared yet.</div>';
      } else {
        listEl.innerHTML = shares.map((s, idx) => {
          const isAuto = s.kind === 'auto-supporting';
          const isActive = s.status === 'active';
          const displayName = s.userName || s.toDeptName || 'Collaborator';
          const initials = getInitials(displayName);
          const toneClass = idx % 2 === 0 ? 'peach' : 'mint';
          const expText = isAuto ? 'Until publish' : (s.expiresAt ? new Date(s.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '90-day cap');
          const perUserUrl = s.shareUrl || (s.shareCode ? `/timetable/share/${encodeURIComponent(s.shareCode)}` : '');
          const roleTag = isAuto ? 'Service' : (s.roleLabel || (s.editorMode === 'fill' ? 'Fill-in' : 'Collaborator'));
          return `
            <div class="tt-wm-box-card" style="padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:12px;background:${isActive ? '#fff' : '#f7f6fc'};">
              <div style="display:flex;align-items:center;gap:12px;min-width:0;flex:1;">
                <span class="tt-wm-avatar ${toneClass}" style="width:36px;height:36px;font-size:12px;">${esc(initials)}</span>
                <div style="min-width:0;flex:1;">
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                    <span style="font-size:13.5px;font-weight:700;color:var(--ink);">${esc(displayName)}</span>
                    <span class="bt" style="height:22px;padding:0 8px;font-size:11px;">${esc(roleTag)}</span>
                    ${!isActive ? `<span class="tag s" style="background:#ecebf7;color:var(--mut);">${esc(s.status)}</span>` : ''}
                  </div>
                  <div style="font-size:12px;color:var(--mut);margin-top:3px;">
                    ${esc(normalizeScopeLabel(s, classMap))} · ends ${esc(expText)}
                  </div>
                </div>
              </div>
              ${isAuto ? `<span class="bt" style="color:var(--mut);">Automatic</span>` : (isActive ? `
                <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                  ${perUserUrl ? `<button type="button" class="btn sm lt tt-share-copy-user-link" data-url="${esc(perUserUrl)}" title="Copy personal share link">Copy</button>` : ''}
                  <select class="fv tt-share-row-level" data-sid="${esc(s._id)}" style="height:34px;width:auto;padding:0 10px;font-size:12px;">
                    <option value="view" ${s.level === 'view' || s.level === 'viewer' ? 'selected' : ''}>View</option>
                    <option value="comment" ${s.level === 'comment' || s.level === 'commenter' ? 'selected' : ''}>Comment</option>
                    <option value="fill" ${s.level === 'fill' || s.editorMode === 'fill' ? 'selected' : ''}>Fill-in</option>
                    <option value="edit" ${(s.level === 'edit' || s.level === 'editor') && s.editorMode !== 'fill' ? 'selected' : ''}>Edit</option>
                  </select>
                  <button type="button" class="ib tt-share-revoke-btn" data-sid="${esc(s._id)}" title="Revoke access" style="width:32px;height:32px;">×</button>
                </div>
              ` : '')}
            </div>`;
        }).join('');

        listEl.querySelectorAll('.tt-share-copy-user-link').forEach(btn => {
          btn.addEventListener('click', async () => {
            const fullUrl = `${window.location.origin}${btn.dataset.url}`;
            try {
              if (navigator.clipboard) await navigator.clipboard.writeText(fullUrl);
              toast('Personal share link copied to clipboard.', 'success');
            } catch (_) {
              toast(fullUrl, 'info');
            }
          });
        });

        listEl.querySelectorAll('.tt-share-row-level').forEach(sel => {
          sel.addEventListener('change', async () => {
            const val = sel.value;
            try {
              await apiReq('PATCH', `/api/timetable/workspaces/${wsId}/shares/${sel.dataset.sid}/level`, {
                level: val === 'fill' ? 'edit' : val,
                editorMode: val === 'fill' ? 'fill' : 'full'
              });
              await refreshSharesAndLinks();
            } catch (err) {
              if (typeof dbToast === 'function') dbToast('Unable to update the share level right now. Please try again.', 'error');
            }
          });
        });

        listEl.querySelectorAll('.tt-share-revoke-btn').forEach(btn => {
          btn.addEventListener('click', async () => {
            const ok = await showConfirm('Revoke access for this collaborator immediately?', 'Revoke Access', null, null, { danger: true, confirmText: 'Revoke' });
            if (!ok) return;
            const runRevoke = async () => {
              await apiReq('POST', `/api/timetable/workspaces/${wsId}/shares/${btn.dataset.sid}/revoke`);
              await refreshSharesAndLinks();
            };
            try {
              if (typeof withBtn === 'function') {
                await withBtn(btn, { busy: '…', done: '✓' }, runRevoke);
              } else {
                await runRevoke();
              }
            } catch (err) {
              if (typeof dbToast === 'function') dbToast('Couldn’t revoke share access. Please try again.', 'error');
            }
          });
        });
      }

      if (linkRes.link) {
        const isEnabled = Boolean(linkRes.link.enabled);
        bg.querySelector('#tt-link-enabled').checked = isEnabled;
        syncLinkSwitchVisual(isEnabled);
        bg.querySelector('#tt-link-level').value = linkRes.link.level || 'viewer';
        bg.querySelector('#tt-link-url').value = `${window.location.origin}/timetable?shareCode=${linkRes.link.code}`;
        bg.querySelector('#tt-link-approval-note').style.display = linkRes.link.level === 'editor' ? 'flex' : 'none';
      }

      const pendingReqs = (reqsRes.requests || []).filter(r => r.status === 'pending');
      const badge = bg.querySelector('#tt-share-req-badge');
      badge.textContent = String(pendingReqs.length);
      badge.style.display = pendingReqs.length > 0 ? 'inline-flex' : 'none';
      const inlineCount = bg.querySelector('#tt-share-req-inline-count');
      if (inlineCount) inlineCount.textContent = String(pendingReqs.length);

      const reqsEl = bg.querySelector('#tt-share-requests-list');
      if (!pendingReqs.length) {
        reqsEl.innerHTML = '<div style="padding:16px;text-align:center;color:var(--mut);font-size:12.5px;">No pending link access requests.</div>';
      } else {
        reqsEl.innerHTML = pendingReqs.map(r => `
          <div class="tt-wm-box-card" style="padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div>
              <div style="font-size:13px;font-weight:700;color:var(--ink);">${esc(r.requesterName)}</div>
              <div style="font-size:11.5px;color:var(--mut);">Requested ${esc(r.requestedLevel)} · ${new Date(r.createdAt).toLocaleDateString()}</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <input type="date" class="fv-input tt-req-expiry" data-rid="${esc(r._id)}" value="${esc(defaultDate)}" min="${esc(minDate)}" max="${esc(maxDate)}" style="width:136px;height:34px;padding:0 8px;font-size:12px;">
              <button type="button" class="btn sm lt tt-req-decline" data-rid="${esc(r._id)}">Decline</button>
              <button type="button" class="btn sm pri tt-req-approve" data-rid="${esc(r._id)}">Approve</button>
            </div>
          </div>
        `).join('');

        reqsEl.querySelectorAll('.tt-req-approve').forEach(btn => {
          btn.addEventListener('click', async () => {
            const rid = btn.dataset.rid;
            const dStr = reqsEl.querySelector(`.tt-req-expiry[data-rid="${rid}"]`)?.value || defaultDate;
            const expCheck = validateEndDateValue(dStr);
            if (!expCheck.ok) return toast(expCheck.error, 'warn');
            const runApprove = async () => {
              await apiReq('POST', `/api/timetable/workspaces/${wsId}/access-requests/${rid}/decide`, {
                decision: 'approve',
                expiresAt: expCheck.iso
              });
              await refreshSharesAndLinks();
            };
            try {
              if (typeof withBtn === 'function') {
                await withBtn(btn, { busy: 'Approving…', done: 'Approved' }, runApprove);
              } else {
                await runApprove();
              }
            } catch (err) {
              if (typeof dbToast === 'function') dbToast('Couldn’t approve the access request. Please try again.', 'error');
            }
          });
        });
        reqsEl.querySelectorAll('.tt-req-decline').forEach(btn => {
          btn.addEventListener('click', async () => {
            const rid = btn.dataset.rid;
            const runDecline = async () => {
              await apiReq('POST', `/api/timetable/workspaces/${wsId}/access-requests/${rid}/decide`, { decision: 'decline' });
              await refreshSharesAndLinks();
            };
            try {
              if (typeof withBtn === 'function') {
                await withBtn(btn, { busy: 'Declining…', done: 'Declined' }, runDecline);
              } else {
                await runDecline();
              }
            } catch (err) {
              if (typeof dbToast === 'function') dbToast('Couldn’t decline the access request. Please try again.', 'error');
            }
          });
        });
      }
    }

    await refreshSharesAndLinks();
  }

  // ── 2. Threaded Slot & Workspace Comments Modal (Task 5.5 + C20) ──

  async function openSlotComments(arg1, arg2, arg3, arg4, arg5) {
    let opts = {};
    if (arg1 && typeof arg1 === 'object') {
      opts = arg1;
    } else {
      opts = { workspaceId: arg1, draftId: arg2, classId: arg3, slotKey: arg4, slotLabel: arg5 };
    }

    const wsId = opts.workspaceId || currentWorkspaceId || window.state?.devWorkspaceId;
    if (!wsId) {
      toast('Comments require a Development workspace.', 'info');
      return;
    }
    const draftId = opts.draftId || currentDraftId || wsId;
    const classId = opts.classId || currentClassId || '';
    let slotKey = opts.slotKey || '';
    let slotLabel = opts.slotLabel || '';
    if (!slotKey && window.state?.selectedId && Array.isArray(window.state.entries)) {
      const selEntry = window.state.entries.find(e => String(e.id || e._id) === String(window.state.selectedId));
      if (selEntry && selEntry.day && selEntry.period) {
        slotKey = `${selEntry.day}_${selEntry.period}`;
        slotLabel = `${String(selEntry.day).slice(0, 3)} ${selEntry.period} · ${selEntry.subject || 'Slot'}`;
      }
    }
    const hasSlotContext = Boolean(slotKey);
    let activeScope = hasSlotContext ? 'slot' : 'workspace';
    let showResolved = false;

    const canComment = opts.canComment !== undefined
      ? Boolean(opts.canComment)
      : Boolean(window.state?.workspaceCapabilities ? window.state.workspaceCapabilities.canComment : true);

    closeCommentsDrawer();

    const getInitials = (name) => {
      const parts = String(name || 'U').trim().split(/\s+/).filter(Boolean);
      if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
      return String(parts[0] || 'U').slice(0, 2).toUpperCase();
    };

    const formatShortDate = (iso) => {
      if (!iso) return '';
      try {
        return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      } catch (_) {
        return '';
      }
    };

    const bg = document.createElement('div');
    bg.id = 'tt-comments-modal-bg';
    bg.className = 'modal-bg open tt-wm-modal';
    bg.innerHTML = `
      <div class="mod" style="max-width:680px;">
        <div class="mh">
          <div class="mh-ico" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
            </svg>
          </div>
          <div style="flex:1;min-width:0;">
            <h2>Workspace comments</h2>
            <p>Threaded review comments for the draft</p>
          </div>
          <button type="button" class="ib" id="tt-comm-close" aria-label="Close">×</button>
        </div>

        <div style="padding:14px 26px 0;background:#fff;">
          <div class="sg">
            <button type="button" class="tt-comm-scope-btn ${activeScope === 'workspace' ? 'on' : ''}" data-scope="workspace">Whole workspace</button>
            <button type="button" class="tt-comm-scope-btn ${activeScope === 'slot' ? 'on' : ''}" data-scope="slot" ${hasSlotContext ? '' : 'disabled title="Select or right-click a matrix slot to view slot-specific threads"'}>
              This slot${slotLabel || slotKey ? ` · ${esc(slotLabel || slotKey)}` : ''}
            </button>
          </div>
        </div>

        <div class="mb" id="tt-comm-list">
          ${window.MusterSkeleton ? window.MusterSkeleton.list(3) : '<div style="text-align:center;color:var(--mut);padding:24px;font-size:13px;">Loading comments…</div>'}
        </div>

        ${canComment ? `
          <div style="padding:16px 26px;border-top:1px solid var(--line);background:#f7f6fc;position:relative;">
            <div id="tt-comm-mention-menu" style="display:none;position:absolute;left:26px;right:26px;bottom:100%;margin-bottom:6px;background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:0 12px 32px rgba(29,27,58,.18);max-height:170px;overflow-y:auto;z-index:30;"></div>
            <textarea id="tt-comm-input" rows="2" class="fv-area" placeholder="Write a comment. Type @ to mention someone." style="min-height:68px;background:#fff;"></textarea>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:10px;flex-wrap:wrap;">
              <span style="font-size:12px;color:var(--mut);">Comments are on the Development draft only.</span>
              <button type="button" class="btn pri sm" id="tt-comm-post-btn">Post comment</button>
            </div>
          </div>
        ` : `
          <div style="padding:12px 26px;border-top:1px solid var(--line);background:#f7f6fc;font-size:12.5px;color:var(--mut);">
            View-only access: posting or resolving comments is disabled.
          </div>
        `}
      </div>
    `;

    document.body.appendChild(bg);
    activeCommentsDrawer = bg;

    bg.addEventListener('modal:before-close', e => { e.preventDefault(); closeCommentsDrawer(); });
    bg.querySelector('#tt-comm-close').addEventListener('click', closeCommentsDrawer);
    bg.addEventListener('click', e => { if (e.target === bg) closeCommentsDrawer(); });

    // Mention suggestion helper
    const commInput = bg.querySelector('#tt-comm-input');
    const mentionMenu = bg.querySelector('#tt-comm-mention-menu');
    const getMentionCandidates = () => {
      const list = window._masterData?.teachers || window.state?.teachersList || [];
      return list.map(t => t.fullName || t.name || t.username || '').filter(Boolean);
    };
    if (commInput && mentionMenu) {
      commInput.addEventListener('input', () => {
        const val = commInput.value;
        const caret = commInput.selectionStart || val.length;
        const before = val.slice(0, caret);
        const match = before.match(/@([A-Za-z0-9_.\s]{0,24})$/);
        if (!match) {
          mentionMenu.style.display = 'none';
          return;
        }
        const q = match[1].trim().toLowerCase();
        const hits = getMentionCandidates().filter(n => !q || n.toLowerCase().includes(q)).slice(0, 6);
        if (!hits.length) {
          mentionMenu.style.display = 'none';
          return;
        }
        mentionMenu.innerHTML = hits.map(name => `
          <button type="button" class="tt-comm-mention-opt" data-name="${esc(name)}"
            style="display:flex;width:100%;text-align:left;padding:8px 12px;border:0;border-bottom:1px solid var(--line);background:#fff;font-size:12.5px;font-weight:600;color:var(--ink);cursor:pointer;">
            @${esc(name)}
          </button>
        `).join('');
        mentionMenu.style.display = 'block';
        mentionMenu.querySelectorAll('.tt-comm-mention-opt').forEach(btn => {
          btn.addEventListener('click', () => {
            const picked = `@${btn.dataset.name} `;
            const updatedBefore = before.replace(/@([A-Za-z0-9_.\s]{0,24})$/, picked);
            commInput.value = updatedBefore + val.slice(caret);
            mentionMenu.style.display = 'none';
            commInput.focus();
          });
        });
      });
    }

    async function postCommentPayload(bodyText, extra = {}) {
      const anchorType = activeScope === 'slot' && slotKey
        ? 'slot'
        : (classId ? 'class' : 'workspace');
      await apiReq('POST', `/api/timetable/workspaces/${wsId}/comments`, {
        draftId,
        anchor: {
          type: anchorType,
          classId: classId || null,
          slotKey: anchorType === 'slot' ? slotKey : ''
        },
        body: bodyText,
        ...extra
      });
    }

    async function loadThread() {
      const listEl = bg.querySelector('#tt-comm-list');
      try {
        const qs = new URLSearchParams();
        if (classId) qs.set('classId', classId);
        if (activeScope === 'slot' && slotKey) qs.set('slotKey', slotKey);
        const res = await apiReq('GET', `/api/timetable/workspaces/${wsId}/comments?${qs.toString()}`);
        const comments = Array.isArray(res.comments) ? res.comments : [];

        // Group replies under parent threads
        const byId = new Map(comments.map(c => [String(c._id), { ...c, replies: [] }]));
        const roots = [];
        for (const c of byId.values()) {
          const pId = c.parentId ? String(c.parentId) : (c.threadId && byId.has(String(c.threadId)) && String(c.threadId) !== String(c._id) ? String(c.threadId) : '');
          if (pId && byId.has(pId)) {
            byId.get(pId).replies.push(c);
          } else {
            roots.push(c);
          }
        }

        const openRoots = roots.filter(r => r.status !== 'resolved');
        const resolvedRoots = roots.filter(r => r.status === 'resolved');

        if (!roots.length) {
          listEl.innerHTML = `<div style="text-align:center;color:var(--mut);padding:28px;font-size:13px;">No comments yet${activeScope === 'slot' ? ' on this slot' : ' in this workspace'}.</div>`;
          return;
        }

        const renderThreadCard = (root, isResolved, idx) => {
          const tone = idx % 2 === 0 ? 'peach' : 'mint';
          const author = root.authorName || 'Collaborator';
          const anchorTag = root.anchor?.slotKey ? String(root.anchor.slotKey).replace('_', ' ') : '';
          const replyHtml = (root.replies || []).map((rep, rIdx) => {
            const repTone = (idx + rIdx + 1) % 2 === 0 ? 'peach' : 'mint';
            const repAuthor = rep.authorName || 'Collaborator';
            return `
              <div style="display:flex;gap:10px;align-items:flex-start;">
                <span class="tt-wm-avatar ${repTone}" style="width:24px;height:24px;font-size:10px;">${esc(getInitials(repAuthor))}</span>
                <div style="flex:1;min-width:0;">
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <span style="font-size:12.5px;font-weight:700;color:var(--ink);">${esc(repAuthor)}</span>
                    <span style="font-size:11px;color:var(--mut);">${esc(formatShortDate(rep.createdAt))}</span>
                  </div>
                  <div style="font-size:12.5px;color:var(--ink);line-height:1.45;margin-top:2px;word-break:break-word;">${esc(decodeCommentText(rep.body))}</div>
                </div>
              </div>
            `;
          }).join('');

          return `
            <div class="tt-wm-thread-card ${isResolved ? 'resolved' : ''}">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
                <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                  <span class="tt-wm-avatar ${tone}">${esc(getInitials(author))}</span>
                  <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0;">
                    <span style="font-size:13.5px;font-weight:700;color:var(--ink);">${esc(author)}</span>
                    ${root.authorRole ? `<span class="bt" style="height:21px;padding:0 8px;font-size:10.5px;">${esc(root.authorRole)}</span>` : ''}
                    ${anchorTag ? `<span class="bt lav" style="height:21px;padding:0 8px;font-size:10.5px;">${esc(anchorTag)}</span>` : ''}
                  </div>
                </div>
                <span style="font-size:11.5px;color:var(--mut);white-space:nowrap;">${esc(formatShortDate(root.createdAt))}</span>
              </div>

              ${root.slotChanged ? '<div class="tag s" style="background:#fef3c7;color:#b45309;margin-top:8px;">Slot contents changed since comment</div>' : ''}
              <div style="font-size:13.5px;color:var(--ink);line-height:1.5;margin-top:10px;word-break:break-word;">${esc(decodeCommentText(root.body))}</div>

              ${replyHtml ? `
                <div style="margin:12px 0 0 18px;padding-left:14px;border-left:2px solid #ecebf7;display:flex;flex-direction:column;gap:10px;">
                  ${replyHtml}
                </div>
              ` : ''}

              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:12px;flex-wrap:wrap;">
                <div style="display:flex;align-items:center;gap:6px;">
                  <span class="tag s" style="background:${isResolved ? '#dcfce7' : '#f2f1fa'};color:${isResolved ? '#166534' : 'var(--gK)'};">
                    ${isResolved ? 'Resolved' : 'Open'}
                  </span>
                  ${canComment && !isResolved ? `
                    <button type="button" class="bt tt-comm-reply-trigger" data-cid="${esc(root._id)}" style="height:26px;font-size:11.5px;">Reply</button>
                  ` : ''}
                </div>
                ${canComment && !isResolved ? `
                  <button type="button" class="btn sm lt tt-comm-resolve-btn" data-cid="${esc(root._id)}">Resolve thread</button>
                ` : ''}
              </div>

              ${canComment && !isResolved ? `
                <div class="tt-comm-reply-box" data-reply-for="${esc(root._id)}" style="display:none;margin-top:10px;padding-top:10px;border-top:1px solid var(--line);">
                  <div style="display:flex;gap:8px;align-items:center;">
                    <input type="text" class="fv-input tt-comm-reply-input" placeholder="Write a reply…" style="height:36px;font-size:13px;flex:1;">
                    <button type="button" class="btn sm pri tt-comm-reply-send" data-cid="${esc(root._id)}" data-thread="${esc(root.threadId || root._id)}">Reply</button>
                  </div>
                </div>
              ` : ''}
            </div>
          `;
        };

        listEl.innerHTML = `
          ${openRoots.map((r, i) => renderThreadCard(r, false, i)).join('')}
          ${resolvedRoots.length ? `
            <div class="tt-wm-resolved-acc">
              <div style="display:flex;align-items:center;justify-content:space-between;">
                <span style="font-size:13px;font-weight:700;color:var(--ink);">
                  ${resolvedRoots.length} resolved thread${resolvedRoots.length === 1 ? '' : 's'}
                </span>
                <button type="button" class="fl-link" id="tt-comm-toggle-resolved" style="background:none;border:none;">${showResolved ? 'Hide' : 'Show'}</button>
              </div>
              <div id="tt-comm-resolved-body" style="display:${showResolved ? 'flex' : 'none'};flex-direction:column;gap:10px;margin-top:10px;">
                ${resolvedRoots.map((r, i) => renderThreadCard(r, true, i + openRoots.length)).join('')}
              </div>
            </div>
          ` : ''}
        `;

        listEl.querySelector('#tt-comm-toggle-resolved')?.addEventListener('click', () => {
          showResolved = !showResolved;
          const body = listEl.querySelector('#tt-comm-resolved-body');
          const toggle = listEl.querySelector('#tt-comm-toggle-resolved');
          if (body) body.style.display = showResolved ? 'flex' : 'none';
          if (toggle) toggle.textContent = showResolved ? 'Hide' : 'Show';
        });

        listEl.querySelectorAll('.tt-comm-reply-trigger').forEach(btn => {
          btn.addEventListener('click', () => {
            const box = listEl.querySelector(`.tt-comm-reply-box[data-reply-for="${CSS.escape ? CSS.escape(btn.dataset.cid) : btn.dataset.cid}"]`);
            if (!box) return;
            const visible = box.style.display !== 'none';
            box.style.display = visible ? 'none' : 'block';
            if (!visible) box.querySelector('.tt-comm-reply-input')?.focus();
          });
        });

        listEl.querySelectorAll('.tt-comm-reply-send').forEach(btn => {
          btn.addEventListener('click', async () => {
            const cid = btn.dataset.cid;
            const threadId = btn.dataset.thread;
            const box = btn.closest('.tt-comm-reply-box');
            const input = box?.querySelector('.tt-comm-reply-input');
            const repText = input?.value.trim() || '';
            if (!repText) return;
            const runReply = async () => {
              await postCommentPayload(repText, { parentId: cid, threadId });
              if (input) input.value = '';
              await loadThread();
            };
            try {
              if (typeof withBtn === 'function') {
                await withBtn(btn, { busy: 'Replying…', done: 'Sent' }, runReply);
              } else {
                await runReply();
              }
            } catch (_) {
              if (typeof dbToast === 'function') dbToast('Couldn’t post reply right now. Please try again.', 'error');
            }
          });
        });

        listEl.querySelectorAll('.tt-comm-resolve-btn').forEach(btn => {
          btn.addEventListener('click', async () => {
            const runResolve = async () => {
              await apiReq('PATCH', `/api/timetable/workspaces/${wsId}/comments/${btn.dataset.cid}/resolve`);
              await loadThread();
            };
            try {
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
      } catch (err) {
        listEl.innerHTML = `<div style="text-align:center;color:#b3361b;padding:20px;font-size:12.5px;">${esc(err.message)}</div>`;
      }
    }

    bg.querySelectorAll('.tt-comm-scope-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        activeScope = btn.dataset.scope === 'slot' ? 'slot' : 'workspace';
        bg.querySelectorAll('.tt-comm-scope-btn').forEach(b => b.classList.toggle('on', b === btn));
        loadThread();
      });
    });

    const postBtn = bg.querySelector('#tt-comm-post-btn');
    if (postBtn) {
      postBtn.addEventListener('click', async () => {
        const inp = bg.querySelector('#tt-comm-input');
        const body = inp.value.trim();
        if (!body) return;
        const runPost = async () => {
          await postCommentPayload(body);
          inp.value = '';
          if (mentionMenu) mentionMenu.style.display = 'none';
          await loadThread();
        };
        try {
          if (typeof withBtn === 'function') {
            await withBtn(postBtn, { busy: 'Posting…', done: 'Posted' }, runPost);
          } else {
            postBtn.disabled = true;
            try {
              await runPost();
            } finally {
              postBtn.disabled = false;
            }
          }
        } catch (err) {
          if (typeof dbToast === 'function') dbToast('Couldn’t post the comment. Please try again.', 'error');
        }
      });
    }

    commentsWsHandler = ev => {
      const d = ev?.detail || {};
      if (String(d.workspaceId || '') === String(wsId) && (!classId || !d.classId || String(d.classId) === String(classId))) {
        loadThread();
      }
    };
    window.addEventListener('timetable:comment-event', commentsWsHandler);

    await loadThread();
  }

  // ── 3. Cross-Workspace Staff Allocation & Shared-With-Me Helpers ──

  async function openStaffAssignmentPanel(workspaceId, deptId = null) {
    const wsId = workspaceId || currentWorkspaceId || window.state?.devWorkspaceId;
    if (!wsId) return toast('No workspace selected.', 'warn');
    document.getElementById('tt-staff-alloc-modal')?.remove();

    const bg = document.createElement('div');
    bg.id = 'tt-staff-alloc-modal';
    bg.className = 'modal-bg open';
    bg.innerHTML = `
      <div class="modal modal-lg" style="max-width:740px;max-height:86vh;display:flex;flex-direction:column;">
        <div class="modal-hd">
          <div>
            <span class="modal-eyebrow">CROSS-WORKSPACE LOAD</span>
            <h2 class="modal-title">Department Staff Allocation Matrix</h2>
          </div>
          <button type="button" class="modal-close" id="tt-sa-close" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>
        </div>
        <div class="modal-body" id="tt-sa-body" style="overflow-y:auto;padding:18px 22px;">${window.MusterSkeleton ? window.MusterSkeleton.modal(4) : 'Loading staff matrix…'}</div>
      </div>`;
    document.body.appendChild(bg);
    bg.addEventListener('modal:before-close', e => { e.preventDefault(); bg.remove(); });
    bg.querySelector('#tt-sa-close').addEventListener('click', () => bg.remove());
    bg.addEventListener('click', e => { if (e.target === bg) bg.remove(); });

    try {
      const qs = deptId ? `?deptId=${encodeURIComponent(deptId)}` : '';
      const res = await apiReq('GET', `/api/timetable/workspaces/${wsId}/staff-assignment${qs}`);
      const teachers = res.teachers || [];
      bg.querySelector('#tt-sa-body').innerHTML = teachers.length
        ? `<div class="tw"><table class="tbl"><thead><tr><th>Faculty</th><th>Assigned Hours</th><th>Active Slots</th></tr></thead><tbody>${
          teachers.map(t => `<tr><td><b>${esc(t.name)}</b></td><td>${esc(t.assignedHours)} / ${esc(t.maxWeeklyHours)}</td><td style="font-size:11.5px;">${
            (t.slots || []).slice(0, 6).map(s => `${esc(s.day.slice(0, 3))} P${esc(s.period)} (${esc(s.className)})`).join(', ') || 'None'
          }</td></tr>`).join('')
        }</tbody></table></div>`
        : '<div style="padding:24px;text-align:center;color:var(--tmu);">No faculty data found.</div>';
    } catch (err) {
      bg.querySelector('#tt-sa-body').innerHTML = `<div style="color:#dc2626;">${esc(err.message)}</div>`;
    }
  }

  async function openSharedWithMeModal() {
    document.getElementById('tt-shared-with-me-modal')?.remove();
    const bg = document.createElement('div');
    bg.id = 'tt-shared-with-me-modal';
    bg.className = 'modal-bg open';
    bg.innerHTML = `
      <div class="modal" style="max-width:560px;">
        <div class="modal-hd">
          <div>
            <span class="modal-eyebrow">INCOMING INVITATIONS</span>
            <h2 class="modal-title">Workspaces Shared With Me</h2>
          </div>
          <button type="button" class="modal-close" id="tt-swm-close" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>
        </div>
        <div class="modal-body" id="tt-swm-list" style="padding:18px 22px;">${window.MusterSkeleton ? window.MusterSkeleton.modal(4) : 'Loading shared workspaces…'}</div>
      </div>`;
    document.body.appendChild(bg);
    bg.addEventListener('modal:before-close', e => { e.preventDefault(); bg.remove(); });
    bg.querySelector('#tt-swm-close').addEventListener('click', () => bg.remove());
    bg.addEventListener('click', e => { if (e.target === bg) bg.remove(); });

    try {
      const res = await apiReq('GET', '/api/timetable/workspaces/shared-with-me');
      const shares = res.shares || [];
      if (!shares.length) {
        bg.querySelector('#tt-swm-list').innerHTML = '<div style="text-align:center;padding:24px;color:var(--tmu);">No workspaces are currently shared with you.</div>';
        return;
      }
      bg.querySelector('#tt-swm-list').innerHTML = shares.map(s => `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border:1px solid var(--br);border-radius:10px;margin-bottom:8px;">
          <div>
            <div style="font-weight:700;color:var(--td);">${esc(s.workspace?.name || 'Workspace')}</div>
            <div style="font-size:11.5px;color:var(--tmu);">${esc(s.workspace?.deptName || '')} &middot; ${esc(normalizeLevelLabel(s.level, s))}</div>
          </div>
          <a class="btn-pri" href="/timetable?env=development&ws=${esc(s.workspace?._id)}" style="font-size:12px;padding:6px 12px;text-decoration:none;">Open</a>
        </div>
      `).join('');
    } catch (err) {
      bg.querySelector('#tt-swm-list').innerHTML = `<div style="color:#dc2626;">${esc(err.message)}</div>`;
    }
  }

  // ── 4. Live Collaboration Presence WebSocket Client (/ws/timetable) ──

  function renderPresenceBar() {
    const bar = document.getElementById('tt-presence-bar');
    if (!bar) return;
    const peers = Array.from(activePeers.values());
    if (!peers.length) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }
    bar.style.display = 'inline-flex';
    bar.innerHTML = `<span style="font-size:11px;font-weight:700;color:var(--gD,#1b5e20);margin-right:4px;white-space:nowrap;">Live:</span>` +
      peers.map(p => `<span class="pill" style="background:var(--gLt,#e8f5e9);color:var(--gD,#1b5e20);border:1px solid #a5d6a7;font-size:11px;padding:2px 8px;max-width:140px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(p.userName)}${p.className ? ` · ${esc(p.className)}` : ''}</span>`).join('');
  }

  function initPresence(arg1, userId, userName, extra = {}) {
    let opts = {};
    if (arg1 && typeof arg1 === 'object') {
      opts = arg1;
    } else {
      opts = { draftId: arg1, userId, userName, ...extra };
    }
    const workspaceId = opts.workspaceId || opts.draftId;
    const draftId = opts.draftId || workspaceId;
    if (!draftId) return;

    currentWorkspaceId = String(workspaceId);
    currentDraftId = String(draftId);
    if (opts.classId) currentClassId = String(opts.classId);
    if (opts.className) currentClassName = String(opts.className);

    const token = getAuthToken();
    if (!token) return;

    if (activePresenceSocket) {
      try { activePresenceSocket.close(); } catch (_) {}
      activePresenceSocket = null;
    }
    activePeers.clear();
    renderPresenceBar();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    // Task 14.3 / F13: Never pass token in query string. Use Sec-WebSocket-Protocol subprotocol or cookies.
    const wsUrl = `${proto}//${window.location.host}/ws/timetable`;
    const protocols = token ? ['bearer.' + token] : undefined;

    try {
      const socket = protocols ? new WebSocket(wsUrl, protocols) : new WebSocket(wsUrl);
      activePresenceSocket = socket;

      socket.addEventListener('open', () => {
        socket.send(JSON.stringify({
          type: 'JOIN_DRAFT',
          draftId: currentDraftId,
          workspaceId: currentWorkspaceId,
          classId: currentClassId || undefined,
          className: currentClassName || undefined
        }));
      });

      socket.addEventListener('message', (event) => {
        try {
          handlePresenceMessage(JSON.parse(event.data));
        } catch (_) {}
      });

      socket.addEventListener('close', () => {
        if (activePresenceSocket === socket) activePresenceSocket = null;
        activePeers.clear();
        renderPresenceBar();
      });
    } catch (_) {}
  }

  function setActiveClass(classId, className = '') {
    currentClassId = classId ? String(classId) : null;
    currentClassName = className ? String(className) : '';
    if (activePresenceSocket && activePresenceSocket.readyState === WebSocket.OPEN) {
      activePresenceSocket.send(JSON.stringify({
        type: 'SET_ACTIVE_CLASS',
        classId: currentClassId || '',
        className: currentClassName
      }));
    }
  }

  function handlePresenceMessage(msg) {
    switch (msg.type) {
      case 'ROOM_JOINED': {
        activePeers.clear();
        const selfId = msg.self?.userId ? String(msg.self.userId) : '';
        (msg.peers || []).forEach(p => {
          if (p && p.userId && String(p.userId) !== selfId) {
            activePeers.set(String(p.userId), p);
          }
        });
        renderPresenceBar();
        (msg.holds || []).forEach(h => applySlotHoldBadge(h));
        break;
      }
      case 'PEER_JOINED':
      case 'PEER_UPDATED': {
        const peer = msg.peer || { userId: msg.userId, userName: msg.userName, classId: msg.classId, className: msg.className };
        if (peer.userId) activePeers.set(String(peer.userId), peer);
        renderPresenceBar();
        break;
      }
      case 'PEER_LEFT': {
        if (msg.userId) activePeers.delete(String(msg.userId));
        renderPresenceBar();
        break;
      }
      case 'SLOT_HELD': {
        applySlotHoldBadge(msg);
        break;
      }
      case 'SLOT_RELEASED': {
        document.querySelectorAll(`[data-day="${CSS.escape(String(msg.slotKey || '').split('_')[0])}"][data-period="${CSS.escape(String(msg.slotKey || '').split('_')[1])}"], [data-slot-key="${CSS.escape(String(msg.slotKey || ''))}"]`).forEach(el => {
          el.classList.remove('presence-held-slot');
          el.querySelector('.presence-pill')?.remove();
        });
        break;
      }
      case 'ACCESS_REVOKED': {
        if (typeof dbToast === 'function') dbToast('Your workspace share access was revoked or expired.', 'error');
        if (activePresenceSocket) {
          try { activePresenceSocket.close(); } catch (_) {}
          activePresenceSocket = null;
        }
        activePeers.clear();
        renderPresenceBar();
        window.dispatchEvent(new CustomEvent('timetable:access-revoked', { detail: msg }));
        break;
      }
      case 'OP_BROADCAST': {
        window.dispatchEvent(new CustomEvent('timetable:peer-op', { detail: msg }));
        break;
      }
      case 'COMMENT_ADDED':
      case 'COMMENT_RESOLVED': {
        window.dispatchEvent(new CustomEvent('timetable:comment-event', { detail: msg }));
        break;
      }
      default:
        break;
    }
  }

  function applySlotHoldBadge(hold) {
    if (!hold || !hold.slotKey) return;
    const parts = String(hold.slotKey).split('_');
    const selector = parts.length === 2
      ? `[data-day="${CSS.escape(parts[0])}"][data-period="P${CSS.escape(parts[1].replace(/^P/i, ''))}"], [data-slot-key="${CSS.escape(hold.slotKey)}"]`
      : `[data-slot-key="${CSS.escape(hold.slotKey)}"]`;
    document.querySelectorAll(selector).forEach(el => {
      el.classList.add('presence-held-slot');
      let pill = el.querySelector('.presence-pill');
      if (!pill) {
        pill = document.createElement('span');
        pill.className = 'presence-pill';
        el.appendChild(pill);
      }
      pill.textContent = (hold.userName || 'Peer').slice(0, 8);
    });
  }

  function notifySlotFocus(draftId, classId, slotKey) {
    if (activePresenceSocket && activePresenceSocket.readyState === WebSocket.OPEN) {
      activePresenceSocket.send(JSON.stringify({ type: 'USER_EDITING_SLOT', draftId, classId, slotKey }));
    }
  }

  function notifySlotBlur(draftId, classId, slotKey) {
    if (activePresenceSocket && activePresenceSocket.readyState === WebSocket.OPEN) {
      activePresenceSocket.send(JSON.stringify({ type: 'USER_LEFT_SLOT', draftId, classId, slotKey }));
    }
  }

  window.TimetableShare = {
    open: openShareModal,
    openShareModal,
    close: closeShareModal,
    closeShareModal,
    openComments: openSlotComments,
    openSlotComments,
    openStaffAllocation: openStaffAssignmentPanel,
    openStaffAssignmentPanel,
    openSharedWithMeModal,
    openSharedWithMeDrawer: openSharedWithMeModal,
    initPresence,
    setActiveClass,
    notifySlotFocus,
    notifySlotBlur,
    renderPresenceBar
  };

})(window, document);
