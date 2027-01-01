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
  var windowIsOpen = false;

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
    windowIsOpen = false;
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
      windowIsOpen = true;
      currentClasses = openClasses;
      var advGrp = document.getElementById('sb-group-advisor');
      if (advGrp) advGrp.style.display = 'block';
      var devBtn = document.getElementById('sn-device-verify');
      if (devBtn) devBtn.style.display = 'flex';
      ['dv-btn-subtab-devices', 'dv-window-badge'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.style.display = id === 'dv-window-badge' ? 'inline-flex' : '';
      });
      switchSubtab('devices');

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
    } finally {
      if (window.ApprovalsInbox) window.ApprovalsInbox.onDeviceAccessKnown();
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

  /** Fills one of the two popups of this page and opens it. title and sub are plain text, body and foot are markup. */
  function showPop(id, title, sub, body, foot) {
    var el = document.getElementById(id);
    if (!el) return null;
    document.getElementById(id + '-title').textContent = title;
    document.getElementById(id + '-sub').textContent = sub || '';
    document.getElementById(id + '-body').innerHTML = body;
    document.getElementById(id + '-ft').innerHTML = foot;
    document.getElementById(id + '-ft').hidden = !foot;
    window.openModal(el);
    return el;
  }

  function showOutsideWindowPrompt(studentId, studentName, registerNo) {
    if (!showPop('dv-modal', 'Registration is closed', studentName + ' · ' + registerNo,
      '<p class="mp-text">Phones of this class cannot be registered right now. You can send the request to the department admin, who can still register this phone.</p>',
      '<button type="button" class="btn-out" onclick="DeviceVerificationAdvisor.closeModal()">Cancel</button>'
      + '<button type="button" class="btn-pri" id="btn-queue-request"><re-icon icon="send" size="14"></re-icon> Send to the admin</button>')) return;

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
    if (currentTicketTimer) clearInterval(currentTicketTimer);

    var secondsLeft = data.expiresInSec || 600;
    if (!showPop('dv-modal', kind === 'replacement' ? 'Register a new phone' : 'Register a phone', data.studentName + ' · ' + data.registerNo,
      '<div class="dv-code"><span>Registration code</span><b>' + escapeHtml(data.credential) + '</b>'
      + '<button type="button" class="btn-out btn-sm" id="dv-copy-code"><re-icon icon="clipboard-list" size="14"></re-icon> Copy code</button>'
      + '<small>Ends in <strong id="dv-tkt-timer">10:00</strong>, 5 attempts at most</small></div>'
      + '<ol class="dv-steps"><li>The student opens Muster on the phone, types the username <b>' + escapeHtml(data.username) + '</b> and this code as the password.</li>'
      + '<li>A 6-digit code appears on the phone. Type it here.</li></ol>'
      + '<form id="dv-verify-form"><div class="fg"><label class="fl" for="dv-verify-code-input">6-digit code from the phone</label>'
      + '<input type="text" class="fc2" id="dv-verify-code-input" maxlength="6" pattern="[0-9]{6}" inputmode="numeric" placeholder="749201" required autocomplete="off"></div></form>',
      '<button type="button" class="btn-out" id="dv-btn-cancel">Cancel Ticket</button>'
      + '<button type="submit" form="dv-verify-form" class="btn-pri" id="dv-btn-verify-submit"><re-icon icon="check" size="14"></re-icon> Verify &amp; Trust Phone</button>')) return;

    document.getElementById('dv-verify-form').addEventListener('submit', function (e) { e.preventDefault(); submitVerify(data.ticketId); });
    document.getElementById('dv-btn-cancel').addEventListener('click', function () { cancelTicket(data.ticketId); });
    var copyBtn = document.getElementById('dv-copy-code');
    copyBtn.addEventListener('click', function () {
      withBtn(copyBtn, { busy: 'Copying…', done: 'Copied' }, function () { return navigator.clipboard.writeText(data.rawCredential); })
        .catch(function (err) { if (typeof dbToast === 'function') dbToast('Unable to copy the code right now', 'error', err); });
    });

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
  function showOneTimePasswordResult(data) {
    var otp = String(data.oneTimePassword || '');
    var rawOtp = String(data.oneTimePasswordRaw || otp.replace(/-/g, ''));
    var uname = String(data.studentUsername || '');
    var sname = String(data.studentName || 'Student');
    var mins = Math.max(1, Math.round((Number(data.oneTimePasswordExpiresInSec) || 900) / 60));

    showPop('dv-modal', 'Phone verified', sname + (uname ? ' · ' + uname : ''),
      '<div class="dv-code" style="background:#f0fdf4;border:1px solid #bbf7d0;"><span>One-time login password</span><b style="letter-spacing:.12em;color:#15803d;">' + escapeHtml(otp) + '</b>'
      + '<button type="button" class="btn-out" id="dv-copy-otp"><re-icon icon="copy" size="14"></re-icon> Copy password</button>'
      + '<small>Valid for <b>' + mins + ' minutes</b> · Shown once</small></div>'
      + '<ol class="dv-steps"><li>The student signs in with username <b>' + escapeHtml(uname || 'their username') + '</b> and this one-time password.</li>'
      + '<li>They will be asked to choose a new password right away — <b>no current password needed</b>.</li>'
      + '<li>If they already know their existing password, they can sign in with it instead (they will still be asked to set a new password).</li></ol>',
      '<button type="button" class="btn-pri" id="dv-btn-otp-done"><re-icon icon="check" size="14"></re-icon> Done</button>');

    var copyBtn = document.getElementById('dv-copy-otp');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        withBtn(copyBtn, { busy: 'Copying…', done: 'Copied' }, function () { return navigator.clipboard.writeText(rawOtp); })
          .catch(function (err) { if (typeof dbToast === 'function') dbToast('Unable to copy the password right now', 'error', err); });
      });
    }
    var doneBtn = document.getElementById('dv-btn-otp-done');
    if (doneBtn) doneBtn.addEventListener('click', closeModal);
  }

  async function submitVerify(ticketId) {
    var codeInput = document.getElementById('dv-verify-code-input');
    var code = codeInput ? codeInput.value.trim() : '';
    if (!code || code.length !== 6) {
      if (typeof dbToast === 'function') dbToast('Please enter the 6-digit verification code', 'warning');
      return;
    }

    var submitBtn = document.getElementById('dv-btn-verify-submit');
    var verifiedData = null;
    try {
      await withBtn(submitBtn, {
        busy: 'Verifying…',
        done: 'Verified',
        doneMs: 350,
        onDone: function () {
          if (verifiedData && verifiedData.oneTimePassword) {
            showOneTimePasswordResult(verifiedData);
          } else {
            closeModal();
          }
        }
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
        verifiedData = data;
        await loadStudents(selectedClassId);
        return data;
      });
    } catch (e) {
      if (typeof dbToast === 'function') dbToast('Couldn’t verify the phone', 'error', e);
    }
  }

  async function cancelTicket(ticketId) {
    if (currentTicketTimer) clearInterval(currentTicketTimer);
    var btn = document.getElementById('dv-btn-cancel');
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
    if (modal && modal.classList.contains('open')) window.closeModal(modal);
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
    windowIsOpen = false;
    // Sidebar "Device Reg" is ONLY shown while a registration window is open
    var navBtn = document.getElementById('sn-device-verify');
    if (navBtn) {
      navBtn.style.display = 'none';
      navBtn.classList.remove('act');
    }
    ['dv-btn-subtab-devices', 'dv-window-badge'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });
    switchSubtab('disputes');
  }

  async function openRaiseModal() {
    if (!document.getElementById('dv-dispute-modal')) return;
    await loadDisputable();

    var options = disputable.map(function (e) {
      var label = [e.studentName, e.regNo, plainType(e.type), e.delta + ' points', new Date(e.at).toLocaleDateString()].join(' · ');
      return '<option value="' + escapeHtml(e.eventId) + '">' + escapeHtml(label) + '</option>';
    }).join('');

    if (!disputable.length) {
      showPop('dv-dispute-modal', 'Raise a dispute for a student', '', '<div class="live-empty">No recent penalties in your class can be disputed.</div>', '');
      return;
    }
    showPop('dv-dispute-modal', 'Raise a dispute for a student', 'It goes to the department admin together with the saved evidence.',
      '<div class="fg"><label class="fl" for="dv-raise-event">Penalty</label><select class="fc2" id="dv-raise-event">' + options + '</select></div>'
      + '<div class="fg"><label class="fl" for="dv-raise-reason">Why it should be reviewed <span class="dv-req">*</span></label>'
      + '<textarea class="fc2" id="dv-raise-reason" rows="4" maxlength="500" placeholder="At least 10 characters"></textarea></div>',
      '<button type="button" class="btn-out" onclick="DeviceVerificationAdvisor.closeDisputeModal()">Cancel</button>'
      + '<button type="button" class="btn-pri" id="dv-raise-submit" onclick="DeviceVerificationAdvisor.submitRaise()">Raise dispute</button>');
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

    var snap = dispute.evidenceSnapshot || {};
    var devSnap = snap.deviceSnapshot || {};
    var fact = function (label, value) { return '<div><dt>' + label + '</dt><dd>' + escapeHtml(value) + '</dd></div>'; };
    var byAdvisor = dispute.advisorReview && dispute.advisorReview.note === dispute.reason;

    var html = '<section class="dv-said"><h4>' + (byAdvisor ? 'What the class advisor says' : 'What the student says') + '</h4><p>' + escapeHtml(dispute.reason) + '</p></section>'
      + '<dl class="rd-facts dv-facts">' + fact('Penalty', plainType(dispute.eventType) + ', ' + (dispute.pointsDeducted || 0) + ' points taken away')
      + (snap.attendanceSession ? fact('Class session', snap.attendanceSession.sessionTrackId || snap.attendanceSession.date || 'Live session') : '')
      + (snap.teacherVerification ? fact('Teacher check', plainType(snap.teacherVerification.result || 'none')) : '')
      + (devSnap.deviceScoreAtMark !== undefined ? fact('Device score', devSnap.deviceScoreAtMark + ' of 50, risk ' + (devSnap.riskLevelAtMark || 'not known')) : '')
      + (snap.trustBefore ? fact('Trust score', snap.trustBefore + ' before, ' + snap.trustAfter + ' after') : '') + '</dl>';

    var asked = dispute.teacherInvolved;
    if (asked && asked.statement) {
      html += '<section class="dv-said is-teacher"><h4>What ' + escapeHtml(asked.teacherName || 'the teacher') + ' says</h4><p>' + escapeHtml(asked.statement) + '</p></section>';
    } else if (asked && ['PENDING_TEACHER', 'PENDING_ADVISOR', 'PENDING_ADMIN'].includes(dispute.status)) {
      html += '<div class="fg dv-gap"><label class="fl" for="dv-teacher-statement-input">Teacher statement (optional)</label>'
        + '<textarea id="dv-teacher-statement-input" class="fc2" rows="2" placeholder="For example: the student came late"></textarea>'
        + '<button type="button" class="btn-out btn-sm dv-save" onclick="DeviceVerificationAdvisor.submitTeacherStatement(\'' + escapeHtml(dispute._id) + '\')">Save Teacher Statement</button></div>';
    }

    var foot = '';
    if (['PENDING_ADVISOR', 'PENDING_TEACHER'].includes(dispute.status)) {
      html += '<div class="fg dv-gap"><label class="fl" for="dv-advisor-note-input">Your review <span class="dv-req">*</span></label>'
        + '<textarea id="dv-advisor-note-input" class="fc2" rows="3" placeholder="Why you support or reject this dispute"></textarea></div>';
      foot = '<button type="button" class="btn-danger" onclick="DeviceVerificationAdvisor.submitAdvisorReview(\'' + escapeHtml(dispute._id) + '\', \'REJECT\')">Reject Dispute</button>'
        + '<button type="button" class="btn-pri" onclick="DeviceVerificationAdvisor.submitAdvisorReview(\'' + escapeHtml(dispute._id) + '\', \'SUPPORT\')">Support &amp; Forward to Admin</button>';
    } else {
      html += '<p class="mp-note dv-gap">This dispute is ' + escapeHtml(plainType(dispute.status)) + ' and can no longer be changed.</p>';
    }

    showPop('dv-dispute-modal', 'Review a dispute', [dispute.studentName, dispute.regNo, dispute.className, dispute.disputeTrackId].filter(Boolean).join(' · '), html, foot);
  }

  /** PROXY_ATTEMPT -> proxy attempt */
  function plainType(t) { return String(t || 'Penalty').replace(/_/g, ' ').toLowerCase(); }

  async function submitTeacherStatement(disputeId) {
    var statement = document.getElementById('dv-teacher-statement-input')?.value?.trim();
    if (!statement) {
      if (typeof dbToast === 'function') dbToast('Please enter a statement before submitting', 'error');
      return;
    }

    var btn = _clickedBtn('[onclick*="submitTeacherStatement"]');
    var btns = Array.prototype.slice.call(document.querySelectorAll('#dv-dispute-modal button'));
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
    var btns = Array.prototype.slice.call(document.querySelectorAll('#dv-dispute-modal button'));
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

  function closeDisputeModal() {
    var modal = document.getElementById('dv-dispute-modal');
    if (modal && modal.classList.contains('open')) window.closeModal(modal);
  }

  // Export to window
  window.DeviceVerificationAdvisor = {
    init: init,
    openRaiseModal: openRaiseModal,
    submitRaise: submitRaise,
    hasAccess: function () { return hasAccessToDeviceVerify; },
    isWindowOpen: function () { return windowIsOpen; },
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
