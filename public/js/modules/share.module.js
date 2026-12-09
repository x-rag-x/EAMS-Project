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
  let activePresenceSocket = null;
  let currentWorkspaceId = null;
  let currentDraftId = null;
  let currentClassId = null;
  let currentClassName = '';
  const activePeers = new Map();
  let _searchTimer = null;

  function closeShareModal() {
    if (activeModal) {
      activeModal.remove();
      activeModal = null;
    }
    document.getElementById('tt-share-modal-bg')?.remove();
  }

  function closeCommentsDrawer() {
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

    const bg = document.createElement('div');
    bg.id = 'tt-share-modal-bg';
    bg.className = 'modal-bg open';
    bg.innerHTML = `
      <div class="modal modal-lg" style="max-width:680px;max-height:90vh;display:flex;flex-direction:column;">
        <div class="modal-hd">
          <div>
            <span class="modal-eyebrow">COLLABORATION &amp; SHARING</span>
            <h2 class="modal-title">Share "${esc(wsData.name || 'Timetable Workspace')}"</h2>
            <div class="modal-sub">Invite collaborators with role, class scope, and mandatory expiry (&le; 90 days).</div>
          </div>
          <button type="button" class="modal-close" id="tt-share-close-btn" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>
        </div>
        <div style="display:flex;gap:8px;padding:10px 22px;border-bottom:1px solid var(--br);background:#f8fbf8;flex-wrap:wrap;">
          <button type="button" class="btn-pri tt-share-tab-btn" data-share-tab="invite" style="font-size:12px;padding:6px 12px;">Invite People / Dept</button>
          <button type="button" class="btn-out tt-share-tab-btn" data-share-tab="active" style="font-size:12px;padding:6px 12px;">Collaborators <span id="tt-share-collab-count" class="pill" style="margin-left:4px;">0</span></button>
          <button type="button" class="btn-out tt-share-tab-btn" data-share-tab="links" style="font-size:12px;padding:6px 12px;">Share Link &amp; Requests <span id="tt-share-req-badge" class="pill warn" style="display:none;margin-left:4px;">0</span></button>
        </div>
        <div class="modal-body" style="overflow-y:auto;padding:18px 22px;flex:1;">
          <!-- TAB 1: INVITE -->
          <div id="tt-share-panel-invite">
            <div style="display:flex;gap:12px;margin-bottom:14px;">
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;cursor:pointer;">
                <input type="radio" name="tt-share-target-type" value="person" checked> Specific Faculty / Person
              </label>
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;cursor:pointer;">
                <input type="radio" name="tt-share-target-type" value="dept"> Target Department Coordinator
              </label>
            </div>

            <div id="tt-share-person-box" class="fg" style="position:relative;margin-bottom:14px;">
              <label class="fl" for="tt-share-user-search">Find Faculty / User</label>
              <input type="text" class="fc" id="tt-share-user-search" placeholder="Search by name, employee ID, or email…" autocomplete="off">
              <input type="hidden" id="tt-share-selected-userid" value="">
              <div id="tt-share-selected-chip" style="display:none;margin-top:6px;padding:6px 10px;border-radius:8px;background:var(--gLt,#e8f5e9);border:1px solid #a5d6a7;font-size:12px;color:var(--gD,#1b5e20);align-items:center;justify-content:space-between;"></div>
              <div id="tt-share-search-results" style="display:none;position:absolute;left:0;right:0;top:100%;z-index:30;background:#fff;border:1px solid var(--br);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,0.1);max-height:190px;overflow-y:auto;margin-top:4px;"></div>
            </div>

            <div id="tt-share-dept-box" class="fg" style="display:none;margin-bottom:14px;">
              <label class="fl" for="tt-share-dept-select">Target Department</label>
              <select class="fc" id="tt-share-dept-select">
                <option value="">Select department…</option>
                ${availDepts.map(d => `<option value="${esc(d._id)}">${esc(d.name || d.code)}${(d.category === 'supporting' || d.category === 'service') ? ' (Service)' : ''}</option>`).join('')}
              </select>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px;">
              <div class="fg" style="margin:0;">
                <label class="fl" for="tt-share-level">Access Level</label>
                <select class="fc" id="tt-share-level">
                  <option value="view">View (Read-only)</option>
                  <option value="comment" selected>Comment (View + Comment)</option>
                  <option value="fill">Fill-in (Assign reserved slots only)</option>
                  <option value="edit">Edit (Edit workspace slots)</option>
                </select>
              </div>
              <div class="fg" style="margin:0;">
                <label class="fl" for="tt-share-scope">Class Scope</label>
                <select class="fc" id="tt-share-scope">
                  <option value="workspace">Whole workspace</option>
                  <option value="classes">Specific class(es)</option>
                  <option value="fill-in">Reserved slots (Fill-in)</option>
                </select>
              </div>
            </div>

            <div id="tt-share-classes-wrap" style="display:none;background:#f8fbf8;border:1px solid var(--br);border-radius:10px;padding:10px 12px;margin-bottom:14px;">
              <div style="font-size:11.5px;font-weight:700;color:var(--td);margin-bottom:6px;">Select Shared Classes (leave unchecked or select specific):</div>
              <div style="display:flex;flex-wrap:wrap;gap:8px;max-height:110px;overflow-y:auto;">
                ${classes.length ? classes.map(c => `
                  <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;padding:4px 8px;background:#fff;border:1px solid var(--br);border-radius:8px;cursor:pointer;">
                    <input type="checkbox" class="tt-share-class-cb" value="${esc(c._id)}"> ${esc(c.name)}
                  </label>
                `).join('') : '<span style="font-size:12px;color:var(--tmu);">No classes in workspace yet.</span>'}
              </div>
            </div>

            <div id="tt-share-fill-perms" style="display:none;background:#f8fbf8;border:1px solid var(--br);border-radius:10px;padding:10px 12px;margin-bottom:14px;">
              <div style="font-size:11.5px;font-weight:700;color:var(--td);margin-bottom:6px;">Fill-in Permissions:</div>
              <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12px;">
                <label style="display:inline-flex;align-items:center;gap:5px;"><input type="checkbox" id="tt-fill-staff" checked> Assign Staff</label>
                <label style="display:inline-flex;align-items:center;gap:5px;"><input type="checkbox" id="tt-fill-subject" checked> Assign Subject</label>
                <label style="display:inline-flex;align-items:center;gap:5px;"><input type="checkbox" id="tt-fill-room"> Assign Room</label>
              </div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1.4fr;gap:12px;margin-bottom:10px;">
              <div class="fg" style="margin:0;">
                <label class="fl" for="tt-share-end-date">End Date <span style="color:#dc2626;">*</span> (max 90 days)</label>
                <input type="date" class="fc" id="tt-share-end-date" value="${esc(defaultDate)}" min="${esc(minDate)}" max="${esc(maxDate)}" required>
              </div>
              <div class="fg" style="margin:0;">
                <label class="fl" for="tt-share-note">Invitation Note (optional)</label>
                <input type="text" class="fc" id="tt-share-note" placeholder="e.g. Please review Maths slots for Sem IV">
              </div>
            </div>

            <div id="tt-share-form-error" style="display:none;margin-top:8px;padding:8px 12px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-size:12px;"></div>
            <div style="display:flex;justify-content:flex-end;margin-top:12px;">
              <button type="button" class="btn-pri" id="tt-share-submit-btn"><re-icon icon="send" size="14"></re-icon> Send Invite &amp; Grant Access</button>
            </div>
          </div>

          <!-- TAB 2: ACTIVE COLLABORATORS -->
          <div id="tt-share-panel-active" style="display:none;">
            <div id="tt-share-collab-list" style="display:flex;flex-direction:column;gap:8px;">
              <div style="padding:24px;text-align:center;color:var(--tmu);font-size:12.5px;">Loading collaborators…</div>
            </div>
          </div>

          <!-- TAB 3: SHARE LINK & ACCESS REQUESTS -->
          <div id="tt-share-panel-links" style="display:none;">
            <div style="background:#f8fbf8;border:1px solid var(--br);border-radius:10px;padding:12px 14px;margin-bottom:14px;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
                <label style="display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:700;cursor:pointer;">
                  <input type="checkbox" id="tt-link-enabled"> Enable Shareable URL
                </label>
                <select class="fc" id="tt-link-level" style="width:auto;padding:4px 10px;font-size:12px;">
                  <option value="viewer">Anyone with link: View</option>
                  <option value="commenter">Anyone with link: Comment</option>
                  <option value="editor">Editor (Requires owner approval)</option>
                </select>
              </div>
              <div style="display:flex;gap:8px;">
                <input type="text" class="fc" id="tt-link-url" readonly value="Loading…" style="font-family:monospace;font-size:12px;">
                <button type="button" class="btn-out" id="tt-link-copy-btn" style="white-space:nowrap;">Copy Link</button>
                <button type="button" class="btn-out" id="tt-link-reset-btn" style="white-space:nowrap;color:#b45309;" title="Rotate link code so old links stop working">Reset Link</button>
              </div>
              <div id="tt-link-approval-note" style="display:none;margin-top:8px;font-size:11.5px;color:#b45309;">
                Editor links always require coordinator approval and expiry date before editing is unlocked.
              </div>
            </div>

            <div style="font-size:13px;font-weight:700;color:var(--td);margin-bottom:8px;">Pending Link Access Requests</div>
            <div id="tt-share-requests-list" style="display:flex;flex-direction:column;gap:8px;">
              <div style="padding:16px;text-align:center;color:var(--tmu);font-size:12px;">Loading requests…</div>
            </div>
          </div>
        </div>
        <div class="modal-ft">
          <button type="button" class="btn-out" id="tt-share-done-btn">Done</button>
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
          b.className = b === btn ? 'btn-pri tt-share-tab-btn' : 'btn-out tt-share-tab-btn';
        });
        ['invite', 'active', 'links'].forEach(p => {
          bg.querySelector(`#tt-share-panel-${p}`).style.display = p === target ? 'block' : 'none';
        });
      });
    });

    // Person vs Dept toggle
    bg.querySelectorAll('input[name="tt-share-target-type"]').forEach(r => {
      r.addEventListener('change', () => {
        const isDept = r.value === 'dept' && r.checked;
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
            searchResBox.innerHTML = '<div style="padding:10px;font-size:12px;color:var(--tmu);text-align:center;">No matching faculty found</div>';
          } else {
            searchResBox.innerHTML = list.slice(0, 12).map(u => {
              const uidVal = u.userId || u._id;
              const nameVal = u.name || u.fullName || 'Faculty';
              const subVal = `${u.deptName || u.department || ''} ${u.designation ? '· ' + u.designation : ''}`.trim();
              return `
                <button type="button" class="tt-share-cand-item" data-uid="${esc(uidVal)}" data-name="${esc(nameVal)}"
                  style="display:flex;width:100%;text-align:left;padding:8px 12px;background:#fff;border:0;border-bottom:1px solid var(--br);cursor:pointer;flex-direction:column;gap:2px;">
                  <span style="font-size:12.5px;font-weight:600;color:var(--td);">${esc(nameVal)}</span>
                  <span style="font-size:11px;color:var(--tmu);">${esc(subVal || u.email || '')}</span>
                </button>`;
            }).join('');
            searchResBox.querySelectorAll('.tt-share-cand-item').forEach(item => {
              item.addEventListener('click', () => {
                hiddenUid.value = item.dataset.uid;
                searchInput.value = '';
                searchResBox.style.display = 'none';
                selectedChip.style.display = 'flex';
                selectedChip.innerHTML = `<span>Selected: <b>${esc(item.dataset.name)}</b></span><button type="button" id="tt-clear-picked-user" style="border:0;background:transparent;color:#1b5e20;font-weight:700;cursor:pointer;">×</button>`;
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
    const showErr = (m) => { errBox.textContent = m; errBox.style.display = 'block'; };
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
          busy: 'Sending Invite & Grant Access…',
          done: 'Sent Invite & Grant Access'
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

    // Link controls
    const syncLinkUI = async () => {
      try {
        const enabled = bg.querySelector('#tt-link-enabled').checked;
        const level = bg.querySelector('#tt-link-level').value;
        bg.querySelector('#tt-link-approval-note').style.display = level === 'editor' ? 'block' : 'none';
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
        await withBtn(resetBtn, { busy: 'Resetting Link…', done: 'Reset Link' }, async () => {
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
        listEl.innerHTML = '<div style="padding:24px;text-align:center;color:var(--tmu);font-size:12.5px;">No collaborators shared yet.</div>';
      } else {
        listEl.innerHTML = shares.map(s => {
          const isAuto = s.kind === 'auto-supporting';
          const isActive = s.status === 'active';
          const expText = isAuto ? 'Until push goes live / withdrawn' : (s.expiresAt ? new Date(s.expiresAt).toLocaleDateString() : '90-day cap');
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--br);border-radius:10px;background:${isActive ? '#fff' : '#f8fafc'};">
              <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <span style="font-size:13px;font-weight:700;color:var(--td);">${esc(s.userName || s.toDeptName || 'Collaborator')}</span>
                  ${isAuto ? '<span class="pill" style="background:#dcfce7;color:#166534;font-size:10.5px;">Auto-Service (SHR-7)</span>' : ''}
                  ${!isActive ? `<span class="pill" style="background:#f1f5f9;color:#64748b;font-size:10.5px;">${esc(s.status)}</span>` : ''}
                </div>
                <div style="font-size:11.5px;color:var(--tmu);margin-top:2px;">
                  ${esc(normalizeScopeLabel(s, classMap))} &middot; ${esc(normalizeLevelLabel(s.level, s))} &middot; Ends: ${esc(expText)}
                </div>
              </div>
              ${isActive && !isAuto ? `
                <div style="display:flex;align-items:center;gap:6px;">
                  <select class="fc tt-share-row-level" data-sid="${esc(s._id)}" style="width:auto;padding:4px 8px;font-size:11.5px;">
                    <option value="view" ${s.level === 'view' || s.level === 'viewer' ? 'selected' : ''}>View</option>
                    <option value="comment" ${s.level === 'comment' || s.level === 'commenter' ? 'selected' : ''}>Comment</option>
                    <option value="fill" ${s.level === 'fill' || s.editorMode === 'fill' ? 'selected' : ''}>Fill-in</option>
                    <option value="edit" ${(s.level === 'edit' || s.level === 'editor') && s.editorMode !== 'fill' ? 'selected' : ''}>Edit</option>
                  </select>
                  <button type="button" class="btn-out tt-share-revoke-btn" data-sid="${esc(s._id)}" style="font-size:11.5px;padding:4px 10px;color:#dc2626;border-color:rgba(220,38,38,0.3);">Revoke</button>
                </div>
              ` : ''}
            </div>`;
        }).join('');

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
                await withBtn(btn, { busy: 'Revoking…', done: 'Revoked' }, runRevoke);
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
        bg.querySelector('#tt-link-enabled').checked = Boolean(linkRes.link.enabled);
        bg.querySelector('#tt-link-level').value = linkRes.link.level || 'viewer';
        bg.querySelector('#tt-link-url').value = `${window.location.origin}/timetable?shareCode=${linkRes.link.code}`;
        bg.querySelector('#tt-link-approval-note').style.display = linkRes.link.level === 'editor' ? 'block' : 'none';
      }

      const pendingReqs = (reqsRes.requests || []).filter(r => r.status === 'pending');
      const badge = bg.querySelector('#tt-share-req-badge');
      badge.textContent = String(pendingReqs.length);
      badge.style.display = pendingReqs.length > 0 ? '' : 'none';

      const reqsEl = bg.querySelector('#tt-share-requests-list');
      if (!pendingReqs.length) {
        reqsEl.innerHTML = '<div style="padding:14px;text-align:center;color:var(--tmu);font-size:12px;">No pending link access requests.</div>';
      } else {
        reqsEl.innerHTML = pendingReqs.map(r => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border:1px solid var(--br);border-radius:10px;background:#fff;">
            <div>
              <div style="font-size:12.5px;font-weight:700;color:var(--td);">${esc(r.requesterName)}</div>
              <div style="font-size:11px;color:var(--tmu);">Requested ${esc(r.requestedLevel)} &middot; ${new Date(r.createdAt).toLocaleDateString()}</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <input type="date" class="fc tt-req-expiry" data-rid="${esc(r._id)}" value="${esc(defaultDate)}" min="${esc(minDate)}" max="${esc(maxDate)}" style="width:130px;padding:3px 6px;font-size:11.5px;">
              <button type="button" class="btn-pri tt-req-approve" data-rid="${esc(r._id)}" style="font-size:11.5px;padding:4px 10px;">Approve</button>
              <button type="button" class="btn-out tt-req-decline" data-rid="${esc(r._id)}" style="font-size:11.5px;padding:4px 10px;">Decline</button>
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

  // ── 2. Threaded Slot Comments Drawer (Task 5.5 + C20) ──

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
    const slotKey = opts.slotKey || '';
    const canComment = opts.canComment !== undefined
      ? Boolean(opts.canComment)
      : Boolean(window.state?.workspaceCapabilities ? window.state.workspaceCapabilities.canComment : true);

    closeCommentsDrawer();

    const bg = document.createElement('div');
    bg.id = 'tt-comments-modal-bg';
    bg.className = 'modal-bg open';
    bg.innerHTML = `
      <div class="modal" style="max-width:480px;max-height:85vh;display:flex;flex-direction:column;">
        <div class="modal-hd">
          <div>
            <span class="modal-eyebrow">SLOT DISCUSSION</span>
            <h2 class="modal-title">${esc(opts.slotLabel || slotKey || 'Workspace Comments')}</h2>
            <div class="modal-sub">Threaded review comments &middot; Anchor: <span style="font-family:monospace;">${esc(slotKey || 'workspace')}</span></div>
          </div>
          <button type="button" class="modal-close" id="tt-comm-close" aria-label="Close"><re-icon icon="x" size="18"></re-icon></button>
        </div>
        <div class="modal-body" id="tt-comm-list" style="overflow-y:auto;flex:1;padding:16px 20px;display:flex;flex-direction:column;gap:10px;">
          <div style="text-align:center;color:var(--tmu);padding:20px;font-size:12.5px;">Loading comments…</div>
        </div>
        ${canComment ? `
          <div style="padding:12px 20px;border-top:1px solid var(--br);background:#f8fbf8;">
            <textarea id="tt-comm-input" rows="2" class="fc" placeholder="Write a comment on this slot…" style="width:100%;resize:vertical;font-family:inherit;"></textarea>
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
              <button type="button" class="btn-pri" id="tt-comm-post-btn" style="font-size:12px;padding:6px 14px;">Post Comment</button>
            </div>
          </div>
        ` : `
          <div style="padding:10px 20px;border-top:1px solid var(--br);background:#f8fafc;font-size:12px;color:var(--tmu);">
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

    async function loadThread() {
      const listEl = bg.querySelector('#tt-comm-list');
      try {
        const qs = new URLSearchParams();
        if (classId) qs.set('classId', classId);
        if (slotKey) qs.set('slotKey', slotKey);
        const res = await apiReq('GET', `/api/timetable/workspaces/${wsId}/comments?${qs.toString()}`);
        const comments = Array.isArray(res.comments) ? res.comments : [];
        if (!comments.length) {
          listEl.innerHTML = '<div style="text-align:center;color:var(--tmu);padding:24px;font-size:12.5px;">No comments yet on this slot.</div>';
          return;
        }
        listEl.innerHTML = comments.map(c => `
          <div style="padding:10px 12px;border:1px solid ${c.status === 'resolved' ? '#e2e8f0' : 'var(--br)'};border-radius:10px;background:${c.status === 'resolved' ? '#f8fafc' : '#fff'};opacity:${c.status === 'resolved' ? '0.78' : '1'};">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
              <span style="font-size:12.5px;font-weight:700;color:var(--gD,#1b5e20);">${esc(c.authorName || 'Collaborator')}</span>
              <span style="font-size:10.5px;color:var(--tmu);">${new Date(c.createdAt).toLocaleString()}</span>
            </div>
            ${c.slotChanged ? '<div style="font-size:10.5px;font-weight:600;color:#b45309;background:#fef3c7;padding:2px 6px;border-radius:6px;display:inline-block;margin-bottom:4px;">Slot contents changed since comment</div>' : ''}
            <div style="font-size:12.5px;color:var(--td);line-height:1.45;word-break:break-word;">${esc(c.body)}</div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;">
              <span style="font-size:10.5px;font-weight:700;color:${c.status === 'resolved' ? '#16a34a' : '#64748b'};text-transform:uppercase;">${esc(c.status)}</span>
              ${canComment && c.status !== 'resolved' ? `<button type="button" class="btn-out tt-comm-resolve-btn" data-cid="${esc(c._id)}" style="font-size:11px;padding:3px 9px;">Resolve Thread</button>` : ''}
            </div>
          </div>
        `).join('');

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
        listEl.innerHTML = `<div style="text-align:center;color:#dc2626;padding:20px;font-size:12px;">${esc(err.message)}</div>`;
      }
    }

    const postBtn = bg.querySelector('#tt-comm-post-btn');
    if (postBtn) {
      postBtn.addEventListener('click', async () => {
        const inp = bg.querySelector('#tt-comm-input');
        const body = inp.value.trim();
        if (!body) return;
        const runPost = async () => {
          await apiReq('POST', `/api/timetable/workspaces/${wsId}/comments`, {
            draftId,
            anchor: {
              type: slotKey ? 'slot' : (classId ? 'class' : 'workspace'),
              classId: classId || null,
              slotKey: slotKey || ''
            },
            body
          });
          inp.value = '';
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
        <div class="modal-body" id="tt-sa-body" style="overflow-y:auto;padding:18px 22px;">Loading staff matrix…</div>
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
        <div class="modal-body" id="tt-swm-list" style="padding:18px 22px;">Loading shared workspaces…</div>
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
