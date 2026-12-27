// ── EAMS WARDEN HOSTEL PORTAL PAGE LOGIC ──

let currentRollCall = null;
let currentRoster = [];
let qrInterval = null;
let wakeLock = null;
let activeCallTarget = null;

function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

document.addEventListener('DOMContentLoaded', () => {
  initHostelPage();
  setupTabs();
  setupCorridorMode();
  if (window.PageRoutes) window.PageRoutes.start(); // URL plan 7g: /hostel/leaves
  fetch('/api/settings/public?_t=' + Date.now(), { cache: 'no-store' })
    .then(r => r.ok ? r.json() : null)
    .then(pub => { if (pub) applyHostelPortalSettings(pub); })
    .catch(() => {});
});

function applyHostelPortalSettings(pub) {
  if (!pub) return;
  window._pubSettings = pub;
  if (pub.pages && pub.pages.pageHostel === 'hidden') {
    window.location.replace('/index.html');
    return;
  }
  if (window.MusterFeatureLock && pub.pages && pub.pages.pageHostel === 'disabled') {
    var rootEl = document.querySelector('.main') || document.body;
    window.MusterFeatureLock.renderDisabledBanner(rootEl, {
      bannerId: 'hostel-portal-lock',
      title: 'Hostel Management Portal is Disabled',
      message: 'This portal is currently set to Disabled in Control Center -> Pages & Portals.',
      disabledSettings: [{ key: 'pages.pageHostel', label: 'Hostel Portal (pages.pageHostel)' }]
    });
  }
}
window.addEventListener('muster:settings-updated', function (e) {
  if (e && e.detail && e.detail.pub) applyHostelPortalSettings(e.detail.pub);
});

async function initHostelPage() {
  try {
    const res = await apiCall('GET', '/hostel/rollcalls/today');
    if (res && res.data) {
      currentRollCall = res.data;
      updateHeaderAndStatus();
      await loadRosterSheet();
      await loadPendingLeavesCount();
    }
  } catch (err) {
    // BUG-020: Replace loading placeholders with a clear empty state instead of spinning forever
    const msg = (err && err.message && /block/i.test(err.message)) ? err.message : 'No hostel block assigned yet. Ask a Sudo Admin to add or assign a hostel block.';
    const titleEl = document.getElementById('block-name-display');
    if (titleEl) titleEl.textContent = 'No Hostel Block Assigned';
    const badgeEl = document.getElementById('hostel-block-badge');
    if (badgeEl) badgeEl.textContent = 'Setup Required';
    const rosterEl = document.getElementById('roster-list') || document.getElementById('hostel-roster') || document.querySelector('.roster-body, .card-body');
    if (rosterEl) {
      rosterEl.innerHTML = `<div style="padding:28px 20px;text-align:center;color:var(--tmu,#64748b);font-size:13.5px;border:1px dashed var(--br,#cbd5e1);border-radius:12px;margin:12px 0;">${esc(msg)}</div>`;
    }
    if (typeof dbToast === 'function') dbToast(msg, 'warning');
  } finally {
    if (window.MusterLoader) window.MusterLoader.done();
  }
}

function updateHeaderAndStatus() {
  if (!currentRollCall) return;
  const rc = currentRollCall;
  const block = rc.blockId || {};

  document.getElementById('block-name-display').textContent = block.name ? `${block.name} (${block.code || ''})` : 'Hostel Block';
  document.getElementById('hostel-block-badge').textContent = `Night Roll Call · ${rc.date}`;

  const pill = document.getElementById('rollcall-status-pill');
  pill.textContent = rc.status.toUpperCase();
  pill.className = `hostel-status-pill ${rc.status}`;

  const openBtn = document.getElementById('open-rollcall-btn');
  const qrBtn = document.getElementById('show-lobby-qr-btn');
  const closeBtn = document.getElementById('close-rollcall-btn');
  const verifyBtn = document.getElementById('verify-rollcall-btn');

  openBtn.style.display = rc.status === 'scheduled' ? 'inline-flex' : 'none';
  qrBtn.style.display = rc.status === 'open' ? 'inline-flex' : 'none';
  closeBtn.style.display = rc.status === 'open' ? 'inline-flex' : 'none';
  verifyBtn.style.display = rc.status === 'closed' ? 'inline-flex' : 'none';

  updateStats(rc.counts);
}

function updateStats(counts = {}) {
  document.getElementById('stat-total').textContent = counts.total || 0;
  document.getElementById('stat-present').textContent = counts.present || 0;
  document.getElementById('stat-late').textContent = counts.late || 0;
  document.getElementById('stat-leave').textContent = counts.leave || 0;
  document.getElementById('stat-medical').textContent = counts.medical || 0;
  document.getElementById('stat-excused').textContent = counts.excused || 0;
  document.getElementById('stat-absent').textContent = counts.absent || 0;
}

async function loadRosterSheet() {
  if (!currentRollCall) return;
  try {
    const res = await apiCall('GET', `/hostel/rollcalls/${currentRollCall._id}/sheet`);
    if (res && res.data) {
      currentRoster = res.data.sheet || [];
      renderRoster();
    }
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t load the resident roster', 'error', err);
  }
}

function renderRoster() {
  const container = document.getElementById('roster-cards-container');
  const searchQ = (document.getElementById('roster-search')?.value || '').toLowerCase().trim();
  const filterStatus = document.getElementById('roster-filter-status')?.value || 'all';

  const filtered = currentRoster.filter(item => {
    const s = item.student || {};
    const room = item.roomId || {};
    const name = (s.fullName || '').toLowerCase();
    const regNo = (s.registerNo || '').toLowerCase();
    const rNo = (room.roomNo || '').toLowerCase();

    const matchesSearch = !searchQ || name.includes(searchQ) || regNo.includes(searchQ) || rNo.includes(searchQ);
    if (!matchesSearch) return false;

    if (filterStatus === 'all') return true;
    if (filterStatus === 'unmarked') return item.status.includes('Absent');
    if (filterStatus === 'spot-check') return item.isSpotCheck;
    return item.status === filterStatus;
  });

  if (!filtered.length) {
    container.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:40px;color:var(--hostel-muted);font-weight:600;">No residents matching current filters.</div>';
    return;
  }

  // A phone shows 20 at a time (js/shared/phonePortal.shared.js)
  const phone = window.MusterPhone;
  const shown = phone ? phone.part('residents', filtered, renderRoster) : filtered;
  container.innerHTML = shown.map(item => {
    const s = item.student || {};
    const room = item.roomId || {};
    const isLocked = item.locked;
    const isSpot = item.isSpotCheck;
    const parentPhone = (s.guardians && s.guardians[0] && s.guardians[0].phone) || s.phone || '';

    let statusPillClass = 'pri';
    if (item.status === 'Present') statusPillClass = 'succ';
    else if (item.status === 'Late') statusPillClass = 'warn';
    else if (item.status.includes('Absent')) statusPillClass = 'danger';
    else if (item.status === 'On leave') statusPillClass = 'info';

    return `
      <div class="resident-card ${isSpot ? 'spot-check-flag' : ''}">
        <div class="resident-header">
          <div class="resident-info">
            <div class="resident-avatar">${esc((s.fullName || '?')[0])}</div>
            <div>
              <div class="resident-name">${esc(s.fullName || 'Resident')}</div>
              <div class="resident-sub">${esc(s.registerNo || item.studentTrackId)} · ${esc(s.class || '')}</div>
            </div>
          </div>
          <div style="text-align:right;">
            <span class="room-bed-pill">Room ${esc(room.roomNo || 'N/A')}</span>
            <div style="margin-top:4px;">
              <span class="pill ${statusPillClass}" style="font-size:10.5px;">${esc(item.status)}</span>
            </div>
          </div>
        </div>

        ${isSpot ? '<div style="font-size:11px;font-weight:700;color:#d97706;"><re-icon icon="alert-triangle"></re-icon> Selected for In-Person Spot Check</div>' : ''}
        ${item.note ? `<div style="font-size:11.5px;color:var(--hostel-muted);font-style:italic;">Note: ${esc(item.note)}</div>` : ''}

        <div class="resident-actions">
          ${!isLocked ? `
            <button type="button" class="quick-btn btn-present" onclick="quickMark('${esc(item.studentTrackId)}', 'Present')"><re-icon icon="check"></re-icon> Present</button>
            <button type="button" class="quick-btn btn-late" onclick="quickMark('${esc(item.studentTrackId)}', 'Late')"><re-icon icon="timer"></re-icon> Late</button>
            <button type="button" class="quick-btn btn-absent" onclick="quickMark('${esc(item.studentTrackId)}', 'Absent (confirmed)')"><re-icon icon="x"></re-icon> Absent</button>
          ` : '<span style="font-size:11px;color:var(--hostel-muted);font-weight:600;"><re-icon icon="lock"></re-icon> Locked (Approved Pass/Medical)</span>'}

          ${parentPhone ? `
            <button type="button" class="quick-btn btn-call" onclick="openCallModal('${esc(item.studentTrackId)}', '${esc(parentPhone)}', '${esc(s.fullName)}')"><re-icon icon="monitor"></re-icon> Call Parent</button>
          ` : ''}
        </div>
      </div>
    `;
  }).join('') + (phone ? phone.moreButton('residents') : '');
}

// Quick Mark Attendance Exception
async function quickMark(studentTrackId, status) {
  if (!currentRollCall) return;
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
  try {
    await withBtn(btn, { busy: 'Marking…', done: 'Marked' }, async () => {
      const res = await apiCall('POST', `/hostel/rollcalls/${currentRollCall._id}/mark`, {
        items: [{ studentTrackId, status, note: `Marked ${status} by warden` }]
      });
      if (res && res.ok) {
        currentRollCall.counts = res.counts || currentRollCall.counts;
        updateStats(currentRollCall.counts);
        const rec = currentRoster.find(r => r.studentTrackId === studentTrackId);
        if (rec) rec.status = status;
        renderRoster();
      }
      return res;
    });
  } catch (err) {
    var msg = status === 'Present' ? 'Something went wrong while marking the student. Try again, or reload the page if it keeps happening.' : (status === 'Late' ? 'Unable to mark the student right now. Check your connection and try again.' : 'Couldn’t mark the student. Please try again in a moment.');
    if (typeof dbToast === 'function') dbToast(msg, 'error', err);
  }
}

// Open Roll Call Handler
document.getElementById('open-rollcall-btn')?.addEventListener('click', async () => {
  if (!currentRollCall) return;
  const ok = await showConfirm(
    'Open tonight’s roll call?\n\nThis will auto-lock approved leaves/medical and enable lobby QR check-in.',
    'Open Night Roll Call',
    null,
    null,
    { confirmText: 'Open Roll Call' }
  );
  if (!ok) return;
  try {
    await withBtn(document.getElementById('open-rollcall-btn'), { busy: 'Opening…', done: 'Opened' }, async () => {
      const res = await apiCall('POST', `/hostel/rollcalls/${currentRollCall._id}/open`);
      if (res && res.data) {
        currentRollCall = res.data;
        updateHeaderAndStatus();
        await loadRosterSheet();
      }
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Unable to open the roll call right now', 'error', err);
  }
});

// Close Roll Call Handler
document.getElementById('close-rollcall-btn')?.addEventListener('click', async () => {
  if (!currentRollCall) return;
  const ok = await showConfirm(
    'Close roll call?\n\nUnmarked residents will be flagged as unverified and spot-checks will be drawn.',
    'Close Night Roll Call',
    null,
    null,
    { type: 'warn', confirmText: 'Close Roll Call' }
  );
  if (!ok) return;
  try {
    await withBtn(document.getElementById('close-rollcall-btn'), { busy: 'Closing…', done: 'Closed' }, async () => {
      const res = await apiCall('POST', `/hostel/rollcalls/${currentRollCall._id}/close`);
      if (res && res.data) {
        currentRollCall = res.data;
        updateHeaderAndStatus();
        await loadRosterSheet();
      }
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Something went wrong while closing the roll call', 'error', err);
  }
});

// Finalize Verification Handler
document.getElementById('verify-rollcall-btn')?.addEventListener('click', async () => {
  if (!currentRollCall) return;
  const ok = await showConfirm(
    'Finalize verification?\n\nAll room checks and parent calls should be completed before finalizing.',
    'Finalize Roll Call Verification',
    null,
    null,
    { confirmText: 'Finalize & Submit' }
  );
  if (!ok) return;
  try {
    await withBtn(document.getElementById('verify-rollcall-btn'), { busy: 'Finalizing…', done: 'Finalized' }, async () => {
      const res = await apiCall('POST', `/hostel/rollcalls/${currentRollCall._id}/verify`);
      if (res && res.data) {
        currentRollCall = res.data;
        updateHeaderAndStatus();
        await loadRosterSheet();
      }
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('We couldn’t finalize the roll call just now', 'error', err);
  }
});

// ── LOBBY QR ROTATION MODAL ──
document.getElementById('show-lobby-qr-btn')?.addEventListener('click', () => {
  openQRModal();
});

function openQRModal() {
  const modal = document.getElementById('qr-modal');
  if (!modal) return;
  modal.style.display = 'flex';

  // Request Wake Lock so warden's display doesn't dim
  if ('wakeLock' in navigator) {
    navigator.wakeLock.request('screen').then(lock => {
      wakeLock = lock;
    }).catch(() => {});
  }

  if (qrInterval) { clearInterval(qrInterval); qrInterval = null; }
  refreshQRToken();
  qrInterval = setInterval(refreshQRToken, 1000);
}

function closeQRModal() {
  const modal = document.getElementById('qr-modal');
  if (modal) modal.style.display = 'none';
  if (qrInterval) { clearInterval(qrInterval); qrInterval = null; }
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

async function refreshQRToken() {
  if (!currentRollCall) return;
  try {
    const res = await apiCall('GET', `/hostel/rollcalls/${currentRollCall._id}/qr`);
    if (res && res.data) {
      const { token, expiresInMs } = res.data;
      const target = document.getElementById('qr-code-target');
      if (target && typeof qrcode === 'function') {
        const qr = qrcode(0, 'M');
        qr.addData(token);
        qr.make();
        target.innerHTML = qr.createImgTag(5, 8);
      }
      const secsLeft = Math.ceil(expiresInMs / 1000);
      const secsEl = document.getElementById('qr-seconds-left');
      if (secsEl) secsEl.textContent = secsLeft;

      const progressEl = document.getElementById('qr-timer-progress');
      if (progressEl) progressEl.style.width = `${(secsLeft / 15) * 100}%`;

      document.getElementById('qr-live-scans').textContent = currentRollCall.counts.present || 0;
    }
  } catch (err) {}
}

// ── PARENT CALL LOG MODAL ──
function openCallModal(studentTrackId, phone, name) {
  activeCallTarget = { studentTrackId, phone, name };
  const modal = document.getElementById('parent-call-modal');
  document.getElementById('call-modal-resident-name').textContent = `Resident: ${name}`;
  const phoneInput = document.getElementById('parent-phone-number');
  const dialLink = document.getElementById('tap-to-call-link');

  phoneInput.value = phone;
  dialLink.href = `tel:${phone}`;
  modal.style.display = 'flex';
}

function closeCallModal() {
  const modal = document.getElementById('parent-call-modal');
  if (modal) modal.style.display = 'none';
  activeCallTarget = null;
}

document.getElementById('save-parent-call-btn')?.addEventListener('click', async () => {
  if (!activeCallTarget || !currentRollCall) return;
  const outcome = document.getElementById('call-outcome-select').value;
  const note = document.getElementById('call-notes-input').value;

  try {
    await withBtn(document.getElementById('save-parent-call-btn'), { busy: 'Saving…', done: 'Saved', onDone: () => closeCallModal() }, async () => {
      const res = await apiCall('POST', `/hostel/rollcalls/${currentRollCall._id}/parent-call`, {
        studentTrackId: activeCallTarget.studentTrackId,
        number: activeCallTarget.phone,
        outcome,
        note,
      });
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t save the call log', 'error', err);
  }
});

// Search and filter listeners
document.getElementById('roster-search')?.addEventListener('input', renderRoster);
document.getElementById('roster-filter-status')?.addEventListener('change', renderRoster);

// ── TAB SWITCHER ──
function setupTabs() {
  document.querySelectorAll('.hostel-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.hostel-tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.hostel-tab-pane').forEach(p => p.style.display = 'none');

      btn.classList.add('active');
      const tabId = btn.dataset.tab;
      const targetPane = document.getElementById(`tab-${tabId}`);
      if (targetPane) targetPane.style.display = 'block';

      if (tabId === 'leaves') loadPendingLeaves();
      if (tabId === 'rooms') loadRoomsOccupancy();
    });
  });
}

// ── LEAVES QUEUE ──
async function loadPendingLeavesCount() {
  try {
    const res = await apiCall('GET', '/hostel/leaves?status=pending_warden');
    if (res && res.data) {
      const badge = document.getElementById('pending-leaves-badge');
      if (badge) badge.textContent = res.data.length || 0;
    }
  } catch (err) {}
}

async function loadPendingLeaves() {
  const container = document.getElementById('leaves-container');
  if (container && window.MusterSkeleton) container.innerHTML = window.MusterSkeleton.list(4);
  try {
    const res = await apiCall('GET', '/hostel/leaves');
    if (res && res.data) {
      const leaves = res.data;
      if (!leaves.length) {
        container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--hostel-muted);font-weight:600;">No active passes or pending leaves.</div>';
        return;
      }

      container.innerHTML = leaves.map(l => {
        const s = l.student || {};
        const isPending = l.status === 'pending_warden' || l.status === 'pending_parent_call';
        return `
          <div class="leave-card">
            <div class="leave-header">
              <div>
                <span class="pill ${l.type === 'home' ? 'info' : 'pri'}" style="text-transform:uppercase;font-size:10px;">${esc(l.type)}</span>
                <b style="margin-left:6px;font-size:14.5px;">${esc(s.fullName || 'Resident')}</b> (${esc(s.registerNo || l.studentTrackId)})
              </div>
              <span class="pill warn" style="font-size:11px;">${esc(l.status)}</span>
            </div>
            <div style="font-size:12.5px;color:var(--hostel-text);">
              <b>Destination:</b> ${esc(l.destination)} · <b>Dates:</b> ${new Date(l.from).toLocaleDateString()} to ${new Date(l.to).toLocaleDateString()}
            </div>
            <div style="font-size:12px;color:var(--hostel-muted);">
              <b>Reason:</b> ${esc(l.reason)}
            </div>
            <div style="display:flex;align-items:center;gap:8px;margin-top:6px;">
              <span class="smart-check-pill ${l.autoApproved ? 'smart-check-pass' : 'smart-check-warn'}">
                ${l.autoApproved ? '<re-icon icon="check"></re-icon> Within Outing Quota' : '<re-icon icon="alert-triangle"></re-icon> Requires Warden Check'}
              </span>
              ${l.parentCall?.status === 'consent' ? '<span class="smart-check-pill smart-check-pass"><re-icon icon="check"></re-icon> Parent Consent Logged</span>' : '<span class="smart-check-pill smart-check-warn"><re-icon icon="hourglass"></re-icon> Parent Call Needed</span>'}
            </div>
            ${isPending ? `
              <div style="display:flex;gap:8px;margin-top:8px;">
                <button type="button" class="btn-pri" style="height:32px;padding:0 12px;font-size:12px;" onclick="decideLeave('${esc(l._id)}', 'approve')">Approve Pass</button>
                <button type="button" class="btn-out" style="height:32px;padding:0 12px;font-size:12px;color:#dc2626;" onclick="decideLeave('${esc(l._id)}', 'reject')">Reject</button>
              </div>
            ` : ''}
          </div>
        `;
      }).join('');
    }
  } catch (err) {
    container.innerHTML = '<div style="color:#dc2626;padding:20px;">Failed to load leaves.</div>';
  }
}

async function decideLeave(leaveId, action) {
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : null;
  try {
    await withBtn(btn, {
      busy: action === 'approve' ? 'Approving Pass…' : 'Rejecting…',
      done: action === 'approve' ? 'Approved Pass' : 'Rejected'
    }, async () => {
      const res = await apiCall('POST', `/hostel/leaves/${leaveId}/${action}`);
      if (res && res.ok) {
        loadPendingLeaves();
        loadPendingLeavesCount();
      }
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast(action === 'approve' ? 'Couldn’t update the leave pass. Please try again.' : 'We couldn’t update the leave pass just now. Please try again in a moment.', 'error', err);
  }
}

// ── ROOMS & ALLOCATIONS ──
async function loadRoomsOccupancy() {
  const container = document.getElementById('rooms-grid-container');
  const allocContainer = document.getElementById('pending-allocations-container');
  if (allocContainer && window.MusterSkeleton) allocContainer.innerHTML = window.MusterSkeleton.list(2);
  if (container && window.MusterSkeleton) container.innerHTML = window.MusterSkeleton.cards(4, false);
  try {
    // 1. Pending allocations
    const allocRes = await apiCall('GET', '/hostel/allocations?status=pending');
    if (allocRes && allocRes.data) {
      const allocs = allocRes.data;
      if (!allocs.length) {
        allocContainer.innerHTML = '<div style="font-size:12.5px;color:var(--hostel-muted);">No pending bed requests.</div>';
      } else {
        allocContainer.innerHTML = allocs.map(a => {
          const s = a.student || {};
          const r = a.roomId || {};
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;background:var(--hostel-card-bg);border:1.5px solid var(--hostel-border);padding:10px 14px;border-radius:10px;margin-bottom:8px;">
              <div>
                <b>${esc(s.fullName || 'Resident')}</b> (${esc(s.registerNo || a.studentTrackId)})
                <div style="font-size:12px;color:var(--hostel-muted);">Requested: Room ${esc(r.roomNo || '')} · Bed ${esc(a.bed)}</div>
              </div>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn-pri" style="height:30px;padding:0 10px;font-size:11.5px;" onclick="approveAllocation('${esc(a._id)}')">Approve</button>
                <button type="button" class="btn-out" style="height:30px;padding:0 10px;font-size:11.5px;color:#dc2626;" onclick="rejectAllocation('${esc(a._id)}')">Reject</button>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    // 2. Room matrix
    const blockId = currentRollCall?.blockId?._id || currentRollCall?.blockId;
    const roomRes = await apiCall('GET', `/hostel/rooms/free${blockId ? `?blockId=${blockId}` : ''}`);
    if (roomRes && roomRes.data) {
      const rooms = roomRes.data;
      if (!rooms.length) {
        container.innerHTML = '<div style="padding:20px;text-align:center;color:var(--gM);font-size:13px;">No vacant rooms available in this block.</div>';
        return;
      }
      container.innerHTML = rooms.map(r => `
        <div style="background:var(--hostel-card-bg);border:1.5px solid var(--hostel-border);padding:12px 14px;border-radius:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <b style="font-size:14px;">Room ${esc(r.roomNo)}</b>
            <span class="pill ${r.availableCount > 0 ? 'succ' : 'warn'}" style="font-size:10px;">${r.availableCount} / ${r.capacity} Free</span>
          </div>
          <div style="font-size:11.5px;color:var(--hostel-muted);margin-top:4px;">Floor ${r.floor}</div>
          <div style="display:flex;gap:4px;margin-top:8px;">
            ${(r.beds || []).map(b => {
              const isTaken = (r.takenBeds || []).includes(b);
              return `<span style="padding:2px 7px;border-radius:4px;font-size:10px;font-weight:700;background:${isTaken ? '#cbd5e1' : '#dcfce7'};color:${isTaken ? '#475569' : '#166534'};">${esc(b)}</span>`;
            }).join('')}
          </div>
        </div>
      `).join('');
    }
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t load available hostel rooms', 'error', err);
  }
}

window.addEventListener('beforeunload', () => {
  if (qrInterval) { clearInterval(qrInterval); qrInterval = null; }
});

async function approveAllocation(id) {
  const safeSelId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(id || '')) : String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector(`[data-alloc-approve="${safeSelId}"]`);
  try {
    await withBtn(btn, { busy: 'Approving…', done: 'Approved' }, async () => {
      const res = await apiCall('POST', `/hostel/allocations/${encodeURIComponent(id)}/approve`);
      if (res && res.ok) {
        loadRoomsOccupancy();
      }
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('Couldn’t approve the allocation', 'error', err);
  }
}

async function rejectAllocation(id) {
  const safeSelId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(String(id || '')) : String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const btn = (typeof event !== 'undefined' && event && event.target) ? event.target.closest('button') : document.querySelector(`[data-alloc-reject="${safeSelId}"]`);
  try {
    await withBtn(btn, { busy: 'Rejecting…', done: 'Rejected' }, async () => {
      const res = await apiCall('POST', `/hostel/allocations/${encodeURIComponent(id)}/reject`, { reason: 'Rejected by warden' });
      if (res && res.ok) {
        loadRoomsOccupancy();
      }
      return res;
    });
  } catch (err) {
    if (typeof dbToast === 'function') dbToast('The allocation wasn’t rejected', 'error', err);
  }
}

// ── CORRIDOR DARK MODE TOGGLE ──
function setupCorridorMode() {
  const toggleBtn = document.getElementById('corridor-mode-toggle');
  const saved = localStorage.getItem('hostel_corridor_mode') === 'true';
  if (saved) document.body.classList.add('corridor-dark-mode');

  toggleBtn?.addEventListener('click', () => {
    document.body.classList.toggle('corridor-dark-mode');
    const isDark = document.body.classList.contains('corridor-dark-mode');
    localStorage.setItem('hostel_corridor_mode', String(isDark));
    toggleBtn.innerHTML = isDark ? '<re-icon icon="sparkles"></re-icon> Light Mode' : '<re-icon icon="history"></re-icon> Corridor Mode';
  });
}
