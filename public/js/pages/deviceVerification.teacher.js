/**
 * public/js/pages/deviceVerification.teacher.js
 * Student Device Verification & Registration Advisor Module.
 * Handles the advisor side of the 2-step phone binding protocol:
 * Checks registration window status for advisor's assigned classes.
 * Displays student device status (TRUSTED, PENDING, NO DEVICE, REPLACED).
 * Issues 12-char credentials with 10-min countdown.
 * Verifies 6-digit code shown on student phone to activate TRUSTED status.
 * Handles outside-window queuing for Department Super Admin.
 */

(function () {
  'use strict';

  var currentClasses = [];
  var selectedClassId = null;
  var currentStudents = [];
  var currentTicketTimer = null;
  var activeTicketData = null;
  var hasAccessToDeviceVerify = false;

  function getToken() {
    return sessionStorage.getItem('token') || sessionStorage.getItem('eams_token');
  }

  function authHeaders() {
    var tok = getToken();
    return {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + tok
    };
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function removeTabIfActive() {
    hasAccessToDeviceVerify = false;
    currentClasses = [];
    selectedClassId = null;
    var btn = document.getElementById('sn-device-verify');
    if (btn) {
      btn.style.display = 'none';
      btn.classList.remove('act');
    }
    var page = document.getElementById('pg-device-verify');
    if (page) {
      var wasActive = page.classList.contains('act');
      page.classList.remove('act');
      if (wasActive && typeof window.nav === 'function') {
        window.nav('dash');
      }
    }
    closeModal();
    closeDisputeModal();
  }

  // ─
  //  INITIALIZATION
  // ─
  async function init() {
    try {
      var res = await api('/api/devices/advisor-classes?_t=' + Date.now(), { headers: authHeaders() });
      var data = res.ok ? await res.json() : null;

      // Devices only while a registration window is open; disputes whenever the teacher advises a class.
      var openClasses = !data || !data.ok || !Array.isArray(data.classes) ? []
        : data.isAdmin ? data.classes : data.classes.filter(function (c) { return !!c.windowOpen; });
      if (openClasses.length === 0) {
        if (await isClassAdvisor()) return showDisputesOnly();
        removeTabIfActive();
        return;
      }

      hasAccessToDeviceVerify = true;
      currentClasses = openClasses;
      var devBtn = document.getElementById('sn-device-verify');
      if (devBtn) devBtn.style.display = 'flex';

      populateClassSelect();
      if (currentClasses.length > 0) {
        selectClass(currentClasses[0]._id);
      }

      // If URL explicitly requested device-verify tab, navigate now that access is validated
      var urlParams = window.MusterRoute.legacyParams();
      if (urlParams.get('tab') === 'device-verify' && typeof window.nav === 'function') {
        var page = document.getElementById('pg-device-verify');
        if (page && !page.classList.contains('act')) {
          window.nav('device-verify');
        }
      }
    } catch (e) {
      console.warn('[DeviceVerification] init error:', e);
      removeTabIfActive();
    }
  }

  function populateClassSelect() {
    var sel = document.getElementById('dv-class-select');
    if (!sel) return;
    sel.innerHTML = '';
    currentClasses.forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c._id;
      opt.textContent = `${c.name} (${c.deptCode || c.deptName || 'Dept'}) · ${c.trustedCount || 0}/${c.studentCount || 0} Devices`;
      sel.appendChild(opt);
    });
  }

  async function selectClass(classId) {
    selectedClassId = classId;
    var sel = document.getElementById('dv-class-select');
    if (sel && sel.value !== classId) sel.value = classId;

    var targetClass = currentClasses.find(function (c) { return String(c._id) === String(classId); });
    renderWindowBadge(targetClass ? targetClass.windowOpen : false);

    await loadStudents(classId);
  }

  function renderWindowBadge(isOpen) {
    var badge = document.getElementById('dv-window-badge');
    if (!badge) return;
    if (isOpen) {
      badge.innerHTML = '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#16a34a;margin-right:6px;"></span>Registration Window: <b>OPEN</b>';
      badge.style.background = '#dcfce7';
      badge.style.color = '#15803d';
      badge.style.borderColor = '#bbf7d0';
    } else {
      badge.innerHTML = '<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#ea580c;margin-right:6px;"></span>Registration Window: <b>CLOSED</b> (Forward to Super Admin)';
      badge.style.background = '#fff7ed';
      badge.style.color = '#c2410c';
      badge.style.borderColor = '#ffedd5';
    }
  }

  // ─
  //  LOAD STUDENTS & RENDER TABLE
  // ─
  async function loadStudents(classId) {
    var tbody = document.getElementById('dv-students-tbody');
    if (tbody) {
      tbody.innerHTML = (window.UIStates && typeof window.UIStates.skeletonTableRows === 'function')
        ? window.UIStates.skeletonTableRows(4, 5)
        : '<tr class="ui-skeleton-tr"><td colspan="5"><div class="ui-skeleton ui-skeleton-td" style="width:100%;"></div></td></tr>';
    }

    try {
      var res = await api('/api/devices/classes/' + classId + '/students?_t=' + Date.now(), { headers: authHeaders() });
      var data = await res.json();
      if (!res.ok || !data.ok) {
        if (res.status === 403 && (data.code === 'WINDOW_CLOSED' || (data.error && data.error.includes('window')))) {
          if (typeof dbToast === 'function') {
            dbToast('Device registration window is closed. Access removed.', 'warning');
          }
          removeTabIfActive();
          return;
        }
        if (tbody) tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:28px;color:#dc2626;">${escapeHtml(data.error || 'Failed to load records')}</td></tr>`;
        return;
      }

      currentStudents = data.students || [];
      renderWindowBadge(data.windowOpen);
      filterAndRenderTable();
    } catch (e) {
      if (tbody) tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:28px;color:#dc2626;">Network error loading records.</td></tr>';
    }
  }

  function filterAndRenderTable() {
    var search = (document.getElementById('dv-search')?.value || '').toLowerCase().trim();
    var filter = document.getElementById('dv-status-filter')?.value || 'all';
    var tbody = document.getElementById('dv-students-tbody');
    if (!tbody) return;

    var filtered = currentStudents.filter(function (s) {
      var matchesSearch = !search ||
        (s.fullName && s.fullName.toLowerCase().includes(search)) ||
        (s.registerNo && s.registerNo.toLowerCase().includes(search)) ||
        (s.username && s.username.toLowerCase().includes(search));

      var matchesFilter = true;
      if (filter === 'trusted') matchesFilter = s.deviceStatus === 'TRUSTED';
      else if (filter === 'pending') matchesFilter = s.deviceStatus === 'PENDING' || !!s.activeTicket;
      else if (filter === 'no-device') matchesFilter = s.deviceStatus === 'NO_DEVICE';

      return matchesSearch && matchesFilter;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:28px;color:var(--tdi);">No student device records match filters.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(function (s) {
      var statusBadge = '';
      if (s.deviceStatus === 'TRUSTED') {
        statusBadge = '<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:12px;font-size:11px;font-weight:600;background:#dcfce7;color:#15803d;"><re-icon icon="check" size="12"></re-icon> Trusted</span>';
      } else if (s.activeTicket) {
        statusBadge = '<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:12px;font-size:11px;font-weight:600;background:#fef3c7;color:#b45309;"><re-icon icon="clock" size="12"></re-icon> Ticket ' + escapeHtml(s.activeTicket.stage) + '</span>';
      } else if (s.deviceStatus === 'REPLACED') {
        statusBadge = '<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:12px;font-size:11px;font-weight:600;background:#f1f5f9;color:#64748b;">Replaced</span>';
      } else {
        statusBadge = '<span style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:12px;font-size:11px;font-weight:600;background:#fee2e2;color:#b91c1c;">No Device</span>';
      }

      var deviceInfo = '—';
      if (s.device) {
        var devName = [s.device.model, s.device.os].filter(Boolean).join(' · ') || 'Mobile Device';
        deviceInfo = `<div style="font-weight:500;font-size:12.5px;">${escapeHtml(devName)}</div>
                      <div style="font-size:11px;color:var(--tmu);">ID: ${escapeHtml(s.device.deviceTrackId)}</div>`;
      }

      var actionBtns = '';
      if (s.deviceStatus === 'TRUSTED') {
        actionBtns = `<button class="btn-out" style="padding:4px 10px;font-size:11px;" data-sid="${escapeHtml(s._id)}" data-name="${escapeHtml(s.fullName)}" data-reg="${escapeHtml(s.registerNo)}" data-user="${escapeHtml(s.username)}" onclick="DeviceVerificationAdvisor.openRegisterModal(this.dataset.sid, this.dataset.name, this.dataset.reg, this.dataset.user, 'replacement')"><re-icon icon="refresh" size="12"></re-icon> Replace</button>`;
      } else if (s.activeTicket && s.activeTicket.stage === 'CODE_SHOWN') {
        actionBtns = `<button class="btn-pri" style="padding:4px 10px;font-size:11px;background:#0284c7;" data-tid="${escapeHtml(s.activeTicket.ticketId)}" data-name="${escapeHtml(s.fullName)}" data-reg="${escapeHtml(s.registerNo)}" onclick="DeviceVerificationAdvisor.openVerifyModal(this.dataset.tid, this.dataset.name, this.dataset.reg)"><re-icon icon="key" size="12"></re-icon> Enter 6-Digit Code</button>`;
      } else {
        actionBtns = `<button class="btn-pri" style="padding:4px 10px;font-size:11px;" data-sid="${escapeHtml(s._id)}" data-name="${escapeHtml(s.fullName)}" data-reg="${escapeHtml(s.registerNo)}" data-user="${escapeHtml(s.username)}" onclick="DeviceVerificationAdvisor.openRegisterModal(this.dataset.sid, this.dataset.name, this.dataset.reg, this.dataset.user, 'new')"><re-icon icon="smartphone" size="12"></re-icon> Register Phone</button>`;
      }

      return `
        <tr>
          <td>
            <div style="font-weight:600;font-size:13px;color:var(--t);">${escapeHtml(s.registerNo || s.rollNo || '—')}</div>
            <div style="font-size:11px;color:var(--tmu);">${escapeHtml(s.username)}</div>
          </td>
          <td>
            <div style="font-weight:500;font-size:13px;">${escapeHtml(s.fullName)}</div>
          </td>
          <td>${statusBadge}</td>
          <td>${deviceInfo}</td>
          <td style="text-align:right;">${actionBtns}</td>
        </tr>
      `;
    }).join('');
  }

  // ─
  //  ISSUE 12-CHAR CREDENTIAL MODAL
  // ─
  function _clickedBtn(selector) {
    var ev = (typeof window !== 'undefined' && window.event) ? window.event : null;
    var t = ev && ev.target;
    if (!t || !t.closest) return null;
    return selector ? t.closest(selector) : t.closest('button');
  }

  async function openRegisterModal(studentId, studentName, registerNo, username, kind) {
    var targetClass = currentClasses.find(function (c) { return String(c._id) === String(selectedClassId); });
    var windowOpen = targetClass ? targetClass.windowOpen : false;

    // Outside window check - access restricted
    if (!windowOpen) {
      if (typeof dbToast === 'function') {
        dbToast('Device registration window is closed. Access denied.', 'warn');
      }
      removeTabIfActive();
      return;
    }

    var btn = _clickedBtn('[onclick*="openRegisterModal"]');
    var isReplace = kind === 'replacement';
    var errMsg = isReplace
      ? 'We couldn’t create the registration ticket just now. Wait a few seconds and try again.'
      : 'Creating the registration ticket didn’t work. Try again, or reload the page if it keeps happening.';
    try {
      await withBtn(btn, {
        busy: isReplace ? 'Opening…' : 'Registering…',
        done: 'Ready'
      }, async function () {
        var res = await api('/api/devices/tickets', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ studentId: studentId, kind: kind || 'new' })
        });

        var data = await res.json();
        if (!res.ok || !data.ok) {
          if (data.code === 'WINDOW_CLOSED' || data.outsideWindow || (data.error && data.error.includes('window'))) {
            if (typeof dbToast === 'function') {
              dbToast('Device registration window is closed. Access denied.', 'warn');
            }
            removeTabIfActive();
            return null;
          }
          throw new Error(data.error || 'Failed to issue ticket');
        }

        activeTicketData = data;
        renderActiveTicketModal(data, kind);
        return data;
      });
    } catch (e) {
      if (typeof dbToast === 'function') dbToast(errMsg, 'error');
    }
  }

  function showOutsideWindowPrompt(studentId, studentName, registerNo) {
    var modal = document.getElementById('dv-modal');
    if (!modal) return;
    modal.style.display = 'flex';

    var body = document.getElementById('dv-modal-body');
    body.innerHTML = `
      <div style="text-align:center;padding:10px 0;">
        <div style="font-size:40px;margin-bottom:8px;">🔒</div>
        <h3 style="font-size:17px;font-weight:700;margin:0 0 6px;color:var(--t);">Registration Window Closed</h3>
        <p style="font-size:13px;color:var(--td);margin:0 0 20px;line-height:1.5;">
          The active device registration window is closed for this class.<br>
          Would you like to queue a registration request for <b>${escapeHtml(studentName)}</b> (${escapeHtml(registerNo)}) to the <b>Department Super Admin</b>?
        </p>

        <div style="display:flex;gap:10px;justify-content:center;">
          <button type="button" class="btn-out" onclick="DeviceVerificationAdvisor.closeModal()" style="flex:1;">Cancel</button>
          <button type="button" class="btn-pri" id="btn-queue-request" style="flex:2;">
            <re-icon icon="send" size="14"></re-icon> Send to Super Admin
          </button>
        </div>
      </div>
    `;

    document.getElementById('btn-queue-request').onclick = async function () {
      var qBtn = document.getElementById('btn-queue-request');
      try {
        await withBtn(qBtn, {
          busy: 'Sending to Super Admin…',
          done: 'Sent to Super Admin',
          doneMs: 700,
          onDone: function () { closeModal(); }
        }, async function () {
          var res = await api('/api/devices/queue-request', {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ studentId: studentId, reason: 'Advisor request outside window' })
          });
          var data = await res.json();
          if (!res.ok || !data.ok) {
            throw new Error(data.error || 'Failed to send request');
          }
          return data;
        });
      } catch (err) {
        if (typeof dbToast === 'function') dbToast('Something went wrong while sending the request', 'error', err);
      }
    };
  }

  function renderActiveTicketModal(data, kind) {
    var modal = document.getElementById('dv-modal');
    if (!modal) return;
    modal.style.display = 'flex';

    if (currentTicketTimer) clearInterval(currentTicketTimer);

    var secondsLeft = data.expiresInSec || 600;
    var body = document.getElementById('dv-modal-body');
    body.innerHTML = `
      <div>
        <div style="display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--br);padding-bottom:12px;margin-bottom:16px;">
          <div>
            <h3 style="font-size:16px;font-weight:700;margin:0;color:var(--t);">${kind === 'replacement' ? '🔄 Device Replacement' : '📱 Device Registration'}</h3>
            <div style="font-size:12px;color:var(--td);">${escapeHtml(data.studentName)} (${escapeHtml(data.registerNo)}) · Username: <b>${escapeHtml(data.username)}</b></div>
          </div>
          <button type="button" class="btn-out" style="padding:4px 8px;" onclick="DeviceVerificationAdvisor.closeModal()">&times;</button>
        </div>

        <div style="background:#f8fafc;border:1px solid var(--br);border-radius:12px;padding:16px;text-align:center;margin-bottom:16px;">
          <div style="font-size:11px;font-weight:600;color:var(--tmu);letter-spacing:1px;text-transform:uppercase;margin-bottom:6px;">12-Character Registration Code</div>
          <div style="display:flex;align-items:center;justify-content:center;gap:8px;">
            <span style="font-family:monospace;font-size:24px;font-weight:800;color:var(--gD,#15803d);letter-spacing:3px;">${escapeHtml(data.credential)}</span>
            <button type="button" class="btn-out" style="padding:4px 8px;font-size:11px;" title="Copy Code" onclick="var b=this;navigator.clipboard.writeText('${escapeHtml(data.rawCredential)}').then(function(){var old=b.textContent;b.textContent='Copied';setTimeout(function(){b.textContent=old;},1200);}).catch(function(_dbErr){if(typeof dbToast==='function')dbToast('Unable to copy the code right now', 'error', _dbErr);});">Copy</button>
          </div>
          <div style="font-size:11px;color:var(--tdi);margin-top:6px;">
            Expires in: <b id="dv-tkt-timer" style="color:#b45309;">10:00</b> (5 attempts max)
          </div>
        </div>

        <div style="font-size:12.5px;color:var(--td);line-height:1.5;margin-bottom:16px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:10px 12px;">
          <b>Step 1:</b> Student opens Muster login on their phone, types username <b>${escapeHtml(data.username)}</b>, and enters the 12-char code above as password.<br>
          <b>Step 2:</b> Once claimed, a 6-digit code will appear on their phone screen. Enter it below to trust the phone.
        </div>

        <form id="dv-verify-form" onsubmit="event.preventDefault(); DeviceVerificationAdvisor.submitVerify('${escapeHtml(data.ticketId)}');">
          <div class="fg" style="margin-bottom:14px;">
            <label class="fl" style="font-size:12px;font-weight:600;">Enter 6-Digit Code Shown on Student Phone</label>
            <input type="text" class="fc" id="dv-verify-code-input" maxlength="6" pattern="[0-9]{6}" placeholder="e.g. 749201" style="font-size:20px;letter-spacing:5px;font-family:monospace;text-align:center;font-weight:700;" required autocomplete="off">
          </div>

          <div style="display:flex;gap:10px;">
            <button type="button" class="btn-out" onclick="DeviceVerificationAdvisor.cancelTicket('${escapeHtml(data.ticketId)}')" style="flex:1;">Cancel Ticket</button>
            <button type="submit" class="btn-pri" id="dv-btn-verify-submit" style="flex:2;"><re-icon icon="check" size="14"></re-icon> Verify &amp; Trust Phone</button>
          </div>
        </form>
      </div>
    `;

    var timerEl = document.getElementById('dv-tkt-timer');
    currentTicketTimer = setInterval(function () {
      secondsLeft--;
      if (secondsLeft <= 0) {
        clearInterval(currentTicketTimer);
        if (timerEl) timerEl.textContent = 'Expired';
        if (typeof dbToast === 'function') dbToast('Ticket expired. Please generate a new ticket.', 'warning');
        return;
      }
      var mins = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
      var secs = String(secondsLeft % 60).padStart(2, '0');
      if (timerEl) timerEl.textContent = mins + ':' + secs;
    }, 1000);
  }

  // ─
  //  VERIFY 6-DIGIT CODE
  // ─
  async function submitVerify(ticketId) {
    var codeInput = document.getElementById('dv-verify-code-input');
    var code = codeInput ? codeInput.value.trim() : '';
    if (!code || code.length !== 6) {
      if (typeof dbToast === 'function') dbToast('Please enter the 6-digit verification code', 'warning');
      return;
    }

    var submitBtn = document.getElementById('dv-btn-verify-submit');
    try {
      await withBtn(submitBtn, {
        busy: 'Verifying…',
        done: 'Verified',
        doneMs: 700,
        onDone: function () { closeModal(); }
      }, async function () {
        var res = await api('/api/devices/tickets/' + ticketId + '/verify', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ code: code })
        });
        var data = await res.json();

        if (!res.ok || !data.ok) {
          if (res.status === 403 && (data.code === 'WINDOW_CLOSED' || (data.error && data.error.includes('window')))) {
            closeModal();
            if (typeof dbToast === 'function') {
              dbToast('Device registration window is closed. Access denied.', 'warning');
            }
            removeTabIfActive();
            return null;
          }
          throw new Error(data.error || 'Verification failed');
        }

        if (currentTicketTimer) clearInterval(currentTicketTimer);
        await loadStudents(selectedClassId);
        return data;
      });
    } catch (e) {
      if (typeof dbToast === 'function') dbToast('Couldn’t verify the phone', 'error', e);
    }
  }

  async function cancelTicket(ticketId) {
    if (currentTicketTimer) clearInterval(currentTicketTimer);
    var btn = _clickedBtn('[onclick*="cancelTicket"]');
    try {
      await withBtn(btn, {
        busy: 'Cancelling…',
        done: 'Cancelled',
        doneMs: 700,
        onDone: function () {
          closeModal();
          loadStudents(selectedClassId);
        }
      }, async function () {
        var res = await api('/api/devices/tickets/' + ticketId + '/cancel', {
          method: 'POST',
          headers: authHeaders()
        });
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok || data.error) {
          throw new Error(data.error || 'Cancel failed');
        }
        return data;
      });
    } catch (e) {
      if (typeof dbToast === 'function') dbToast('The ticket wasn’t cancelled', 'error', e);
    }
  }

  function closeModal() {
    if (currentTicketTimer) clearInterval(currentTicketTimer);
    var modal = document.getElementById('dv-modal');
    if (modal) modal.style.display = 'none';
  }

  // ─
  //  DISPUTES QUEUE WORKFLOW
  // ─
  var currentDisputes = [];

  function switchSubtab(subtab) {
    var devTab = document.getElementById('dv-subtab-devices');
    var dispTab = document.getElementById('dv-subtab-disputes');
    var btnDev = document.getElementById('dv-btn-subtab-devices');
    var btnDisp = document.getElementById('dv-btn-subtab-disputes');

    if (subtab === 'disputes') {
      if (devTab) devTab.style.display = 'none';
      if (dispTab) dispTab.style.display = 'block';
      if (btnDev) { btnDev.className = 'btn-sm btn-out'; }
      if (btnDisp) { btnDisp.className = 'btn-sm btn-pri'; }
      loadDisputable();
      loadDisputesQueue();
    } else {
      if (devTab) devTab.style.display = 'block';
      if (dispTab) dispTab.style.display = 'none';
      if (btnDev) { btnDev.className = 'btn-sm btn-pri'; }
      if (btnDisp) { btnDisp.className = 'btn-sm btn-out'; }
    }
  }

  /* ── The class advisor raises disputes for students ── */
  var disputable = [];

  async function loadDisputable() {
    try {
      var res = await api('/api/trust/disputable?_t=' + Date.now(), { headers: authHeaders() });
      var data = res.ok ? await res.json() : null;
      disputable = (data && data.data) || [];
      var bar = document.getElementById('dv-raise-bar');
      if (bar) bar.style.display = data && data.isAdvisor ? 'flex' : 'none';
      return data;
    } catch (e) {
      return null;
    }
  }

  async function isClassAdvisor() {
    var data = await loadDisputable();
    return Boolean(data && data.isAdvisor);
  }

  function showDisputesOnly() {
    hasAccessToDeviceVerify = true;
    var navBtn = document.getElementById('sn-device-verify');
    if (navBtn) navBtn.style.display = 'flex';
    ['dv-btn-subtab-devices', 'dv-window-badge'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });
    switchSubtab('disputes');
    if (window.MusterRoute.legacyParams().get('tab') === 'device-verify' && typeof window.nav === 'function') {
      window.nav('device-verify');
    }
  }

  async function openRaiseModal() {
    var modal = document.getElementById('dv-dispute-modal');
    var body = document.getElementById('dv-dispute-modal-body');
    if (!modal || !body) return;
    await loadDisputable();

    var head = '<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;">'
      + '<div style="font-size:16px;font-weight:800;color:var(--td);">Raise a dispute for a student</div>'
      + '<button class="modal-close" onclick="DeviceVerificationAdvisor.closeDisputeModal()" style="border:none;background:none;cursor:pointer;font-size:18px;">✕</button></div>';
    var options = disputable.map(function (e) {
      var label = [e.studentName, e.regNo, d_type(e.type).replace(/_/g, ' ').toLowerCase(), e.delta + ' pts', new Date(e.at).toLocaleDateString()].join(' · ');
      return '<option value="' + escapeHtml(e.eventId) + '">' + escapeHtml(label) + '</option>';
    }).join('');

    body.innerHTML = head + (disputable.length
      ? '<div class="fg" style="margin-bottom:12px;"><label class="fl">Penalty</label><select class="fc2" id="dv-raise-event" style="width:100%;">' + options + '</select></div>'
        + '<div class="fg" style="margin-bottom:14px;"><label class="fl">Why it should be reviewed <span style="color:#ef4444;">*</span></label>'
        + '<textarea class="fc2" id="dv-raise-reason" rows="4" maxlength="500" style="width:100%;" placeholder="At least 10 characters. It goes to the department admin with the frozen evidence."></textarea></div>'
        + '<button class="btn-pri" id="dv-raise-submit" style="width:100%;" onclick="DeviceVerificationAdvisor.submitRaise()">Raise dispute</button>'
      : '<div style="font-size:12.5px;color:var(--tmu);text-align:center;padding:18px;">No recent penalties in your class can be disputed.</div>');
    modal.style.display = 'flex';
    modal.classList.add('open');
    bindDisputeModalClose();
  }

  async function submitRaise() {
    var eventId = document.getElementById('dv-raise-event')?.value;
    var reason = document.getElementById('dv-raise-reason')?.value?.trim() || '';
    if (!eventId || reason.length < 10) {
      if (typeof dbToast === 'function') dbToast('Write at least 10 characters', 'error');
      return;
    }
    var button = document.getElementById('dv-raise-submit');
    try {
      await withBtn(button, {
        busy: 'Submitting…',
        done: 'Raised',
        doneMs: 700,
        onDone: function () { closeDisputeModal(); }
      }, async function () {
        var res = await api('/api/trust/disputes', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ eventId: eventId, reason: reason }) });
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to raise the dispute');
        await loadDisputable();
        await loadDisputesQueue();
        return data;
      });
    } catch (e) {
      if (typeof dbToast === 'function') dbToast('Raising the dispute didn’t work', 'error', e);
    }
  }

  async function loadDisputesQueue() {
    var tbody = document.getElementById('dv-disputes-tbody');
    if (tbody) {
      tbody.innerHTML = (window.UIStates && typeof window.UIStates.skeletonTableRows === 'function')
        ? window.UIStates.skeletonTableRows(4, 8)
        : '<tr class="ui-skeleton-tr"><td colspan="8"><div class="ui-skeleton ui-skeleton-td" style="width:100%;"></div></td></tr>';
    }
    try {
      var res = await api('/api/trust/disputes?_t=' + Date.now(), { headers: authHeaders() });
      if (!res.ok) throw new Error('Failed to load disputes');
      var data = await res.json();
      currentDisputes = data.disputes || [];
      renderDisputesTable(currentDisputes);

      var badge = document.getElementById('dv-disputes-badge');
      var pending = currentDisputes.filter(function(d) { return ['PENDING_TEACHER', 'PENDING_ADVISOR'].includes(d.status); }).length;
      if (badge) {
        badge.textContent = pending;
        badge.style.display = pending > 0 ? 'inline-block' : 'none';
      }
    } catch (e) {
      if (tbody) tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:24px;color:#dc2626;">Error: ' + escapeHtml(e.message) + '</td></tr>';
    }
  }

  function renderDisputesTable(disputes) {
    var tbody = document.getElementById('dv-disputes-tbody');
    if (!tbody) return;

    if (!disputes || disputes.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;padding:28px;color:var(--tdi);">No disputes found.</td></tr>';
      return;
    }

    var html = disputes.map(function(d) {
      var statusColor = d.status === 'ACCEPTED' ? '#16a34a' : (d.status.startsWith('REJECTED') ? '#dc2626' : '#d97706');
      var statusBg = d.status === 'ACCEPTED' ? '#dcfce7' : (d.status.startsWith('REJECTED') ? '#fee2e2' : '#fef3c7');
      var statusBadge = '<span style="background:' + statusBg + ';color:' + statusColor + ';padding:2px 8px;border-radius:10px;font-size:11px;font-weight:700;">' + escapeHtml(d.status) + '</span>';

      var tStat = d.teacherInvolved?.statement ? '✓ Provided' : (d.teacherInvolved ? '<span style="color:#d97706;">Pending</span>' : '—');
      var dateStr = d.eventDate ? new Date(d.eventDate).toLocaleDateString() : '—';

      return '<tr>'
        + '<td style="font-family:\'JetBrains Mono\',monospace;font-weight:600;">' + escapeHtml(d.disputeTrackId) + '</td>'
        + '<td><div style="font-weight:700;">' + escapeHtml(d.studentName) + '</div><div style="font-size:11px;color:var(--tmu);font-family:\'JetBrains Mono\',monospace;">' + escapeHtml(d.regNo || d.studentTrackId) + '</div></td>'
        + '<td>' + escapeHtml(d.className || 'Class') + '</td>'
        + '<td><div><b>' + escapeHtml(d.eventType) + '</b></div><div style="font-size:11px;color:var(--tmu);">' + dateStr + '</div></td>'
        + '<td style="color:#dc2626;font-weight:800;">-' + (d.pointsDeducted || 0) + '</td>'
        + '<td>' + statusBadge + '</td>'
        + '<td style="font-size:12px;">' + tStat + '</td>'
        + '<td style="text-align:right;"><button class="btn-sm btn-pri" onclick="DeviceVerificationAdvisor.openAdvisorDisputeModal(\'' + d._id + '\')">Review</button></td>'
        + '</tr>';
    }).join('');

    tbody.innerHTML = html;
  }

  function openAdvisorDisputeModal(disputeId) {
    var dispute = currentDisputes.find(function(d) { return String(d._id) === String(disputeId); });
    if (!dispute) return;

    var modal = document.getElementById('dv-dispute-modal');
    var body = document.getElementById('dv-dispute-modal-body');
    if (!modal || !body) return;

    var snap = dispute.evidenceSnapshot || {};
    var devSnap = snap.deviceSnapshot || {};

    var html = '<div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:14px;">'
      + '<div><div style="font-size:16px;font-weight:800;color:var(--td);">Dispute Review · ' + escapeHtml(dispute.disputeTrackId) + '</div>'
      + '<div style="font-size:12px;color:var(--tmu);">' + escapeHtml(dispute.studentName) + ' (' + escapeHtml(dispute.regNo) + ') · ' + escapeHtml(dispute.className) + '</div></div>'
      + '<button class="modal-close" onclick="DeviceVerificationAdvisor.closeDisputeModal()" style="border:none;background:none;cursor:pointer;font-size:18px;">✕</button>'
      + '</div>';

    // Disputed Reason Card
    html += '<div style="background:#f8fafc;border:1px solid var(--br);border-radius:10px;padding:12px;margin-bottom:14px;">'
      + '<div style="font-size:11px;font-weight:700;color:var(--tmu);text-transform:uppercase;">' + (dispute.advisorReview && dispute.advisorReview.note === dispute.reason ? 'Class advisor’s statement' : 'Student statement') + '</div>'
      + '<div style="font-size:13px;color:var(--td);margin-top:4px;line-height:1.45;">"' + escapeHtml(dispute.reason) + '"</div>'
      + '<div style="font-size:11px;color:#dc2626;font-weight:700;margin-top:6px;">Deduction: -' + (dispute.pointsDeducted || 0) + ' pts (' + escapeHtml(d_type(dispute.eventType)) + ')</div>'
      + '</div>';

    // Frozen Evidence Snapshot
    html += '<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:12px;margin-bottom:14px;font-size:12px;color:#1e40af;">'
      + '<div style="font-weight:700;margin-bottom:4px;">📷 Frozen Evidence Snapshot:</div>'
      + (snap.attendanceSession ? ('<div>• Session: ' + escapeHtml(snap.attendanceSession.sessionTrackId || snap.attendanceSession.date || 'Live Session') + '</div>') : '')
      + (snap.teacherVerification ? ('<div>• Teacher Verification Result: <b>' + escapeHtml(snap.teacherVerification.result || 'None') + '</b></div>') : '')
      + (devSnap.deviceScoreAtMark !== undefined ? ('<div>• Device Score: <b>' + devSnap.deviceScoreAtMark + '/50</b> · Risk: <b>' + escapeHtml(devSnap.riskLevelAtMark || 'N/A') + '</b></div>') : '')
      + (snap.trustBefore ? ('<div>• Trust Before: ' + snap.trustBefore + ' → After: ' + snap.trustAfter + '</div>') : '')
      + '</div>';

    // Teacher Statement Section (if user is teacher or statement exists)
    if (dispute.teacherInvolved?.statement) {
      html += '<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:12px;margin-bottom:14px;">'
        + '<div style="font-size:11px;font-weight:700;color:#166534;text-transform:uppercase;">Teacher Statement (' + escapeHtml(dispute.teacherInvolved.teacherName || 'Teacher') + ')</div>'
        + '<div style="font-size:12.5px;color:#14532d;margin-top:4px;">"' + escapeHtml(dispute.teacherInvolved.statement) + '"</div>'
        + '</div>';
    } else if (dispute.teacherInvolved && ['PENDING_TEACHER', 'PENDING_ADVISOR', 'PENDING_ADMIN'].includes(dispute.status)) {
      html += '<div style="background:#fefce8;border:1px solid #fef08a;border-radius:10px;padding:12px;margin-bottom:14px;">'
        + '<div style="font-size:11px;font-weight:700;color:#854d0e;text-transform:uppercase;margin-bottom:6px;">Add Teacher Statement (Optional, ~50 words)</div>'
        + '<textarea id="dv-teacher-statement-input" class="fc2" rows="2" placeholder="e.g. Student arrived late / technical issue noted..." style="font-size:12px;margin-bottom:6px;width:100%;"></textarea>'
        + '<button class="btn-sm btn-out" onclick="DeviceVerificationAdvisor.submitTeacherStatement(\'' + dispute._id + '\')">Save Teacher Statement</button>'
        + '</div>';
    }

    // Advisor Review Form
    var canReview = ['PENDING_ADVISOR', 'PENDING_TEACHER'].includes(dispute.status);
    if (canReview) {
      html += '<div class="fg" style="margin-bottom:16px;">'
        + '<label class="fl" style="font-weight:700;">Advisor Review Note <span style="color:#ef4444;">*</span></label>'
        + '<textarea id="dv-advisor-note-input" class="fc2" rows="3" placeholder="State reason for supporting or rejecting dispute..." style="font-size:12.5px;width:100%;"></textarea>'
        + '</div>'
        + '<div style="display:flex;gap:10px;">'
        + '<button class="btn-pri" style="flex:1;background:#16a34a;" onclick="DeviceVerificationAdvisor.submitAdvisorReview(\'' + dispute._id + '\', \'SUPPORT\')">✓ Support &amp; Forward to Admin</button>'
        + '<button class="btn-out" style="flex:1;color:#dc2626;border-color:#fecaca;" onclick="DeviceVerificationAdvisor.submitAdvisorReview(\'' + dispute._id + '\', \'REJECT\')">✕ Reject Dispute</button>'
        + '</div>';
    } else {
      html += '<div style="font-size:12px;color:var(--tmu);text-align:center;padding:10px;background:#f8fafc;border-radius:8px;">'
        + 'This dispute is in <b>' + escapeHtml(dispute.status) + '</b> status and cannot be modified.'
        + '</div>';
    }

    body.innerHTML = html;
    modal.style.display = 'flex';
    modal.classList.add('open');
    bindDisputeModalClose();
  }

  function d_type(t) { return t || 'Penalty'; }

  async function submitTeacherStatement(disputeId) {
    var statement = document.getElementById('dv-teacher-statement-input')?.value?.trim();
    if (!statement) {
      if (typeof dbToast === 'function') dbToast('Please enter a statement before submitting', 'error');
      return;
    }

    var btn = _clickedBtn('[onclick*="submitTeacherStatement"]');
    var btns = Array.prototype.slice.call(document.querySelectorAll('#dv-dispute-modal-body button'));
    btns.forEach(function (b) { if (b !== btn) b.disabled = true; });
    try {
      await withBtn(btn, {
        busy: 'Saving…',
        done: 'Saved',
        doneMs: 700,
        onDone: function () { closeDisputeModal(); }
      }, async function () {
        var res = await api('/api/trust/disputes/' + disputeId + '/teacher-statement', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ statement: statement })
        });
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to submit statement');
        await loadDisputesQueue();
        return data;
      });
    } catch (e) {
      btns.forEach(function (b) { b.disabled = false; });
      if (typeof dbToast === 'function') dbToast('Unable to save the statement right now. Please try again in a moment.', 'error');
    }
  }

  async function submitAdvisorReview(disputeId, action) {
    var note = document.getElementById('dv-advisor-note-input')?.value?.trim();
    if (!note) {
      if (typeof dbToast === 'function') dbToast('Please enter an advisor review note', 'error');
      return;
    }

    var isSupport = action === 'SUPPORT';
    var btn = _clickedBtn('[onclick*="submitAdvisorReview"]');
    var btns = Array.prototype.slice.call(document.querySelectorAll('#dv-dispute-modal-body button'));
    btns.forEach(function (b) { if (b !== btn) b.disabled = true; });
    try {
      await withBtn(btn, {
        busy: isSupport ? 'Forwarding…' : 'Rejecting…',
        done: isSupport ? 'Forwarded' : 'Rejected',
        doneMs: 700,
        onDone: function () { closeDisputeModal(); }
      }, async function () {
        var res = await api('/api/trust/disputes/' + disputeId + '/advisor', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ action: action, note: note })
        });
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to submit review');
        await loadDisputesQueue();
        return data;
      });
    } catch (e) {
      btns.forEach(function (b) { b.disabled = false; });
      if (typeof dbToast === 'function') {
        dbToast(isSupport
          ? 'Couldn’t send your review. Please try again.'
          : 'Sending your review didn’t work. Please try again in a moment.', 'error');
      }
    }
  }

  function bindDisputeModalClose() {
    var modal = document.getElementById('dv-dispute-modal');
    if (!modal || modal._dvBound) return;
    modal._dvBound = true;
    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeDisputeModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal.style.display === 'flex') {
        closeDisputeModal();
      }
    });
  }

  function closeDisputeModal() {
    var modal = document.getElementById('dv-dispute-modal');
    if (modal) {
      modal.classList.remove('open');
      modal.style.display = 'none';
    }
  }

  // Export to window
  window.DeviceVerificationAdvisor = {
    init: init,
    openRaiseModal: openRaiseModal,
    submitRaise: submitRaise,
    hasAccess: function () { return hasAccessToDeviceVerify; },
    isWindowOpen: function () { return hasAccessToDeviceVerify; },
    removeTabIfActive: removeTabIfActive,
    selectClass: selectClass,
    loadStudents: loadStudents,
    filterAndRenderTable: filterAndRenderTable,
    openRegisterModal: openRegisterModal,
    submitVerify: submitVerify,
    cancelTicket: cancelTicket,
    closeModal: closeModal,
    switchSubtab: switchSubtab,
    loadDisputesQueue: loadDisputesQueue,
    openAdvisorDisputeModal: openAdvisorDisputeModal,
    submitTeacherStatement: submitTeacherStatement,
    submitAdvisorReview: submitAdvisorReview,
    closeDisputeModal: closeDisputeModal
  };

  // Run on page load
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
