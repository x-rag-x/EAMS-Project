/**
 * public/js/modules/conflictCenter.module.js
 * Muster Timetable — Conflict & Verification Center (CVC)
 * Master-detail Pushes tracker, Clashes & Stale-Merge tab, History tab, and all 13 modal flows.
 */
(function (window) {
  'use strict';

  const DAYS_FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const DAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function decodeHtmlEntities(str) {
    return String(str == null ? '' : str)
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }

  function getAuthHeaders(extra = {}) {
    let token = '';
    try {
      if (typeof window.getToken === 'function') token = window.getToken() || '';
    } catch (_) {}
    if (!token) {
      try {
        token = sessionStorage.getItem('eams_token') || sessionStorage.getItem('token') || '';
      } catch (_) {}
    }
    const h = Object.assign({}, extra);
    if (token) h['Authorization'] = `Bearer ${token}`;
    return h;
  }

  function notifyUser(msg, kind = 'info') {
    if (typeof window.dbToast === 'function') {
      window.dbToast(msg, kind);
    } else if (typeof window.dbToast === 'function') {
      window.dbToast(msg, kind);
    }
  }

  function fmtShortDay(dateKey) {
    if (!dateKey) return 'Not set';
    const parts = String(dateKey).split('-').map(Number);
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return String(dateKey);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return dt.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  }

  function fmtWhen(iso) {
    if (!iso) return '';
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '';
    return dt.toLocaleString('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
  }

  function fmtCountdown(iso) {
    if (!iso) return '';
    const diff = new Date(iso).getTime() - Date.now();
    if (Number.isNaN(diff)) return '';
    if (diff <= 0) return 'Window active now';
    const mins = Math.floor(diff / 60000);
    const days = Math.floor(mins / 1440);
    const hrs = Math.floor((mins % 1440) / 60);
    const remM = mins % 60;
    if (days > 0) return `Starts in ${days} day${days === 1 ? '' : 's'} ${hrs} hour${hrs === 1 ? '' : 's'}`;
    if (hrs > 0) return `Starts in ${hrs} hour${hrs === 1 ? '' : 's'} ${remM} min`;
    return `Starts in ${Math.max(1, remM)} min`;
  }

  function fmtIstParts(iso) {
    if (!iso) return { dateKey: '', hhmm: '', label: '' };
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return { dateKey: '', hhmm: '', label: '' };
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(dt);
    const map = {};
    parts.forEach(p => { map[p.type] = p.value; });
    const hh = map.hour === '24' ? '00' : map.hour;
    const dateKey = `${map.year}-${map.month}-${map.day}`;
    const hhmm = `${hh}:${map.minute}`;
    const label = dt.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
    return { dateKey, hhmm, label };
  }

  function to12Hour(hhmm) {
    if (!hhmm || !hhmm.includes(':')) return hhmm || '';
    const [hStr, mStr] = hhmm.split(':');
    const h = Number(hStr);
    if (Number.isNaN(h)) return hhmm;
    return `${(h % 12) || 12}:${mStr} ${h < 12 ? 'AM' : 'PM'}`;
  }

  function istKeyTimeToIso(dateKey, hhmm) {
    if (!dateKey || !hhmm) return '';
    return new Date(`${dateKey}T${hhmm}:00+05:30`).toISOString();
  }

  function addDaysToKey(dateKey, delta) {
    const parts = String(dateKey || '').split('-').map(Number);
    if (parts.length !== 3) return '';
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + delta));
    return dt.toISOString().slice(0, 10);
  }

  function normalizeDayShort(day) {
    const idx = DAYS_FULL.findIndex(d => d.toLowerCase() === String(day || '').trim().toLowerCase() || d.slice(0, 3).toLowerCase() === String(day || '').trim().toLowerCase());
    return idx >= 0 ? DAYS_SHORT[idx] : String(day || '').slice(0, 3);
  }

  function isActionNeeded(commit) {
    const v = commit?.viewer || {};
    return Boolean(v.canApproveOwnRow || v.canCommit || v.canBookWindow || v.canPickNewDate);
  }

  function commitStatusMeta(c) {
    const isLate = Boolean(c.needsNewEffectiveDate && ['pending_approval', 'approved'].includes(c.status));
    if (isLate) return { label: 'Needs new date', cls: 'tt-cvc-pill--late' };
    if (c.status === 'pending_approval') return { label: 'With HoD', cls: 'tt-cvc-pill--pending' };
    if (c.status === 'approved') return { label: 'Approved', cls: 'tt-cvc-pill--approved' };
    if (c.status === 'committed') {
      return { label: c.windowBooking?.status === 'booked' ? 'Window booked' : 'Committed', cls: 'tt-cvc-pill--committed' };
    }
    if (c.status === 'rejected') return { label: 'Rejected', cls: 'tt-cvc-pill--rejected' };
    if (c.status === 'withdrawn') return { label: 'Withdrawn', cls: 'tt-cvc-pill--withdrawn' };
    if (c.status === 'failed') return { label: 'Failed', cls: 'tt-cvc-pill--rejected' };
    if (c.status === 'deploying') return { label: 'Deploying', cls: 'tt-cvc-pill--committed' };
    return { label: 'Live', cls: 'tt-cvc-pill--live' };
  }

  function inFilterBucket(c, filterKey) {
    if (filterKey === 'all') return true;
    if (filterKey === 'needs') return isActionNeeded(c);
    if (filterKey === 'review') return c.status === 'pending_approval' || c.status === 'approved';
    if (filterKey === 'golive') return c.status === 'committed' || c.status === 'deploying';
    return ['deployed', 'deployed_with_warnings', 'rejected', 'withdrawn', 'failed'].includes(c.status);
  }

  // Persistent CVC UI state across re-renders
  const uiState = {
    tab: 'pushes',
    filter: 'all',
    search: '',
    selectedTrackId: '',
    subTab: 'changes',
    commitCache: new Map(),
    resolvedClashIds: new Set(),
    countdownTimer: null
  };

  function getOverlay() {
    let ov = document.getElementById('tt-cvc-modal-root');
    if (ov) ov.remove();
    ov = document.createElement('div');
    ov.id = 'tt-cvc-modal-root';
    ov.className = 'tt-cvc-overlay';
    document.body.appendChild(ov);
    return ov;
  }

  function closeCvcModal() {
    const ov = document.getElementById('tt-cvc-modal-root');
    if (ov) ov.remove();
  }

  function mountCvcDialog({ eyebrow, title, sub, bodyHtml, hint = '', cancelLabel = 'Cancel', primaryLabel = '', primaryVariant = 'main', primaryDisabled = false, maxWidth = 560 }) {
    const ov = getOverlay();
    ov.innerHTML = `
      <dialog open class="tt-cvc-modal" aria-label="${esc(title)}" style="max-width:${Number(maxWidth)}px;">
        <div class="tt-cvc-m-hd">
          <div>
            <div class="tt-cvc-m-eyebrow">${esc(eyebrow)}</div>
            <h2 class="tt-cvc-m-title">${esc(title)}</h2>
            ${sub ? `<div class="tt-cvc-m-sub">${esc(sub)}</div>` : ''}
          </div>
          <button type="button" class="tt-cvc-m-close" id="tt-cvc-m-close" aria-label="Close">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" stroke="#1d1b3a" stroke-width="2"><path d="M3 3l10 10M13 3L3 13"></path></svg>
          </button>
        </div>
        <div class="tt-cvc-m-bd" id="tt-cvc-m-bd">${bodyHtml}</div>
        <div class="tt-cvc-m-ft">
          <span class="tt-cvc-m-hint" id="tt-cvc-m-hint">${esc(hint)}</span>
          <div class="tt-cvc-m-acts">
            <button type="button" class="tt-cvc-btn-plain" id="tt-cvc-m-cancel">${esc(cancelLabel)}</button>
            ${primaryLabel ? `<button type="button" class="${primaryVariant === 'danger' ? 'tt-cvc-btn-danger-solid' : 'tt-cvc-btn-main'}" id="tt-cvc-m-primary" ${primaryDisabled ? 'disabled' : ''}>${esc(primaryLabel)}</button>` : ''}
          </div>
        </div>
      </dialog>
    `;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        document.removeEventListener('keydown', onKey);
        closeCvcModal();
      }
    };
    document.addEventListener('keydown', onKey);
    const closeAll = () => {
      document.removeEventListener('keydown', onKey);
      closeCvcModal();
    };
    ov.querySelector('#tt-cvc-m-close').addEventListener('click', closeAll);
    ov.querySelector('#tt-cvc-m-cancel').addEventListener('click', closeAll);
    ov.addEventListener('click', (e) => {
      if (e.target === ov) closeAll();
    });
    return {
      ov,
      bd: ov.querySelector('#tt-cvc-m-bd'),
      primaryBtn: ov.querySelector('#tt-cvc-m-primary'),
      hintEl: ov.querySelector('#tt-cvc-m-hint'),
      close: closeAll
    };
  }

  function renderWeekGridHtml(periods, rows) {
    return `
      <div class="tt-cvc-week-scroll">
        <div class="tt-cvc-week">
          <div class="tt-cvc-week-head">
            <span></span>
            ${periods.map(p => `<span>${esc(p)}</span>`).join('')}
          </div>
          ${rows.map(row => `
            <div class="tt-cvc-week-row">
              <span class="tt-cvc-week-day">${esc(row.day)}</span>
              ${(row.cells || []).map(cell => `
                <span class="tt-cvc-cell tt-cvc-cell--${esc(cell.t || 'free')}" title="${esc([cell.a, cell.b].filter(Boolean).join(' · '))}">
                  <b>${esc(cell.a || '')}</b>
                  <span>${esc(cell.b || '')}</span>
                </span>
              `).join('')}
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  // ── API Helpers ──
  async function apiJson(url, opts = {}) {
    const res = await fetch(url, Object.assign({ headers: getAuthHeaders(opts.headers || {}) }, opts));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error || data?.message || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function fetchOpenWorkspaceClashes() {
    const [deptRes, sharedRes] = await Promise.all([
      apiJson('/api/timetable/workspaces?scope=dept').catch(() => ({ workspaces: [] })),
      apiJson('/api/timetable/workspaces?scope=shared').catch(() => ({ workspaces: [] }))
    ]);
    const allWs = [];
    const seenIds = new Set();
    for (const w of [...(deptRes.workspaces || []), ...(sharedRes.workspaces || [])]) {
      const id = String(w?._id || '');
      if (!id || seenIds.has(id) || w.status !== 'open' || w.isAutogenOnly || w.canOpen === false) continue;
      seenIds.add(id);
      allWs.push(w);
    }
    const items = [];
    const slice = allWs.slice(0, 6);
    const detailsList = await Promise.all(
      slice.map(w => apiJson(`/api/timetable/workspaces/${encodeURIComponent(w._id)}/details`).catch(() => null))
    );
    detailsList.forEach((det, idx) => {
      if (!det || !det.workspace) return;
      const ws = det.workspace;
      const wsId = String(ws._id || slice[idx]._id);
      const wsName = ws.name || ws.trackId || 'Draft workspace';
      const isCoord = Boolean(det.capabilities?.isCoordinator);

      (det.clashes || []).forEach((cl, cIdx) => {
        const k = String(cl.kind || cl.type || '').toLowerCase();
        const isHall = k === 'hall' || k === 'room';
        const dShort = normalizeDayShort(cl.day);
        const pStr = cl.period ? `P${cl.period}` : '';
        const where = [dShort, pStr].filter(Boolean).join(' · ') || (cl.className || 'Workspace');
        const title = isHall
          ? `${cl.roomName || 'Room'} is booked twice`
          : `${cl.teacherName || 'Teacher'} is in two classes at once`;
        const text = cl.message || `${cl.className || 'Class'} overlaps ${cl.otherClassName || cl.layerLabel || 'another class'}.`;
        items.push({
          id: `${wsId}:${cl.id || cIdx}`,
          kind: isHall ? 'hall' : 'teacher',
          kindLabel: isHall ? 'Hall clash' : 'Teacher clash',
          where,
          title,
          text,
          draft: wsName,
          workspaceId: wsId,
          canEdit: isCoord,
          raw: cl
        });
      });

      (det.classes || []).filter(cls => cls && cls.isStale).forEach(cls => {
        items.push({
          id: `stale:${wsId}:${cls.classId}`,
          kind: 'stale',
          kindLabel: 'Out of date',
          where: cls.className || 'Class',
          title: 'The live timetable changed after this draft was made',
          text: `The live schedule for ${cls.className || 'this class'} advanced while this draft was open.`,
          draft: wsName,
          workspaceId: wsId,
          canEdit: isCoord,
          classId: String(cls.classId),
          className: cls.className || 'Class',
          raw: cls
        });
      });
    });
    return items;
  }

  // ── 13 Modal Launchers ──
  function openApproveModal(commit, onUpdated) {
    const Appr = window.TimetableApprovals;
    const classesList = Array.isArray(commit.classNames) && commit.classNames.length
      ? commit.classNames
      : ['Selected classes'];
    const classesHtml = classesList.map(cn => `<div>${esc(cn)}</div>`).join('');
    const changesCount = (commit.changes || []).length;
    const effText = fmtShortDay(commit.effectiveDateKey);
    const row = (commit.approvals || []).find(a => a.canDecide);
    const deptLabel = row?.deptName || 'your department';

    const dlg = mountCvcDialog({
      eyebrow: 'HoD approval',
      title: `Approve for ${deptLabel}`,
      sub: `${commit.trackId} · ${commit.message || commit.workspaceName || 'Timetable update'}`,
      hint: 'Production changes only after commit and go-live.',
      primaryLabel: 'Approve push',
      maxWidth: 560,
      bodyHtml: `
        <div class="tt-cvc-facts">
          <div class="tt-cvc-fact"><div class="tt-cvc-fact-k">Slots changing</div><div class="tt-cvc-fact-v">${esc(changesCount)}</div></div>
          <div class="tt-cvc-fact"><div class="tt-cvc-fact-k">Classes</div><div class="tt-cvc-fact-v" style="display:flex;flex-direction:column;gap:2px;">${classesHtml}</div></div>
          <div class="tt-cvc-fact"><div class="tt-cvc-fact-k">Effective</div><div class="tt-cvc-fact-v">${esc(effText)}</div></div>
        </div>
        <label class="tt-cvc-field">Comment (optional)
          <textarea id="tt-cvc-appr-note" class="tt-cvc-textarea" rows="3" placeholder="Slots and workload checked"></textarea>
        </label>
        <div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>
      `
    });
    dlg.primaryBtn.addEventListener('click', async () => {
      const note = (dlg.bd.querySelector('#tt-cvc-appr-note').value || '').trim();
      const errEl = dlg.bd.querySelector('#tt-cvc-m-err');
      errEl.hidden = true;
      dlg.primaryBtn.disabled = true;
      dlg.primaryBtn.textContent = 'Approving…';
      try {
        notifyUser('Saving approval…', 'saving');
        const res = await Appr.approveCommit(commit.trackId, { deptId: row?.deptId, comment: note || 'Approved' });
        dlg.close();
        notifyUser(res?.needsNewEffectiveDate ? 'Approved. Effective date passed — coordinator notified.' : 'Approval recorded.', res?.needsNewEffectiveDate ? 'warn' : 'success');
        if (typeof onUpdated === 'function') await onUpdated();
      } catch (err) {
        dlg.primaryBtn.disabled = false;
        dlg.primaryBtn.textContent = 'Approve push';
        errEl.textContent = err.message || 'Approval failed';
        errEl.hidden = false;
      }
    });
  }

  function openRejectModal(commit, onUpdated) {
    const Appr = window.TimetableApprovals;
    const row = (commit.approvals || []).find(a => a.canDecide);
    const chips = ['Teacher overloaded', 'Lab not available', 'Wrong period for this subject'];

    const dlg = mountCvcDialog({
      eyebrow: 'HoD decision',
      title: 'Send back to Development',
      sub: `${commit.trackId} · rejecting returns the whole push, not one class.`,
      hint: 'Drafts unlock for the coordinator.',
      primaryLabel: 'Reject push',
      primaryVariant: 'danger',
      primaryDisabled: true,
      maxWidth: 560,
      bodyHtml: `
        <div style="font-size:12px;font-weight:600;">Common reasons</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:-6px;">
          ${chips.map(c => `<button type="button" class="tt-cvc-chip tt-cvc-rej-chip" data-r="${esc(c)}">${esc(c)}</button>`).join('')}
        </div>
        <label class="tt-cvc-field">What needs to change (required)
          <textarea id="tt-cvc-rej-reason" class="tt-cvc-textarea" rows="4" placeholder="Name the slot and the change you want"></textarea>
        </label>
        <div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>
      `
    });
    const ta = dlg.bd.querySelector('#tt-cvc-rej-reason');
    const syncBtn = () => { dlg.primaryBtn.disabled = !ta.value.trim(); };
    ta.addEventListener('input', syncBtn);
    dlg.bd.querySelectorAll('.tt-cvc-rej-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        ta.value = `${btn.dataset.r}: `;
        ta.focus();
        syncBtn();
      });
    });
    dlg.primaryBtn.addEventListener('click', async () => {
      const reason = ta.value.trim();
      if (!reason) return;
      const errEl = dlg.bd.querySelector('#tt-cvc-m-err');
      errEl.hidden = true;
      dlg.primaryBtn.disabled = true;
      dlg.primaryBtn.textContent = 'Rejecting…';
      try {
        notifyUser('Sending back to Development…', 'saving');
        await Appr.rejectCommit(commit.trackId, reason, { deptId: row?.deptId });
        dlg.close();
        notifyUser('Sent back to Development.', 'success');
        if (typeof onUpdated === 'function') await onUpdated();
      } catch (err) {
        dlg.primaryBtn.disabled = false;
        dlg.primaryBtn.textContent = 'Reject push';
        errEl.textContent = err.message || 'Rejection failed';
        errEl.hidden = false;
      }
    });
  }

  function openCommitModal(commit, onUpdated) {
    const Appr = window.TimetableApprovals;
    const effText = fmtShortDay(commit.effectiveDateKey);
    const steps = [
      'The new view is prepared at each class\'s next break.',
      `Maintenance window booking opens for ${effText}.`,
      'Students and staff keep seeing the current timetable until go-live.'
    ];
    const dlg = mountCvcDialog({
      eyebrow: 'Coordinator',
      title: 'Commit this push?',
      sub: `${commit.trackId} · ${commit.message || commit.workspaceName || 'Timetable update'}`,
      hint: 'You can still withdraw before go-live.',
      primaryLabel: 'Commit push',
      maxWidth: 540,
      bodyHtml: `
        <ol class="tt-cvc-steps-ol">
          ${steps.map((t, i) => `<li><span class="tt-cvc-step-num">${i + 1}</span><span>${esc(t)}</span></li>`).join('')}
        </ol>
        <div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>
      `
    });
    dlg.primaryBtn.addEventListener('click', async () => {
      const errEl = dlg.bd.querySelector('#tt-cvc-m-err');
      errEl.hidden = true;
      dlg.primaryBtn.disabled = true;
      dlg.primaryBtn.textContent = 'Committing…';
      try {
        notifyUser('Committing push…', 'saving');
        await Appr.commitPush(commit.trackId);
        dlg.close();
        notifyUser('Push committed.', 'success');
        if (typeof onUpdated === 'function') await onUpdated();
      } catch (err) {
        dlg.primaryBtn.disabled = false;
        dlg.primaryBtn.textContent = 'Commit push';
        errEl.textContent = err.message || 'Commit failed';
        errEl.hidden = false;
      }
    });
  }

  function openWithdrawModal(commit, onUpdated) {
    const Appr = window.TimetableApprovals;
    const steps = [
      'Drafts unlock and can be edited again.',
      'Pending HoD review access ends.',
      'The live timetable is not touched.'
    ];
    const dlg = mountCvcDialog({
      eyebrow: 'Coordinator',
      title: 'Withdraw this push?',
      sub: `${commit.trackId} · ${commit.message || commit.workspaceName || 'Timetable update'}`,
      hint: 'This cannot be undone. You can submit again.',
      primaryLabel: 'Withdraw push',
      primaryVariant: 'danger',
      maxWidth: 500,
      bodyHtml: `
        <ol class="tt-cvc-steps-ol">
          ${steps.map((t, i) => `<li><span class="tt-cvc-step-num">${i + 1}</span><span>${esc(t)}</span></li>`).join('')}
        </ol>
        <div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>
      `
    });
    dlg.primaryBtn.addEventListener('click', async () => {
      const errEl = dlg.bd.querySelector('#tt-cvc-m-err');
      errEl.hidden = true;
      dlg.primaryBtn.disabled = true;
      dlg.primaryBtn.textContent = 'Withdrawing…';
      try {
        notifyUser('Withdrawing push…', 'saving');
        await Appr.withdrawCommit(commit.trackId);
        dlg.close();
        notifyUser('Push withdrawn.', 'success');
        if (typeof onUpdated === 'function') await onUpdated();
      } catch (err) {
        dlg.primaryBtn.disabled = false;
        dlg.primaryBtn.textContent = 'Withdraw push';
        errEl.textContent = err.message || 'Withdraw failed';
        errEl.hidden = false;
      }
    });
  }

  async function openNewDateModal(commit, onUpdated) {
    const Appr = window.TimetableApprovals;
    const effText = fmtShortDay(commit.effectiveDateKey);
    const dlg = mountCvcDialog({
      eyebrow: 'Late approval',
      title: 'Pick a new effective date',
      sub: `${commit.trackId} · ${effText} can no longer go live.`,
      hint: 'Loading available working dates…',
      primaryLabel: 'Save date and re-check',
      primaryDisabled: true,
      maxWidth: 640,
      bodyHtml: `
        <div id="tt-cvc-cal-mount" style="font-size:13px;color:#5c5a80;">Checking calendar and 9 readiness checks…</div>
        <div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>
      `
    });

    const mountEl = dlg.bd.querySelector('#tt-cvc-cal-mount');
    const errEl = dlg.bd.querySelector('#tt-cvc-m-err');
    let calData = null;
    let selectedDate = '';
    let viewMonth = new Date();
    let previewData = null;

    const classIds = (commit.classIds || []).map(String);
    if (commit.workspaceId && classIds.length) {
      calData = await apiJson(`/api/timetable/workspaces/${encodeURIComponent(commit.workspaceId)}/calendar-dates?classIds=${encodeURIComponent(classIds.join(','))}&days=45`).catch(() => null);
    }
    const isDev = Boolean(calData?.allowAnyDate || calData?.devSkipWait);
    dlg.hintEl.textContent = isDev ? 'Test mode: any date from today is accepted.' : 'Earliest date is 7 days from today.';
    selectedDate = calData?.earliestDateKey || new Date().toISOString().slice(0, 10);
    const sdParts = selectedDate.split('-').map(Number);
    if (sdParts.length === 3) viewMonth = new Date(sdParts[0], sdParts[1] - 1, 1);

    async function loadPreview() {
      if (!commit.workspaceId || !classIds.length || !selectedDate) return;
      previewData = await apiJson(`/api/timetable/workspaces/${encodeURIComponent(commit.workspaceId)}/submit-preview?classIds=${encodeURIComponent(classIds.join(','))}&effectiveDate=${encodeURIComponent(selectedDate)}`).catch(() => null);
      renderCal();
    }

    function renderCal() {
      const y = viewMonth.getFullYear();
      const m = viewMonth.getMonth();
      const monthLabel = viewMonth.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
      const daysInMonth = new Date(y, m + 1, 0).getDate();
      const blanks = (new Date(y, m, 1).getDay() + 6) % 7;
      const daysMap = calData?.days || {};
      const todayKey = new Date().toISOString().slice(0, 10);

      let cellsHtml = '<i></i>'.repeat(blanks);
      for (let d = 1; d <= daysInMonth; d++) {
        const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const info = daysMap[key];
        const ok = isDev ? key >= todayKey : (info ? Boolean(info.ok) : false);
        const tag = info?.dayType === 'holiday' ? 'Holiday' : (info?.dayType === 'exam' ? 'Exam' : '');
        const isSel = key === selectedDate;
        cellsHtml += `
          <button type="button" class="tt-cvc-cal-day ${isSel ? 'is-sel' : ''}" data-key="${esc(key)}" ${ok ? '' : 'disabled'} aria-label="${esc(fmtShortDay(key))}">
            <span style="font-size:13px;font-weight:600;">${d}</span>
            ${tag ? `<span style="font-size:9.5px;">${esc(tag)}</span>` : ''}
          </button>
        `;
      }

      const checks = Array.isArray(previewData?.checks) ? previewData.checks : (commit.checks || []);
      const passed = checks.filter(c => c.ok !== false && c.status !== 'fail').length;
      const allOk = checks.length ? checks.every(c => c.ok !== false && c.status !== 'fail') : true;
      dlg.primaryBtn.disabled = !selectedDate || !allOk;

      mountEl.innerHTML = `
        <div>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <button type="button" class="tt-cvc-btn-plain" id="tt-cvc-cal-prev" style="min-height:36px;padding:0 12px;">&lsaquo;</button>
            <strong style="font-size:13px;color:#1d1b3a;">${esc(monthLabel)}</strong>
            <button type="button" class="tt-cvc-btn-plain" id="tt-cvc-cal-next" style="min-height:36px;padding:0 12px;">&rsaquo;</button>
          </div>
          <div class="tt-cvc-cal-weekdays"><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></div>
          <div class="tt-cvc-cal-days">${cellsHtml}</div>
        </div>
        <div style="font-size:12px;font-weight:600;color:#1d1b3a;margin:12px 0 8px;">Checks for ${esc(fmtShortDay(selectedDate))}: ${passed} of ${checks.length || 9} passed</div>
        <div class="tt-cvc-cal-checks">
          ${checks.map(ch => {
            const fail = ch.ok === false || ch.status === 'fail';
            const warn = !fail && (ch.status === 'warn' || (Array.isArray(ch.findings) && ch.findings.some(f => f.level === 'Warning')));
            return `<span class="tt-cvc-cal-ck-pill ${fail ? 'is-fail' : (warn ? 'is-warn' : '')}">${fail ? '✕' : (warn ? '!' : '✓')} ${esc(ch.label || ch.id)}</span>`;
          }).join('')}
        </div>
      `;

      mountEl.querySelector('#tt-cvc-cal-prev').addEventListener('click', () => {
        viewMonth = new Date(y, m - 1, 1);
        renderCal();
      });
      mountEl.querySelector('#tt-cvc-cal-next').addEventListener('click', () => {
        viewMonth = new Date(y, m + 1, 1);
        renderCal();
      });
      mountEl.querySelectorAll('.tt-cvc-cal-day[data-key]').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (btn.disabled) return;
          selectedDate = btn.dataset.key;
          renderCal();
          await loadPreview();
        });
      });
    }

    renderCal();
    await loadPreview();

    dlg.primaryBtn.addEventListener('click', async () => {
      errEl.hidden = true;
      dlg.primaryBtn.disabled = true;
      dlg.primaryBtn.textContent = 'Saving…';
      try {
        notifyUser('Updating effective date…', 'saving');
        await Appr.updateEffectiveDate(commit.trackId, selectedDate);
        dlg.close();
        notifyUser('Effective date updated.', 'success');
        if (typeof onUpdated === 'function') await onUpdated();
      } catch (err) {
        dlg.primaryBtn.disabled = false;
        dlg.primaryBtn.textContent = 'Save date and re-check';
        errEl.textContent = err.message || 'Could not update effective date';
        errEl.hidden = false;
      }
    });
  }

  async function openMaintenanceWindowModal(commit, isResched, onUpdated) {
    const Appr = window.TimetableApprovals;
    let winInfo = {};
    try {
      winInfo = await Appr.fetchCommitWindow(commit.trackId);
    } catch (err) {
      notifyUser('Could not load maintenance window details.', 'error');
      return;
    }

    const winDoc = winInfo.window || {};
    const env = winInfo.envelope || {};
    const effKey = winInfo.effectiveDateKey || commit.effectiveDateKey || '';
    const prevKey = env.previousDateKey || (effKey ? addDaysToKey(effKey, -1) : '');
    const dev = Boolean(env.devSkipWait);

    const fromParts = fmtIstParts(env.allowedFrom);
    const untilParts = fmtIstParts(env.allowedUntil);
    const curParts = isResched && winDoc.startTime ? fmtIstParts(winDoc.startTime) : null;
    const nowParts = fmtIstParts(new Date(Date.now() + 60000).toISOString());

    const dayOptions = [];
    if (dev) {
      dayOptions.push({ key: nowParts.dateKey || effKey, label: `Today (${fmtShortDay(nowParts.dateKey || effKey)}, test)`, defaultTime: nowParts.hhmm || '18:30' });
      if (effKey && effKey !== nowParts.dateKey) {
        dayOptions.push({ key: effKey, label: `${fmtShortDay(effKey)}, effective day`, defaultTime: '06:30' });
      }
    } else {
      if (prevKey) dayOptions.push({ key: prevKey, label: `${fmtShortDay(prevKey)}, from 6:00 PM`, defaultTime: '18:30' });
      if (effKey) dayOptions.push({ key: effKey, label: `${fmtShortDay(effKey)}, until 7:15 AM`, defaultTime: '06:30' });
    }
    if (!dayOptions.length) {
      dayOptions.push({ key: fromParts.dateKey || effKey, label: fmtShortDay(fromParts.dateKey || effKey), defaultTime: '18:30' });
    }

    let pickedDay = curParts?.dateKey && dayOptions.some(o => o.key === curParts.dateKey) ? curParts.dateKey : dayOptions[0].key;
    let pickedTime = curParts?.hhmm || (dev ? nowParts.hhmm : dayOptions[0].defaultTime);
    let pickedDur = Number(winDoc.durationMinutes || (dev ? 5 : 30));
    if (![15, 30, 45, 60].includes(pickedDur)) pickedDur = 30;

    const envelopeBanner = dev
      ? `Test mode: any time from now until ${untilParts.label || ''} ${to12Hour(untilParts.hhmm)} IST is accepted.`
      : `Allowed: ${fmtShortDay(prevKey)} 6:00 PM to ${fmtShortDay(effKey)} 7:15 AM IST. Up to 60 minutes.`;

    const curSummary = winDoc.startTime
      ? `${fmtShortDay(curParts?.dateKey)}, ${to12Hour(curParts?.hhmm)} · ${winDoc.durationMinutes || 30} min`
      : 'not booked';

    const dlg = mountCvcDialog({
      eyebrow: 'Maintenance window',
      title: isResched ? 'Move the go-live window' : 'Book the go-live window',
      sub: isResched ? `${commit.trackId} · now ${curSummary}` : `${commit.trackId} · effective ${fmtShortDay(effKey)}`,
      hint: isResched ? 'Sudo Admin is notified.' : 'Windows never overlap across the college.',
      primaryLabel: isResched ? 'Save new time' : 'Book window',
      maxWidth: 580,
      bodyHtml: `
        <div style="background:#fff0ec;color:#b3361b;border-radius:10px;padding:10px 14px;font-size:12.5px;line-height:1.55;">${esc(envelopeBanner)}</div>
        <div style="font-size:12px;font-weight:600;">Day (IST)</div>
        <div id="tt-cvc-win-days" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:-8px;"></div>
        <div style="display:flex;flex-wrap:wrap;gap:14px;">
          <label class="tt-cvc-field" style="flex:1 1 160px;">Start time (IST)
            <input type="time" id="tt-cvc-win-time" class="tt-cvc-input tt-cvc-mono" value="${esc(pickedTime)}">
          </label>
          <div style="display:flex;flex-direction:column;gap:6px;flex:1 1 240px;">
            <span style="font-size:12px;font-weight:600;">Length</span>
            <div id="tt-cvc-win-durs" style="display:flex;gap:6px;"></div>
          </div>
        </div>
        ${isResched ? `
          <label class="tt-cvc-field">Reason for moving it
            <input type="text" id="tt-cvc-win-reason" class="tt-cvc-input" placeholder="e.g. Evening college event">
          </label>
        ` : ''}
        <div id="tt-cvc-win-note" style="font-size:12.5px;font-weight:600;border-radius:10px;padding:10px 14px;"></div>
        <div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>
      `
    });

    const daysEl = dlg.bd.querySelector('#tt-cvc-win-days');
    const timeInp = dlg.bd.querySelector('#tt-cvc-win-time');
    const dursEl = dlg.bd.querySelector('#tt-cvc-win-durs');
    const noteEl = dlg.bd.querySelector('#tt-cvc-win-note');
    const errEl = dlg.bd.querySelector('#tt-cvc-m-err');

    function isTimeAllowed() {
      if (!pickedDay || !pickedTime) return false;
      const chosenMs = new Date(istKeyTimeToIso(pickedDay, pickedTime)).getTime();
      if (Number.isNaN(chosenMs)) return false;
      const fromMs = env.allowedFrom ? new Date(env.allowedFrom).getTime() : null;
      const untilMs = env.allowedUntil ? new Date(env.allowedUntil).getTime() : null;
      if (fromMs && chosenMs < fromMs) return false;
      if (untilMs && chosenMs > untilMs) return false;
      return true;
    }

    function syncControls() {
      daysEl.innerHTML = dayOptions.map(o => `
        <button type="button" class="tt-cvc-seg-opt" data-day="${esc(o.key)}" aria-pressed="${o.key === pickedDay ? 'true' : 'false'}">${esc(o.label)}</button>
      `).join('');
      daysEl.querySelectorAll('button').forEach(b => {
        b.addEventListener('click', () => {
          pickedDay = b.dataset.day;
          const opt = dayOptions.find(o => o.key === pickedDay);
          if (opt && !curParts) {
            pickedTime = opt.defaultTime;
            timeInp.value = pickedTime;
          }
          syncControls();
        });
      });

      dursEl.innerHTML = [15, 30, 45, 60].map(n => `
        <button type="button" class="tt-cvc-seg-opt" data-dur="${n}" aria-pressed="${pickedDur === n ? 'true' : 'false'}">${n} min</button>
      `).join('');
      dursEl.querySelectorAll('button').forEach(b => {
        b.addEventListener('click', () => {
          pickedDur = Number(b.dataset.dur);
          syncControls();
        });
      });

      const ok = isTimeAllowed();
      dlg.primaryBtn.disabled = !ok;
      if (ok) {
        noteEl.style.background = '#ecebf7';
        noteEl.style.color = '#1d1b3a';
        noteEl.textContent = `App closes on ${fmtShortDay(pickedDay)} from ${to12Hour(pickedTime)} for ${pickedDur} minutes.`;
      } else {
        noteEl.style.background = '#fee2e2';
        noteEl.style.color = '#991b1b';
        noteEl.textContent = 'That time is outside the allowed range.';
      }
    }

    timeInp.addEventListener('input', () => {
      pickedTime = timeInp.value;
      syncControls();
    });
    syncControls();

    dlg.primaryBtn.addEventListener('click', async () => {
      errEl.hidden = true;
      const startIso = istKeyTimeToIso(pickedDay, pickedTime);
      dlg.primaryBtn.disabled = true;
      dlg.primaryBtn.textContent = isResched ? 'Saving…' : 'Booking…';
      try {
        notifyUser(isResched ? 'Rescheduling window…' : 'Booking maintenance window…', 'saving');
        if (isResched) {
          const reasonVal = (dlg.bd.querySelector('#tt-cvc-win-reason')?.value || '').trim();
          await Appr.rescheduleMaintenanceWindow(winDoc._id || winDoc.trackId || '', {
            startTime: startIso,
            durationMinutes: pickedDur,
            reason: reasonVal
          });
        } else {
          await Appr.bookMaintenanceWindow(commit.trackId, {
            startTime: startIso,
            durationMinutes: pickedDur
          });
        }
        dlg.close();
        notifyUser(isResched ? 'Window moved.' : 'Window booked.', 'success');
        if (typeof onUpdated === 'function') await onUpdated();
      } catch (err) {
        dlg.primaryBtn.disabled = false;
        dlg.primaryBtn.textContent = isResched ? 'Save new time' : 'Book window';
        errEl.textContent = err.message || 'Could not save window';
        errEl.hidden = false;
      }
    });
  }

  function openStopMaintenanceModal(commit, isCancelOnly, onUpdated) {
    const Appr = window.TimetableApprovals;
    const winId = commit?.activeWindow?.trackId || '';
    if (!winId) return;
    const dlg = mountCvcDialog({
      eyebrow: isCancelOnly ? 'Scheduled maintenance' : 'Active maintenance',
      title: isCancelOnly ? `Cancel window ${winId}?` : `Stop maintenance ${winId}?`,
      sub: `${commit.trackId} · ${commit.message || commit.workspaceName || 'Timetable update'}`,
      hint: isCancelOnly
        ? 'The commit stays ready so you can book a new window later.'
        : 'Muster comes back online immediately for all teachers and students.',
      primaryLabel: isCancelOnly ? 'Cancel window' : 'Stop maintenance',
      primaryVariant: 'danger',
      maxWidth: 500,
      bodyHtml: `
        <label class="tt-cvc-field">Reason
          <input type="text" id="tt-cvc-stop-reason" class="tt-cvc-input" value="${isCancelOnly ? 'Cancelled by user' : 'Stopped early by user'}">
        </label>
        <div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>
      `
    });
    dlg.primaryBtn.addEventListener('click', async () => {
      const reason = (dlg.bd.querySelector('#tt-cvc-stop-reason').value || '').trim() || (isCancelOnly ? 'Cancelled by user' : 'Stopped early by user');
      const errEl = dlg.bd.querySelector('#tt-cvc-m-err');
      errEl.hidden = true;
      dlg.primaryBtn.disabled = true;
      dlg.primaryBtn.textContent = isCancelOnly ? 'Cancelling…' : 'Stopping…';
      try {
        notifyUser(isCancelOnly ? 'Cancelling window…' : 'Stopping maintenance…', 'saving');
        if (isCancelOnly) await Appr.cancelMaintenanceWindow(winId, reason);
        else await Appr.stopMaintenanceWindow(winId, reason);
        dlg.close();
        notifyUser(isCancelOnly ? 'Window cancelled.' : 'Maintenance stopped. System is online.', 'success');
        if (typeof onUpdated === 'function') await onUpdated();
      } catch (err) {
        dlg.primaryBtn.disabled = false;
        dlg.primaryBtn.textContent = isCancelOnly ? 'Cancel window' : 'Stop maintenance';
        errEl.textContent = err.message || 'Action failed';
        errEl.hidden = false;
      }
    });
  }

  function openPinCommentModal(commit, onUpdated) {
    const Appr = window.TimetableApprovals;
    if (!commit?.workspaceId) {
      notifyUser('Slot comments require a linked workspace.', 'warn');
      return;
    }
    const changeSlots = Array.isArray(commit.changes) && commit.changes.length
      ? commit.changes.slice(0, 6).map(ch => ({
          classId: ch.classId,
          slotKey: `${ch.day}_${ch.period}`,
          label: `${ch.cls} ${ch.slot}`,
          after: ch.after
        }))
      : (commit.slotChoices || []).slice(0, 6).map(s => ({
          classId: s.classId,
          slotKey: s.slotKey,
          label: `${s.className || 'Class'} ${String(s.day || '').slice(0, 3)} P${s.period}`,
          after: [s.subject, s.teacher, s.room].filter(Boolean).join(' · ')
        }));

    let pickedIdx = 0;
    const dlg = mountCvcDialog({
      eyebrow: 'Review comment',
      title: 'Pin a comment to a slot',
      sub: `${commit.trackId} · the coordinator sees it on that slot.`,
      primaryLabel: 'Pin comment',
      primaryDisabled: true,
      maxWidth: 560,
      bodyHtml: `
        <div style="font-size:12px;font-weight:600;">Slot</div>
        <div id="tt-cvc-pin-slots" style="display:flex;flex-direction:column;gap:6px;margin-top:-8px;">
          ${changeSlots.length
            ? changeSlots.map((s, i) => `
              <button type="button" class="tt-cvc-opt" data-idx="${i}" aria-pressed="${i === 0 ? 'true' : 'false'}">
                <span class="tt-cvc-mono" style="font-size:12px;font-weight:600;">${esc(s.label)}</span>
                <span style="font-size:12px;color:#5c5a80;">${esc(s.after || 'Slot')}</span>
              </button>
            `).join('')
            : `<div style="font-size:12.5px;color:#5c5a80;">Workspace-level comment</div>`
          }
        </div>
        <label class="tt-cvc-field">Comment
          <textarea id="tt-cvc-pin-body" class="tt-cvc-textarea" rows="3" placeholder="What should change in this slot?"></textarea>
        </label>
        <div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>
      `
    });

    dlg.bd.querySelectorAll('#tt-cvc-pin-slots .tt-cvc-opt').forEach(btn => {
      btn.addEventListener('click', () => {
        pickedIdx = Number(btn.dataset.idx);
        dlg.bd.querySelectorAll('#tt-cvc-pin-slots .tt-cvc-opt').forEach(b => {
          b.setAttribute('aria-pressed', Number(b.dataset.idx) === pickedIdx ? 'true' : 'false');
        });
      });
    });

    const ta = dlg.bd.querySelector('#tt-cvc-pin-body');
    ta.addEventListener('input', () => { dlg.primaryBtn.disabled = !ta.value.trim(); });

    dlg.primaryBtn.addEventListener('click', async () => {
      const bodyText = ta.value.trim();
      if (!bodyText) return;
      const errEl = dlg.bd.querySelector('#tt-cvc-m-err');
      errEl.hidden = true;
      dlg.primaryBtn.disabled = true;
      dlg.primaryBtn.textContent = 'Pinning…';
      try {
        notifyUser('Pinning comment…', 'saving');
        const picked = changeSlots[pickedIdx] || null;
        await Appr.postSlotComment(commit.workspaceId, {
          draftId: commit.workspaceId,
          anchor: picked
            ? { type: 'slot', classId: picked.classId, slotKey: picked.slotKey }
            : { type: 'workspace', classId: commit.classIds?.[0] || null, slotKey: '' },
          body: bodyText
        });
        dlg.close();
        notifyUser('Comment pinned.', 'success');
        if (typeof onUpdated === 'function') await onUpdated();
      } catch (err) {
        dlg.primaryBtn.disabled = false;
        dlg.primaryBtn.textContent = 'Pin comment';
        errEl.textContent = err.message || 'Could not post comment';
        errEl.hidden = false;
      }
    });
  }

  async function openThreadModal(commit, comment, onUpdated) {
    const Appr = window.TimetableApprovals;
    const slotLbl = comment.anchor?.slotKey
      ? `${comment.className ? comment.className + ' · ' : ''}${comment.anchor.slotKey.replace('_', ' P')}`
      : 'Workspace comment';

    const msgs = [{ who: comment.authorName || 'Faculty', body: decodeHtmlEntities(comment.body || '') }]
      .concat((comment.replies || []).map(r => ({ who: r.who || 'Faculty', body: decodeHtmlEntities(r.body || '') })));

    const canReply = Boolean(commit.viewer?.canComment && commit.workspaceId);
    const dlg = mountCvcDialog({
      eyebrow: 'Comment thread',
      title: slotLbl,
      sub: `${commit.trackId} · ${commit.message || commit.workspaceName || ''}`,
      cancelLabel: 'Close',
      primaryLabel: canReply ? 'Post reply' : '',
      primaryDisabled: true,
      maxWidth: 520,
      bodyHtml: `
        <div id="tt-cvc-thread-msgs" style="display:flex;flex-direction:column;gap:8px;">
          ${msgs.map(m => `
            <div style="background:#f6f5fb;border-radius:12px;padding:10px 14px;">
              <div style="font-size:11.5px;font-weight:600;">${esc(m.who)}</div>
              <div style="font-size:13px;line-height:1.5;margin-top:2px;">${esc(m.body)}</div>
            </div>
          `).join('')}
        </div>
        ${canReply ? `
          <label class="tt-cvc-field">Reply
            <textarea id="tt-cvc-thread-reply" class="tt-cvc-textarea" rows="2" placeholder="Write a reply"></textarea>
          </label>
        ` : ''}
        <div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>
      `
    });

    if (canReply) {
      const ta = dlg.bd.querySelector('#tt-cvc-thread-reply');
      ta.addEventListener('input', () => { dlg.primaryBtn.disabled = !ta.value.trim(); });
      dlg.primaryBtn.addEventListener('click', async () => {
        const text = ta.value.trim();
        if (!text) return;
        const errEl = dlg.bd.querySelector('#tt-cvc-m-err');
        errEl.hidden = true;
        dlg.primaryBtn.disabled = true;
        dlg.primaryBtn.textContent = 'Posting…';
        try {
          notifyUser('Posting reply…', 'saving');
          await Appr.postSlotComment(commit.workspaceId, {
            draftId: commit.workspaceId,
            parentId: comment._id,
            threadId: comment.threadId || comment._id,
            anchor: comment.anchor || { type: 'workspace' },
            body: text
          });
          dlg.close();
          notifyUser('Reply posted.', 'success');
          if (typeof onUpdated === 'function') await onUpdated();
        } catch (err) {
          dlg.primaryBtn.disabled = false;
          dlg.primaryBtn.textContent = 'Post reply';
          errEl.textContent = err.message || 'Reply failed';
          errEl.hidden = false;
        }
      });
    }
  }

  async function openGridModal(commit) {
    const dlg = mountCvcDialog({
      eyebrow: 'Review',
      title: 'Timetable after this push',
      sub: `${commit.trackId} · ${commit.message || commit.workspaceName || ''}`,
      hint: 'Highlighted cells differ from the live timetable.',
      cancelLabel: 'Close',
      primaryLabel: '',
      maxWidth: 920,
      bodyHtml: `<div id="tt-cvc-grid-mount" style="padding:8px 0;">${window.MusterSkeleton ? window.MusterSkeleton.list(4) : 'Loading timetable grid…'}</div>`
    });

    const mountEl = dlg.bd.querySelector('#tt-cvc-grid-mount');
    let detail = uiState.commitCache.get(commit.trackId);
    if (!detail) {
      detail = await apiJson(`/api/timetable/commits/${encodeURIComponent(commit.trackId)}`).catch(() => null);
      if (detail) uiState.commitCache.set(commit.trackId, detail);
    }
    const classes = detail?.classes || [];
    if (!classes.length) {
      mountEl.textContent = 'No class grid snapshot stored for this push.';
      return;
    }

    let activeClsIdx = 0;
    function renderClassGrid() {
      const clsDoc = classes[activeClsIdx] || classes[0];
      const grid = Array.isArray(clsDoc.grid) ? clsDoc.grid : [];
      const changedMap = new Map();
      (clsDoc.changedSlots || []).forEach(cs => {
        if (!cs || !cs.day || !cs.period) return;
        const dShort = normalizeDayShort(cs.day);
        const sp = Math.max(1, Number(cs.span || 1));
        const op = cs.op === 'add' ? 'add' : (cs.op === 'remove' ? 'del' : 'mod');
        for (let off = 0; off < sp; off++) {
          changedMap.set(`${dShort}_${Number(cs.period) + off}`, { op, cs });
        }
      });

      const slotMap = new Map();
      grid.forEach(s => {
        if (!s || !s.day || !s.period || s.isSpanContinuation) return;
        const dShort = normalizeDayShort(s.day);
        const sp = Math.max(1, Number(s.span || 1));
        for (let off = 0; off < sp; off++) {
          slotMap.set(`${dShort}_${Number(s.period) + off}`, s);
        }
      });

      const rows = DAYS_SHORT.map(dShort => ({
        day: dShort,
        cells: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(p => {
          const k = `${dShort}_${p}`;
          const ch = changedMap.get(k);
          const s = slotMap.get(k);
          if (ch && ch.op === 'del') {
            return { a: '− —', b: 'removed', t: 'del' };
          }
          if (ch) {
            const label = s?.subject || ch.cs?.slot?.subject || 'Slot';
            const room = s?.room || ch.cs?.slot?.room || '';
            const prefix = ch.op === 'add' ? '+ ' : '~ ';
            return { a: prefix + label, b: room, t: ch.op };
          }
          if (s) {
            const subj = s.subject || s.activityLabel || 'Slot';
            const tShort = (s.teacher || '').split(/\s+/).map(w => w[0] || '').join('').slice(0, 3).toUpperCase();
            return { a: subj, b: tShort || (s.room || ''), t: 'busy' };
          }
          return { a: '', b: '', t: 'free' };
        })
      }));

      mountEl.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;" id="tt-cvc-grid-tabs">
            ${classes.map((c, idx) => `<button type="button" class="tt-cvc-seg-opt" data-idx="${idx}" aria-pressed="${idx === activeClsIdx ? 'true' : 'false'}">${esc(c.className || 'Class')}</button>`).join('')}
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;font-size:11px;font-weight:600;">
            <span class="tt-cvc-delta tt-cvc-delta--add">+ Added</span>
            <span class="tt-cvc-delta tt-cvc-delta--mod">~ Changed</span>
            <span class="tt-cvc-delta tt-cvc-delta--del">− Removed</span>
          </div>
        </div>
        ${renderWeekGridHtml(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9'], rows)}
      `;
      mountEl.querySelectorAll('#tt-cvc-grid-tabs button').forEach(b => {
        b.addEventListener('click', () => {
          activeClsIdx = Number(b.dataset.idx);
          renderClassGrid();
        });
      });
    }
    renderClassGrid();
  }

  async function openMergeModal(clashItem, onUpdated) {
    const Appr = window.TimetableApprovals;
    const wsId = clashItem.workspaceId;
    const clsId = clashItem.classId;
    const clsName = clashItem.className || 'Class';
    const readOnly = !clashItem.canEdit;

    const dlg = mountCvcDialog({
      eyebrow: 'Draft out of date',
      title: `Bring ${clsName} up to date`,
      sub: 'Comparing your draft against the current live timetable.',
      hint: readOnly ? 'Only the coordinator can merge.' : 'A checkpoint is saved first, so you can undo.',
      primaryLabel: 'Merge',
      primaryDisabled: readOnly,
      maxWidth: 640,
      bodyHtml: `<div id="tt-cvc-merge-mount" style="font-size:13px;color:#5c5a80;">Checking live changes…</div><div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>`
    });

    const mountEl = dlg.bd.querySelector('#tt-cvc-merge-mount');
    const errEl = dlg.bd.querySelector('#tt-cvc-m-err');
    const status = await apiJson(`/api/timetable/workspaces/${encodeURIComponent(wsId)}/classes/${encodeURIComponent(clsId)}/merge-status`).catch(() => null);

    const diffCards = [];
    if (status?.diff) {
      for (const m of (status.diff.modified || []).slice(0, 4)) {
        diffCards.push({
          slot: `${normalizeDayShort(m.day)} P${m.period}`,
          mine: [m.after?.subject, m.after?.teacher].filter(Boolean).join(' · ') || 'Edited',
          live: [m.before?.subject, m.before?.teacher].filter(Boolean).join(' · ') || 'Live'
        });
      }
      for (const a of (status.diff.added || []).slice(0, 2)) {
        diffCards.push({
          slot: `${normalizeDayShort(a.day)} P${a.period}`,
          mine: 'Free',
          live: [a.subject, a.teacher].filter(Boolean).join(' · ') || 'Added live'
        });
      }
    }

    const opts = [
      { key: 'auto', t: 'Merge both (recommended)', d: 'Takes the live changes where you did not edit the same slot.' },
      { key: 'keep-mine', t: 'Keep my slots', d: 'Your draft wins. A reason is recorded.' },
      { key: 'take-production', t: 'Use the live timetable', d: 'Discards your changes for this class.' }
    ];
    let strategy = 'auto';

    function renderBody() {
      const needReason = strategy === 'keep-mine';
      mountEl.innerHTML = `
        ${diffCards.length ? `
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px;margin-bottom:12px;">
            ${diffCards.map(d => `
              <div style="border:1px solid #d3d0ee;border-radius:10px;padding:10px 12px;font-size:12px;line-height:1.6;">
                <b class="tt-cvc-mono">${esc(d.slot)}</b>
                <div>Yours: ${esc(d.mine)}</div>
                <div style="color:#b3361b;">Live: ${esc(d.live)}</div>
              </div>
            `).join('')}
          </div>
        ` : ''}
        <div style="display:flex;flex-direction:column;gap:8px;" id="tt-cvc-merge-opts">
          ${opts.map(o => `
            <button type="button" class="tt-cvc-opt" data-st="${esc(o.key)}" aria-pressed="${o.key === strategy ? 'true' : 'false'}">
              <b style="font-weight:600;">${esc(o.t)}</b>
              <span style="font-size:11.5px;color:#5c5a80;">${esc(o.d)}</span>
            </button>
          `).join('')}
        </div>
        ${needReason ? `
          <label class="tt-cvc-field" style="margin-top:12px;">Reason for keeping yours (required)
            <input type="text" id="tt-cvc-merge-reason" class="tt-cvc-input" placeholder="Kept for the audit log">
          </label>
        ` : ''}
      `;
      const reasonInp = mountEl.querySelector('#tt-cvc-merge-reason');
      const syncBtn = () => {
        dlg.primaryBtn.disabled = readOnly || (strategy === 'keep-mine' && !(reasonInp && reasonInp.value.trim()));
      };
      syncBtn();
      if (reasonInp) reasonInp.addEventListener('input', syncBtn);
      mountEl.querySelectorAll('#tt-cvc-merge-opts .tt-cvc-opt').forEach(b => {
        b.addEventListener('click', () => {
          strategy = b.dataset.st;
          renderBody();
        });
      });
    }
    renderBody();

    dlg.primaryBtn.addEventListener('click', async () => {
      errEl.hidden = true;
      const reasonVal = (mountEl.querySelector('#tt-cvc-merge-reason')?.value || '').trim();
      dlg.primaryBtn.disabled = true;
      dlg.primaryBtn.textContent = 'Merging…';
      try {
        notifyUser('Merging live changes…', 'saving');
        await Appr.mergeDraft(wsId, clsId, strategy === 'keep-mine' ? { strategy, reason: reasonVal } : { strategy });
        uiState.resolvedClashIds.add(clashItem.id);
        dlg.close();
        notifyUser('Draft merged.', 'success');
        if (typeof onUpdated === 'function') await onUpdated();
      } catch (err) {
        dlg.primaryBtn.disabled = false;
        dlg.primaryBtn.textContent = 'Merge';
        errEl.textContent = err.message || 'Merge failed';
        errEl.hidden = false;
      }
    });
  }

  async function openClashModal(clashItem, onUpdated) {
    const readOnly = !clashItem.canEdit;
    const dlg = mountCvcDialog({
      eyebrow: clashItem.kindLabel,
      title: clashItem.title,
      sub: `${clashItem.where} · ${clashItem.draft}`,
      hint: readOnly ? 'Only the coordinator can apply a fix.' : 'Changes the draft only.',
      primaryLabel: 'Apply fix',
      primaryDisabled: true,
      maxWidth: 920,
      bodyHtml: `<div id="tt-cvc-clash-mount" style="font-size:13px;color:#5c5a80;">Inspecting schedule and fix options…</div><div id="tt-cvc-m-err" class="tt-cvc-err" hidden></div>`
    });

    const mountEl = dlg.bd.querySelector('#tt-cvc-clash-mount');
    const errEl = dlg.bd.querySelector('#tt-cvc-m-err');
    const raw = clashItem.raw || {};
    let info = null;
    try {
      info = await apiJson(`/api/timetable/workspaces/${encodeURIComponent(clashItem.workspaceId)}/clash-inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: clashItem.kind,
          type: raw.type || clashItem.kind,
          day: raw.day || '',
          period: raw.period || null,
          classId: raw.classId || null,
          className: raw.className || '',
          otherClassId: raw.otherClassId || null,
          otherClassName: raw.otherClassName || '',
          teacherId: raw.teacherId || null,
          teacherName: raw.teacherName || '',
          roomId: raw.roomId || null,
          roomName: raw.roomName || '',
          layerLabel: raw.layerLabel || '',
          message: raw.message || clashItem.text || ''
        })
      });
    } catch (err) {
      mountEl.textContent = err.message || 'Could not load clash details.';
      return;
    }

    const fixes = Array.isArray(info.fixes) ? info.fixes : [];
    let pickedFix = 0;

    function renderClashBody() {
      dlg.primaryBtn.disabled = readOnly || fixes.length === 0;
      mountEl.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin-bottom:14px;">
          <div style="border:1px solid #d3d0ee;border-radius:12px;padding:12px 14px;">
            <div style="font-size:11px;color:#5c5a80;">You are placing</div>
            <div style="font-size:14px;font-weight:600;color:#1d1b3a;">${esc(info.placing?.title || '')}</div>
            <div style="font-size:12px;color:#5c5a80;">${esc(info.placing?.meta || '')}</div>
          </div>
          <div style="border:1px solid #fca5a5;background:#fee2e2;border-radius:12px;padding:12px 14px;">
            <div style="font-size:11px;color:#991b1b;">Already booked</div>
            <div style="font-size:14px;font-weight:600;color:#991b1b;">${esc(info.booked?.title || '')}</div>
            <div style="font-size:12px;color:#991b1b;">${esc(info.booked?.meta || '')}</div>
          </div>
        </div>
        <div style="font-size:12px;font-weight:600;margin-bottom:8px;">${esc(info.weekTitle || 'This week')}</div>
        ${renderWeekGridHtml(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9'], info.weekGrid || [])}
        <div style="font-size:12px;font-weight:600;margin:14px 0 6px;">Fix it one of these ways</div>
        ${fixes.length
          ? `<div id="tt-cvc-fix-opts" style="display:flex;flex-direction:column;gap:6px;">
              ${fixes.map((fx, idx) => `
                <button type="button" class="tt-cvc-opt" data-idx="${idx}" aria-pressed="${idx === pickedFix ? 'true' : 'false'}">
                  <b style="font-weight:600;">${esc(fx.title)}</b>
                  <span style="font-size:11.5px;color:#5c5a80;">${esc(fx.desc)}</span>
                </button>
              `).join('')}
            </div>`
          : `<div style="font-size:12.5px;color:#5c5a80;">No automatic slot or room swap satisfies every rule. Edit this slot directly in Timetable Matrix.</div>`
        }
      `;
      mountEl.querySelectorAll('#tt-cvc-fix-opts .tt-cvc-opt').forEach(b => {
        b.addEventListener('click', () => {
          pickedFix = Number(b.dataset.idx);
          mountEl.querySelectorAll('#tt-cvc-fix-opts .tt-cvc-opt').forEach(x => {
            x.setAttribute('aria-pressed', Number(x.dataset.idx) === pickedFix ? 'true' : 'false');
          });
        });
      });
    }
    renderClashBody();

    dlg.primaryBtn.addEventListener('click', async () => {
      const fx = fixes[pickedFix];
      if (!fx) return;
      errEl.hidden = true;
      dlg.primaryBtn.disabled = true;
      dlg.primaryBtn.textContent = 'Applying…';
      try {
        notifyUser('Applying clash fix…', 'saving');
        await apiJson(`/api/timetable/workspaces/${encodeURIComponent(clashItem.workspaceId)}/clash-apply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ classId: fx.classId, strategy: fx.strategy, payload: fx.payload })
        });
        uiState.resolvedClashIds.add(clashItem.id);
        dlg.close();
        notifyUser('Draft updated.', 'success');
        if (typeof onUpdated === 'function') await onUpdated();
      } catch (err) {
        dlg.primaryBtn.disabled = false;
        dlg.primaryBtn.textContent = 'Apply fix';
        errEl.textContent = err.message || 'Could not apply fix';
        errEl.hidden = false;
      }
    });
  }

  function renderSkeletonHtml() {
    const qCards = [1, 2, 3, 4].map(() => `
      <div class="tt-cvc-qcard" style="cursor:default;pointer-events:none;">
        <div class="tt-cvc-qcard-top">
          <span class="tt-cvc-sk tt-cvc-sk--chip" style="width:92px;"></span>
          <span class="tt-cvc-sk tt-cvc-sk--chip" style="width:68px;"></span>
        </div>
        <div class="tt-cvc-sk tt-cvc-sk--line" style="width:86%;height:16px;"></div>
        <div class="tt-cvc-qcard-meta">
          <span class="tt-cvc-sk tt-cvc-sk--line" style="width:118px;height:12px;"></span>
          <span class="tt-cvc-sk tt-cvc-sk--line" style="width:76px;height:12px;"></span>
        </div>
      </div>
    `).join('');

    const stepBars = [1, 2, 3, 4, 5].map(() => `
      <li class="tt-cvc-step">
        <span class="tt-cvc-sk" style="height:6px;border-radius:3px;width:100%;"></span>
        <span class="tt-cvc-sk tt-cvc-sk--line" style="width:72%;height:12px;"></span>
      </li>
    `).join('');

    const tableRows = [1, 2, 3, 4].map(() => `
      <div style="display:grid;grid-template-columns:13% 13% 37% 37%;gap:10px;padding:12px 0;border-bottom:1px solid #ecebf7;">
        <span class="tt-cvc-sk tt-cvc-sk--line" style="width:70%;"></span>
        <span class="tt-cvc-sk tt-cvc-sk--line" style="width:65%;"></span>
        <span class="tt-cvc-sk tt-cvc-sk--line" style="width:82%;"></span>
        <span class="tt-cvc-sk tt-cvc-sk--line" style="width:86%;"></span>
      </div>
    `).join('');

    return `
      <div class="tt-cvc-ldb" aria-hidden="true"></div>
      <div class="tt-cvc-toolbar" aria-busy="true">
        <span class="sr-only">Loading Conflict and Verification Center</span>
        <div class="tt-cvc-filters">
          <span class="tt-cvc-sk tt-cvc-sk--pill" style="width:74px;"></span>
          <span class="tt-cvc-sk tt-cvc-sk--pill" style="width:114px;"></span>
          <span class="tt-cvc-sk tt-cvc-sk--pill" style="width:104px;"></span>
          <span class="tt-cvc-sk tt-cvc-sk--pill" style="width:112px;"></span>
          <span class="tt-cvc-sk tt-cvc-sk--pill" style="width:94px;"></span>
        </div>
        <span class="tt-cvc-sk tt-cvc-sk--btn" style="width:260px;"></span>
      </div>
      <div class="tt-cvc-split" aria-hidden="true">
        <section class="tt-cvc-queue">${qCards}</section>
        <article class="tt-cvc-detail">
          <div class="tt-cvc-detail-hd">
            <div class="tt-cvc-detail-title-col" style="flex:1 1 320px;">
              <div style="display:flex;gap:8px;">
                <span class="tt-cvc-sk tt-cvc-sk--chip" style="width:84px;"></span>
                <span class="tt-cvc-sk tt-cvc-sk--chip" style="width:128px;"></span>
              </div>
              <div class="tt-cvc-sk tt-cvc-sk--line" style="width:68%;height:22px;"></div>
              <div class="tt-cvc-sk tt-cvc-sk--line" style="width:44%;height:13px;"></div>
              <div style="display:flex;gap:6px;">
                <span class="tt-cvc-sk tt-cvc-sk--chip" style="width:64px;"></span>
                <span class="tt-cvc-sk tt-cvc-sk--chip" style="width:64px;"></span>
              </div>
            </div>
            <div class="tt-cvc-eff-box" style="min-width:120px;display:flex;flex-direction:column;gap:6px;align-items:flex-end;">
              <span class="tt-cvc-sk tt-cvc-sk--line" style="width:76px;height:11px;"></span>
              <span class="tt-cvc-sk tt-cvc-sk--line" style="width:88px;height:16px;"></span>
            </div>
          </div>
          <ol class="tt-cvc-stepper">${stepBars}</ol>
          <div class="tt-cvc-next-banner">
            <div style="flex:1 1 260px;display:flex;flex-direction:column;gap:6px;">
              <span class="tt-cvc-sk tt-cvc-sk--line" style="width:46%;height:15px;background:#dcdaf0;"></span>
              <span class="tt-cvc-sk tt-cvc-sk--line" style="width:74%;height:12px;background:#dcdaf0;"></span>
            </div>
            <span class="tt-cvc-sk tt-cvc-sk--btn" style="width:118px;background:#dcdaf0;"></span>
          </div>
          <div class="tt-cvc-subtabs" style="gap:12px;padding-bottom:8px;">
            <span class="tt-cvc-sk tt-cvc-sk--line" style="width:94px;height:18px;"></span>
            <span class="tt-cvc-sk tt-cvc-sk--line" style="width:94px;height:18px;"></span>
            <span class="tt-cvc-sk tt-cvc-sk--line" style="width:104px;height:18px;"></span>
            <span class="tt-cvc-sk tt-cvc-sk--line" style="width:102px;height:18px;"></span>
          </div>
          <div class="tt-cvc-changes-bar">
            <div class="tt-cvc-delta-pills">
              <span class="tt-cvc-sk tt-cvc-sk--chip" style="width:82px;height:26px;"></span>
              <span class="tt-cvc-sk tt-cvc-sk--chip" style="width:86px;height:26px;"></span>
              <span class="tt-cvc-sk tt-cvc-sk--chip" style="width:86px;height:26px;"></span>
            </div>
            <span class="tt-cvc-sk tt-cvc-sk--btn" style="width:164px;"></span>
          </div>
          <div>${tableRows}</div>
        </article>
      </div>
    `;
  }

  // ── Main Renderer ──
  const TimetableConflictCenter = {
    fetchOpenWorkspaceClashes,

    render(containerEl, opts = {}) {
      if (!containerEl) return;
      if (uiState.countdownTimer) {
        clearInterval(uiState.countdownTimer);
        uiState.countdownTimer = null;
      }

      const commits = Array.isArray(opts.commits) ? opts.commits : [];
      const clashes = Array.isArray(opts.clashes) ? opts.clashes : [];
      const loading = Boolean(opts.loading);
      const onRefresh = opts.onRefresh || (async () => {});
      const onBackToWorkspace = opts.onBackToWorkspace || null;
      const mountHistory = opts.mountHistory || null;

      if (opts.restricted) {
        containerEl.innerHTML = `
          <div class="tt-cvc-root">
            <div class="tt-cvc-restricted">
              <h1>Only coordinators and HoDs can open this</h1>
              <p>Your admin account cannot review or approve timetable pushes. Ask your department's timetable coordinator if you need a change.</p>
              <button type="button" class="tt-cvc-btn-navy" id="tt-cvc-back-ws">Back to Timetable Workspace</button>
            </div>
          </div>
        `;
        containerEl.querySelector('#tt-cvc-back-ws')?.addEventListener('click', () => {
          if (typeof onBackToWorkspace === 'function') onBackToWorkspace();
        });
        return;
      }

      const needsCount = commits.filter(isActionNeeded).length;
      const openClashCount = clashes.filter(c => !uiState.resolvedClashIds.has(c.id)).length;
      const summaryLine = needsCount
        ? `${needsCount} ${needsCount === 1 ? 'push is' : 'pushes are'} waiting on you · ${openClashCount} open ${openClashCount === 1 ? 'clash' : 'clashes'}`
        : `Nothing is waiting on you · ${openClashCount} open ${openClashCount === 1 ? 'clash' : 'clashes'}`;

      const badgeEl = document.getElementById('approval-count');
      if (badgeEl) {
        if (needsCount > 0) {
          badgeEl.textContent = String(needsCount);
          badgeEl.classList.add('tt-cvc-sb-badge');
          badgeEl.style.display = 'inline-flex';
        } else {
          badgeEl.textContent = '';
          badgeEl.style.display = 'none';
        }
      }

      const tab = uiState.tab;
      const filtersMeta = [
        ['all', 'All'],
        ['needs', 'Needs you'],
        ['review', 'In review'],
        ['golive', 'Going live'],
        ['closed', 'Closed']
      ].map(([k, lbl]) => ({
        key: k,
        label: lbl,
        count: commits.filter(c => inFilterBucket(c, k)).length
      }));

      const q = uiState.search.trim().toLowerCase();
      const shownCommits = commits
        .filter(c => {
          if (!inFilterBucket(c, uiState.filter)) return false;
          if (!q) return true;
          const hay = `${c.trackId || ''} ${c.message || ''} ${c.workspaceName || ''} ${(c.classNames || []).join(' ')}`.toLowerCase();
          return hay.includes(q);
        })
        .sort((a, b) => (isActionNeeded(b) ? 1 : 0) - (isActionNeeded(a) ? 1 : 0));

      const cur = shownCommits.find(c => c.trackId === uiState.selectedTrackId)
        || shownCommits[0]
        || null;
      if (cur) uiState.selectedTrackId = cur.trackId;

      let bodyHtml = '';
      if (loading && !commits.length && tab !== 'history') {
        bodyHtml = renderSkeletonHtml();
      } else if (tab === 'pushes') {
        const filterHtml = `
          <div class="tt-cvc-toolbar">
            <div class="tt-cvc-filters">
              ${filtersMeta.map(f => `
                <button type="button" class="tt-cvc-chip" data-filter="${esc(f.key)}" aria-pressed="${uiState.filter === f.key ? 'true' : 'false'}">
                  ${esc(f.label)} <b style="font-weight:700;">${f.count}</b>
                </button>
              `).join('')}
            </div>
            <input type="search" class="tt-cvc-search" id="tt-cvc-search" aria-label="Search pushes" placeholder="Search id, title or class" value="${esc(uiState.search)}">
          </div>
        `;

        const queueHtml = loading && !commits.length
          ? (window.MusterSkeleton ? window.MusterSkeleton.list(4) : `<div class="tt-cvc-empty">Loading timetable pushes…</div>`)
          : (!shownCommits.length
              ? `<div class="tt-cvc-empty">
                  <span>${commits.length ? 'No pushes match this filter.' : 'No workspace pushes submitted yet.'}</span>
                  ${commits.length ? `<button type="button" class="tt-cvc-btn-plain" id="tt-cvc-show-all">Show all pushes</button>` : ''}
                </div>`
              : shownCommits.map(c => {
                  const m = commitStatusMeta(c);
                  const mine = isActionNeeded(c);
                  const selected = cur && c.trackId === cur.trackId;
                  return `
                    <button type="button" class="tt-cvc-qcard" data-track="${esc(c.trackId)}" aria-pressed="${selected ? 'true' : 'false'}">
                      <span class="tt-cvc-qcard-top">
                        <span class="tt-cvc-pill ${esc(m.cls)}">${esc(m.label)}</span>
                        ${mine ? `<span class="tt-cvc-turn"><span class="tt-cvc-turn-dot"></span>Your turn</span>` : ''}
                      </span>
                      <span class="tt-cvc-qcard-title">${esc(c.message || c.workspaceName || 'Timetable Update')}</span>
                      <span class="tt-cvc-qcard-meta">
                        <span class="tt-cvc-mono">${esc(c.trackId)}</span>
                        <span>${esc(fmtShortDay(c.effectiveDateKey))}</span>
                      </span>
                    </button>
                  `;
                }).join('')
            );

        let detailHtml = '';
        if (cur) {
          const curMeta = commitStatusMeta(cur);
          const v = cur.viewer || {};
          const approvals = Array.isArray(cur.approvals) ? cur.approvals : [];
          const pendingAppr = approvals.filter(a => a.status === 'pending');
          const doneAppr = approvals.length - pendingAppr.length;
          const isBooked = cur.windowBooking?.status === 'booked';
          const isLive = ['deployed', 'deployed_with_warnings'].includes(cur.status);
          const atStep = cur.status === 'pending_approval' ? 1
            : (cur.status === 'approved' ? 2
            : (cur.status === 'committed' ? (isBooked ? 4 : 3)
            : (isLive ? 5 : 1)));

          const stepLabels = ['Submitted', 'HoD approval', 'Commit', 'Book window', 'Live'];
          const stepperHtml = stepLabels.map((lbl, idx) => {
            const isBad = cur.status === 'rejected' && idx === 1;
            const isDone = !isBad && idx < atStep;
            const isNow = !isBad && idx === atStep;
            return `
              <li class="tt-cvc-step ${isBad ? 'is-bad' : (isDone ? 'is-done' : (isNow ? 'is-now' : ''))}">
                <span class="tt-cvc-step-bar"></span>
                <span class="tt-cvc-step-lbl">${esc(isBad ? 'Rejected' : lbl)}</span>
              </li>
            `;
          }).join('');

          let nextTitle = '';
          let nextText = '';
          const actions = [];
          const isLate = Boolean(cur.needsNewEffectiveDate && ['pending_approval', 'approved'].includes(cur.status));
          if (isLate) {
            nextTitle = 'The effective date has passed';
            nextText = v.canPickNewDate
              ? 'Pick a new working date from the calendar. All 9 checks run again.'
              : 'Waiting for the coordinator to pick a new date.';
            if (v.canPickNewDate) actions.push({ id: 'newdate', label: 'Pick new date', cls: 'tt-cvc-btn-main' });
          } else if (cur.status === 'pending_approval' && v.canApproveOwnRow) {
            const mineRow = approvals.find(a => a.canDecide);
            nextTitle = `Your approval is needed for ${mineRow?.deptName || 'your department'}`;
            nextText = 'The live timetable stays as it is until you approve and the coordinator commits.';
            actions.push({ id: 'approve', label: 'Approve', cls: 'tt-cvc-btn-main' });
            actions.push({ id: 'reject', label: 'Reject', cls: 'tt-cvc-btn-danger-out' });
          } else if (cur.status === 'pending_approval') {
            const waiters = pendingAppr.map(a => a.hodName || a.deptName).filter(Boolean).join(' and ') || 'HoD';
            nextTitle = `Waiting on ${waiters}`;
            nextText = 'A reminder goes out every day at 9:00 AM until they decide.';
          } else if (cur.status === 'approved') {
            nextTitle = v.canCommit ? 'HoDs have approved. Commit the push' : 'Approved. Waiting for the coordinator to commit';
            nextText = 'Committing opens maintenance window booking. The live timetable does not change yet.';
            if (v.canCommit) actions.push({ id: 'commit', label: 'Commit push', cls: 'tt-cvc-btn-main' });
          } else if (cur.status === 'committed' && !isBooked) {
            nextTitle = 'Book a maintenance window';
            nextText = `Choose a time between 6:00 PM the day before and 7:15 AM on ${fmtShortDay(cur.effectiveDateKey)}.`;
            if (v.canBookWindow) actions.push({ id: 'book', label: 'Book window', cls: 'tt-cvc-btn-main' });
          } else if (cur.status === 'committed') {
            const winParts = cur.goLiveAt ? fmtIstParts(cur.goLiveAt) : null;
            const winLabel = winParts?.dateKey ? `${fmtShortDay(winParts.dateKey)}, ${to12Hour(winParts.hhmm)}` : 'Scheduled';
            const isWinActive = cur.activeWindow?.status === 'active';
            nextTitle = isWinActive ? `Maintenance active (${cur.activeWindow.trackId})` : `Goes live ${winLabel}`;
            nextText = isWinActive
              ? 'Timetable maintenance is currently running. Stop it early to reopen Muster immediately.'
              : `The app closes for this window. ${cur.goLiveAt ? fmtCountdown(cur.goLiveAt) : ''}`;
            if (v.canStopWindow && cur.activeWindow?.trackId) actions.push({ id: 'stopwin', label: 'Stop maintenance', cls: 'tt-cvc-btn-danger-out' });
            if (v.canCancelWindow && cur.activeWindow?.trackId) actions.push({ id: 'cancelwin', label: 'Cancel window', cls: 'tt-cvc-btn-danger-out' });
            if (v.canRescheduleWindow) actions.push({ id: 'resched', label: 'Reschedule', cls: 'tt-cvc-btn-plain' });
          } else if (cur.status === 'rejected') {
            const rejRow = approvals.find(a => a.status === 'rejected');
            nextTitle = 'Returned to Development';
            nextText = rejRow?.comment ? `Reason: ${rejRow.comment}` : 'Drafts unlocked for revision.';
          } else if (cur.status === 'withdrawn') {
            nextTitle = 'Withdrawn';
            nextText = 'The drafts are unlocked and can be edited again.';
          } else {
            nextTitle = 'This push is live';
            nextText = `In effect since ${fmtShortDay(cur.effectiveDateKey)}.`;
          }
          if (v.canWithdraw) {
            actions.push({ id: 'withdraw', label: 'Withdraw', cls: 'tt-cvc-btn-danger-out' });
          }

          const changes = Array.isArray(cur.changes) ? cur.changes : [];
          const diffCounts = cur.diffCounts || {
            added: changes.filter(x => x.op === 'add').length,
            modified: changes.filter(x => x.op === 'mod').length,
            removed: changes.filter(x => x.op === 'del').length
          };
          const checks = Array.isArray(cur.checks) ? cur.checks : [];
          const checksPassed = checks.filter(k => k.status !== 'fail').length;
          const comments = Array.isArray(cur.comments) ? cur.comments : [];
          const notified = Array.isArray(cur.notified) ? cur.notified : [];

          const subTabs = [
            ['changes', `Changes (${changes.length})`],
            ['checks', `Checks (${checksPassed}/${checks.length || 9})`],
            ['approvals', `Approvals (${doneAppr}/${approvals.length})`],
            ['comments', `Comments (${comments.length})`]
          ];

          let subHtml = '';
          if (uiState.subTab === 'changes') {
            subHtml = `
              <div class="tt-cvc-changes-bar">
                <div class="tt-cvc-delta-pills">
                  <span class="tt-cvc-delta tt-cvc-delta--add">+ ${diffCounts.added} added</span>
                  <span class="tt-cvc-delta tt-cvc-delta--mod">~ ${diffCounts.modified} changed</span>
                  <span class="tt-cvc-delta tt-cvc-delta--del">− ${diffCounts.removed} removed</span>
                </div>
                <button type="button" class="tt-cvc-btn-navy" id="tt-cvc-open-grid">Open timetable grid</button>
              </div>
              <div class="tt-cvc-table-wrap">
                <table class="tt-cvc-table">
                  <thead>
                    <tr>
                      <th scope="col" style="width:13%;">Class</th>
                      <th scope="col" style="width:13%;">Slot</th>
                      <th scope="col" style="width:37%;">Now live</th>
                      <th scope="col" style="width:37%;">After this push</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${changes.length
                      ? changes.map(r => {
                          const sign = r.op === 'add' ? '+' : (r.op === 'del' ? '−' : '~');
                          return `
                            <tr>
                              <th scope="row">${esc(r.cls)}</th>
                              <td class="tt-cvc-mono">${esc(r.slot)}</td>
                              <td style="color:#5c5a80;">${esc(r.before)}</td>
                              <td><span class="tt-cvc-sign-tag tt-cvc-sign-tag--${esc(r.op)}">${sign}</span>${esc(r.after)}</td>
                            </tr>
                          `;
                        }).join('')
                      : `<tr><td colspan="4" style="color:#5c5a80;">No slot changes recorded in this commit summary.</td></tr>`
                    }
                  </tbody>
                </table>
              </div>
            `;
          } else if (uiState.subTab === 'checks') {
            subHtml = `
              <div class="tt-cvc-checks-grid">
                ${checks.map(k => {
                  const st = k.status || 'pass';
                  const word = st === 'fail' ? 'Failed' : (st === 'warn' ? 'Warning' : 'Passed');
                  return `
                    <div class="tt-cvc-check-box ${st === 'warn' ? 'is-warn' : (st === 'fail' ? 'is-fail' : '')}">
                      <div class="tt-cvc-check-hd">
                        <span>${esc(k.label)}</span>
                        <span class="tt-cvc-check-word--${esc(st)}">${word}</span>
                      </div>
                      ${k.message ? `<div class="tt-cvc-check-msg">${esc(k.message)}</div>` : ''}
                    </div>
                  `;
                }).join('')}
              </div>
            `;
          } else if (uiState.subTab === 'approvals') {
            const hasCse = (cur.classNames || []).some(n => /\bCSE\b/i.test(String(n))) || approvals.some(a => /\bCSE\b/i.test(String(a.deptName)));
            const noticeText = notified.length
              ? `${notified.map(n => `${n.deptName || 'Partner dept'} (${n.hodName || 'HoD'})`).join(', ')} notified for combined section — does not approve.`
              : '';
            subHtml = `
              ${hasCse ? `<div class="tt-cvc-appr-note">CSE classes need only the CSE HoD's approval.</div>` : ''}
              ${noticeText ? `<div class="tt-cvc-notified-banner">${esc(noticeText)}</div>` : ''}
              <div class="tt-cvc-appr-grid">
                ${approvals.map(a => {
                  const st = a.status || 'pending';
                  const pillCls = st === 'approved' ? 'tt-cvc-pill--approved' : (st === 'rejected' ? 'tt-cvc-pill--rejected' : 'tt-cvc-pill--pending');
                  const word = st === 'approved' ? 'Approved' : (st === 'rejected' ? 'Rejected' : 'Pending');
                  const rem = Number(a.reminderCount || 0);
                  const meta = a.decidedAt
                    ? `Decided ${fmtWhen(a.decidedAt)}`
                    : `${rem} reminder${rem === 1 ? '' : 's'} sent · daily 9:00 AM`;
                  return `
                    <div class="tt-cvc-appr-card">
                      <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
                        <b style="font-size:13px;">${esc(a.deptName || 'Department')} department</b>
                        <span class="tt-cvc-pill ${pillCls}">${word}</span>
                      </div>
                      <div style="font-size:12px;color:#5c5a80;">HoD: ${esc(a.hodName || 'Assigned HoD')}</div>
                      <div style="font-size:12px;color:#5c5a80;">${esc(meta)}</div>
                      ${a.comment ? `<div class="tt-cvc-appr-quote">“${esc(a.comment)}”</div>` : ''}
                    </div>
                  `;
                }).join('')}
              </div>
            `;
          } else {
            subHtml = `
              <div class="tt-cvc-comments-list">
                ${comments.length
                  ? comments.map((cm, idx) => {
                      const slotLbl = cm.anchor?.slotKey
                        ? `${cm.className ? cm.className + ' · ' : ''}${cm.anchor.slotKey.replace('_', ' P')}`
                        : 'Workspace';
                      const rCount = Array.isArray(cm.replies) ? cm.replies.length : 0;
                      const stateTxt = cm.status === 'resolved'
                        ? 'resolved'
                        : `${rCount} ${rCount === 1 ? 'reply' : 'replies'} · open`;
                      return `
                        <div class="tt-cvc-comment-card">
                          <div style="flex:1 1 280px;">
                            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:11.5px;">
                              <span class="tt-cvc-slot-badge">${esc(slotLbl)}</span>
                              <b>${esc(cm.authorName || 'Faculty')}</b>
                              <span style="color:#5c5a80;">${esc(stateTxt)}</span>
                            </div>
                            <div style="font-size:13px;margin-top:6px;line-height:1.5;">${esc(decodeHtmlEntities(cm.body || ''))}</div>
                          </div>
                          <div style="display:flex;gap:8px;">
                            <button type="button" class="tt-cvc-btn-plain tt-cvc-cm-thread" data-idx="${idx}">Thread</button>
                            ${v.canComment && cm.status !== 'resolved' ? `<button type="button" class="tt-cvc-btn-plain tt-cvc-cm-resolve" data-cid="${esc(cm._id)}">Resolve</button>` : ''}
                          </div>
                        </div>
                      `;
                    }).join('')
                  : `<div style="font-size:13px;color:#5c5a80;padding:8px 0;">No comments yet. Pin one to the slot you want changed.</div>`
                }
                ${v.canComment && cur.workspaceId ? `<button type="button" class="tt-cvc-btn-plain" id="tt-cvc-open-pin" style="align-self:flex-start;">Pin a comment to a slot</button>` : ''}
              </div>
            `;
          }

          detailHtml = `
            <article class="tt-cvc-detail">
              <div class="tt-cvc-detail-hd">
                <div class="tt-cvc-detail-title-col">
                  <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                    <span class="tt-cvc-pill ${esc(curMeta.cls)}">${esc(curMeta.label)}</span>
                    <span class="tt-cvc-mono" style="font-size:12px;font-weight:500;color:#5c5a80;">${esc(cur.trackId)}</span>
                  </div>
                  <h2>${esc(cur.message || cur.workspaceName || 'Timetable Update')}</h2>
                  <div class="tt-cvc-detail-sub">Submitted by ${esc(cur.author?.name || 'Coordinator')}${cur.createdAt ? ` · ${esc(fmtWhen(cur.createdAt))}` : ''}</div>
                  <div class="tt-cvc-class-chips">
                    ${(cur.classNames || []).map(cn => `<span class="tt-cvc-class-chip">${esc(cn)}</span>`).join('')}
                  </div>
                </div>
                <div class="tt-cvc-eff-box">
                  <div class="tt-cvc-eff-box-lbl">Effective from</div>
                  <div class="tt-cvc-eff-box-val">${esc(fmtShortDay(cur.effectiveDateKey))}</div>
                </div>
              </div>

              <ol class="tt-cvc-stepper" aria-label="Progress">${stepperHtml}</ol>

              <div class="tt-cvc-next-banner">
                <div style="flex:1 1 260px;">
                  <div class="tt-cvc-next-title">${esc(nextTitle)}</div>
                  <div class="tt-cvc-next-text" id="tt-cvc-next-text">${esc(nextText)}</div>
                </div>
                ${actions.length ? `
                  <div class="tt-cvc-next-actions">
                    ${actions.map(a => `<button type="button" class="${esc(a.cls)} tt-cvc-next-act" data-act="${esc(a.id)}">${esc(a.label)}</button>`).join('')}
                  </div>
                ` : ''}
              </div>

              <div class="tt-cvc-subtabs">
                ${subTabs.map(([k, lbl]) => `
                  <button type="button" class="tt-cvc-subtab" data-sub="${esc(k)}" aria-pressed="${uiState.subTab === k ? 'true' : 'false'}">${esc(lbl)}</button>
                `).join('')}
              </div>

              ${subHtml}
            </article>
          `;
        }

        bodyHtml = `
          ${filterHtml}
          <div class="tt-cvc-split">
            <section class="tt-cvc-queue" aria-label="Push queue">${queueHtml}</section>
            ${detailHtml}
          </div>
        `;
      } else if (tab === 'clashes') {
        const firstOpen = clashes.find(c => !uiState.resolvedClashIds.has(c.id));
        bodyHtml = `
          <div class="tt-cvc-clash-list">
            ${clashes.length
              ? clashes.map(x => {
                  const done = uiState.resolvedClashIds.has(x.id);
                  const pillCls = done ? 'tt-cvc-pill--pending' : (x.kind === 'stale' ? 'tt-cvc-pill--stale' : 'tt-cvc-pill--clash');
                  const btnLbl = done ? 'Done' : (x.kind === 'stale' ? 'Review and merge' : (x.canEdit ? 'Resolve' : 'View'));
                  const isMain = !done && x.canEdit && firstOpen && firstOpen.id === x.id;
                  return `
                    <div class="tt-cvc-clash-card">
                      <div class="tt-cvc-clash-body">
                        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                          <span class="tt-cvc-pill ${pillCls}">${esc(done ? 'Resolved' : x.kindLabel)}</span>
                          <span class="tt-cvc-mono" style="font-size:12px;font-weight:500;color:#5c5a80;">${esc(x.where)}</span>
                        </div>
                        <div class="tt-cvc-clash-title">${esc(x.title)}</div>
                        <div class="tt-cvc-clash-text">${esc(done ? 'Updated in workspace draft.' : x.text)}</div>
                        <div class="tt-cvc-clash-draft">Found in ${esc(x.draft)}</div>
                      </div>
                      <button type="button" class="${isMain ? 'tt-cvc-btn-main' : 'tt-cvc-btn-plain'} tt-cvc-clash-go" data-cid="${esc(x.id)}" ${done ? 'disabled' : ''}>${esc(btnLbl)}</button>
                    </div>
                  `;
                }).join('')
              : `<div class="tt-cvc-empty">No open clashes or out-of-date drafts in your active workspaces.</div>`
            }
            <p class="tt-cvc-clash-foot">When a slot clashes, the HoD of the department that owns the clashed class is notified. Only the coordinator can change a draft.</p>
          </div>
        `;
      } else {
        bodyHtml = `<div class="tt-cvc-history-card" id="tt-cvc-history-mount"></div>`;
      }

      const showLdb = loading && commits.length > 0 && tab !== 'history';
      containerEl.innerHTML = `
        <div class="tt-cvc-root">
          ${showLdb ? '<div class="tt-cvc-ldb" aria-hidden="true"></div>' : ''}
          <div class="tt-cvc-hd">
            <div>
              <h1>Conflict &amp; Verification Center</h1>
              <p class="tt-cvc-summary">${loading && !commits.length ? 'Loading pushes and open clashes…' : esc(summaryLine)}</p>
            </div>
            <div class="tt-cvc-hd-actions">
              <div class="tt-cvc-seg" role="tablist" aria-label="Verification sections">
                <button type="button" class="tt-cvc-seg-btn" data-tab="pushes" aria-pressed="${tab === 'pushes' ? 'true' : 'false'}">Pushes</button>
                <button type="button" class="tt-cvc-seg-btn" data-tab="clashes" aria-pressed="${tab === 'clashes' ? 'true' : 'false'}">Clashes (${openClashCount})</button>
                <button type="button" class="tt-cvc-seg-btn" data-tab="history" aria-pressed="${tab === 'history' ? 'true' : 'false'}">History</button>
              </div>
              <button type="button" class="tt-cvc-btn-plain" id="tt-cvc-refresh" ${loading ? 'disabled' : ''}>${loading ? 'Refreshing…' : 'Refresh'}</button>
            </div>
          </div>
          ${bodyHtml}
        </div>
      `;

      // Bind Top Controls
      containerEl.querySelectorAll('.tt-cvc-seg-btn[data-tab]').forEach(btn => {
        btn.addEventListener('click', () => {
          uiState.tab = btn.dataset.tab;
          TimetableConflictCenter.render(containerEl, opts);
        });
      });

      containerEl.querySelector('#tt-cvc-refresh')?.addEventListener('click', async () => {
        uiState.commitCache.clear();
        notifyUser('Refreshing Conflict & Verification Center…', 'saving');
        await onRefresh();
        notifyUser('Up to date.', 'success');
      });

      // Bind Pushes Controls
      containerEl.querySelectorAll('.tt-cvc-chip[data-filter]').forEach(btn => {
        btn.addEventListener('click', () => {
          uiState.filter = btn.dataset.filter;
          uiState.selectedTrackId = '';
          TimetableConflictCenter.render(containerEl, opts);
        });
      });

      const searchEl = containerEl.querySelector('#tt-cvc-search');
      if (searchEl) {
        searchEl.addEventListener('input', () => {
          const pos = searchEl.selectionStart || searchEl.value.length;
          uiState.search = searchEl.value;
          TimetableConflictCenter.render(containerEl, opts);
          const nextSearch = containerEl.querySelector('#tt-cvc-search');
          if (nextSearch) {
            nextSearch.focus();
            try { nextSearch.setSelectionRange(pos, pos); } catch (_) {}
          }
        });
      }

      containerEl.querySelector('#tt-cvc-show-all')?.addEventListener('click', () => {
        uiState.filter = 'all';
        uiState.search = '';
        TimetableConflictCenter.render(containerEl, opts);
      });

      containerEl.querySelectorAll('.tt-cvc-qcard[data-track]').forEach(btn => {
        btn.addEventListener('click', () => {
          uiState.selectedTrackId = btn.dataset.track;
          uiState.subTab = 'changes';
          TimetableConflictCenter.render(containerEl, opts);
        });
      });

      containerEl.querySelectorAll('.tt-cvc-subtab[data-sub]').forEach(btn => {
        btn.addEventListener('click', () => {
          uiState.subTab = btn.dataset.sub;
          TimetableConflictCenter.render(containerEl, opts);
        });
      });

      if (cur) {
        containerEl.querySelectorAll('.tt-cvc-next-act[data-act]').forEach(btn => {
          btn.addEventListener('click', () => {
            const act = btn.dataset.act;
            if (act === 'approve') openApproveModal(cur, onRefresh);
            else if (act === 'reject') openRejectModal(cur, onRefresh);
            else if (act === 'commit') openCommitModal(cur, onRefresh);
            else if (act === 'withdraw') openWithdrawModal(cur, onRefresh);
            else if (act === 'newdate') openNewDateModal(cur, onRefresh);
            else if (act === 'book') openMaintenanceWindowModal(cur, false, onRefresh);
            else if (act === 'resched') openMaintenanceWindowModal(cur, true, onRefresh);
            else if (act === 'stopwin') openStopMaintenanceModal(cur, false, onRefresh);
            else if (act === 'cancelwin') openStopMaintenanceModal(cur, true, onRefresh);
          });
        });

        containerEl.querySelector('#tt-cvc-open-grid')?.addEventListener('click', () => openGridModal(cur));
        containerEl.querySelector('#tt-cvc-open-pin')?.addEventListener('click', () => openPinCommentModal(cur, onRefresh));

        containerEl.querySelectorAll('.tt-cvc-cm-thread').forEach(btn => {
          btn.addEventListener('click', () => {
            const cm = (cur.comments || [])[Number(btn.dataset.idx)];
            if (cm) openThreadModal(cur, cm, onRefresh);
          });
        });

        containerEl.querySelectorAll('.tt-cvc-cm-resolve').forEach(btn => {
          btn.addEventListener('click', async () => {
            try {
              notifyUser('Resolving comment…', 'saving');
              await window.TimetableApprovals.resolveSlotComment(cur.workspaceId, btn.dataset.cid);
              notifyUser('Comment resolved.', 'success');
              await onRefresh();
            } catch (err) {
              notifyUser(err.message || 'Could not resolve comment.', 'error');
            }
          });
        });

        if (cur.status === 'committed' && cur.windowBooking?.status === 'booked' && cur.goLiveAt) {
          const textEl = containerEl.querySelector('#tt-cvc-next-text');
          if (textEl) {
            uiState.countdownTimer = setInterval(() => {
              if (!document.body.contains(textEl)) {
                clearInterval(uiState.countdownTimer);
                uiState.countdownTimer = null;
                return;
              }
              textEl.textContent = `The app closes for this window. ${fmtCountdown(cur.goLiveAt)}`;
            }, 30000);
          }
        }
      }

      // Bind Clashes Controls
      containerEl.querySelectorAll('.tt-cvc-clash-go[data-cid]').forEach(btn => {
        btn.addEventListener('click', () => {
          const item = clashes.find(c => c.id === btn.dataset.cid);
          if (!item) return;
          if (item.kind === 'stale') openMergeModal(item, onRefresh);
          else openClashModal(item, onRefresh);
        });
      });

      // Mount History View when History tab active
      if (tab === 'history') {
        const histEl = containerEl.querySelector('#tt-cvc-history-mount');
        if (histEl && typeof mountHistory === 'function') {
          mountHistory(histEl);
        }
      }
    }
  };

  window.TimetableConflictCenter = TimetableConflictCenter;
})(typeof window !== 'undefined' ? window : global);
