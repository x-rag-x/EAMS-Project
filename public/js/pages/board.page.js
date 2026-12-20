/**
 * EAMS Smart Board Kiosk Engine
 * Autonomous classroom display controller:
 * - Device key authentication & WebSocket transport (/ws/board)
 * - Heartbeat telemetry (ping/pong latency, screen resolution, uptime)
 * - Real-time timetable slot resolution (bell timing, substitutions)
 * - Remote command execution (identify banner, audio chime, reload, resync)
 * - Interactive Diagnostics modal (Ctrl+D)
 */

(function () {
  'use strict';

  // ── Global State & Credentials ──
  const params = new URLSearchParams(window.location.search);
  const queryDevice = params.get('device') || params.get('deviceId');

  // Migrate any legacy URL parameters to localStorage and scrub URL immediately (Fix F15)
  if (queryDevice) localStorage.setItem('eams_board_deviceId', queryDevice.trim().toUpperCase());
  localStorage.removeItem('eams_board_key'); // Scrub any plain text password from localStorage
  if (window.location.search) {
    try {
      window.history.replaceState({}, document.title, window.location.pathname);
    } catch (e) { /* ignore */ }
  }

  let deviceId = localStorage.getItem('eams_board_deviceId') || queryDevice || '';
  let boardApiKey = '';
  let boardToken = sessionStorage.getItem('eams_board_token') || localStorage.getItem('eams_board_token') || '';
  let awaitingPollTimer = null;

  let ws = null;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let contextRefreshTimer = null;
  let heartbeatCount = 0;
  let lastPingTimestamp = null;
  let latencyMs = 0;
  const startTime = Date.now();
  let boardData = null;
  let activeContext = null;
  let serverTimeOffsetMs = 0;
  let activeSession = null;
  let activeSessionMarks = [];
  let activeSessionTotalMarked = 0;
  let activeSessionTotalStudents = 0;
  let smartBoardPolicy = { displayStartTime: '08:00', displayEndTime: '17:00', chimeEnabled: true, burnInIntervalMin: 15, showLiveAttendanceList: true };
  let standbyWakeUntilMs = 0;
  let lastChimePeriodKey = '';
  let lastBurnInShiftMs = Date.now();
  let burnInStep = 0;
  let activeBroadcastEndsAtMs = 0;
  let currentQrWindowIndex = null;
  let lastLocalPeriodKey = '';
  let lastRenderedSignature = '';

  // DOM Elements
  const el = {
    roomName: document.getElementById('roomName'),
    buildingName: document.getElementById('buildingName'),
    clockTime: document.getElementById('clockTime'),
    clockAmPm: document.getElementById('clockAmPm'),
    clockDate: document.getElementById('clockDate'),
    netPill: document.getElementById('netPill'),
    netDot: document.getElementById('netDot'),
    netStatusText: document.getElementById('netStatusText'),
    heroCard: document.getElementById('heroCard'),
    periodBadge: document.getElementById('periodBadge'),
    periodTiming: document.getElementById('periodTiming'),
    classTag: document.getElementById('classTag'),
    subjectKicker: document.getElementById('subjectKicker'),
    subjectTitle: document.getElementById('subjectTitle'),
    subjectType: document.getElementById('subjectType'),
    facultyRow: document.getElementById('facultyRow'),
    facultyAvatar: document.getElementById('facultyAvatar'),
    facultyName: document.getElementById('facultyName'),
    facultyTitle: document.getElementById('facultyTitle'),
    substituteBadge: document.getElementById('substituteBadge'),
    deviceTag: document.getElementById('deviceTag'),
    attStatusHeadline: document.getElementById('attStatusHeadline'),
    attStatusSub: document.getElementById('attStatusSub'),
    nextPeriodLabel: document.getElementById('nextPeriodLabel'),
    nextSubjectTitle: document.getElementById('nextSubjectTitle'),
    nextFacultyName: document.getElementById('nextFacultyName'),
    identifyOverlay: document.getElementById('identifyOverlay'),
    identifyDeviceId: document.getElementById('identifyDeviceId'),
    identifyRoomName: document.getElementById('identifyRoomName'),
    diagModal: document.getElementById('diagModal'),
    diagDeviceId: document.getElementById('diagDeviceId'),
    diagWsState: document.getElementById('diagWsState'),
    diagIp: document.getElementById('diagIp'),
    diagResolution: document.getElementById('diagResolution'),
    diagHeartbeats: document.getElementById('diagHeartbeats'),
    diagUptime: document.getElementById('diagUptime'),
    diagLogs: document.getElementById('diagLogs'),
    diagCloseBtn: document.getElementById('diagCloseBtn'),
    classBadge: document.getElementById('classBadge'),
    boardClassName: document.getElementById('boardClassName'),
    boardClassSub: document.getElementById('boardClassSub'),
    scheduleTimelineWrap: document.getElementById('scheduleTimelineWrap'),
    scheduleTimeline: document.getElementById('scheduleTimeline'),
    timingSetLabel: document.getElementById('timingSetLabel'),
    attStandbyBox: document.getElementById('attStandbyBox'),
    liveSessionBox: document.getElementById('liveSessionBox'),
    sessionModePill: document.getElementById('sessionModePill'),
    sessionCountdown: document.getElementById('sessionCountdown'),
    sessionMetaText: document.getElementById('sessionMetaText'),
    sessionCodeWrap: document.getElementById('sessionCodeWrap'),
    sessionCodeGrid: document.getElementById('sessionCodeGrid'),
    sessionQrWrap: document.getElementById('sessionQrWrap'),
    sessionQrImg: document.getElementById('sessionQrImg'),
    sessionQrWindowLbl: document.getElementById('sessionQrWindowLbl'),
    sessionMarksCount: document.getElementById('sessionMarksCount'),
    sessionMarksList: document.getElementById('sessionMarksList')
  };

  if (el.deviceTag) el.deviceTag.textContent = `DEV: ${deviceId}`;
  if (el.diagDeviceId) el.diagDeviceId.textContent = deviceId;
  if (el.diagResolution) el.diagResolution.textContent = `${window.innerWidth} x ${window.innerHeight} (${window.devicePixelRatio || 1}x)`;

  function pulseStageTransition() {
    const box = el.subjectTitle ? el.subjectTitle.closest('.subject-box') : null;
    if (!box) return;
    box.classList.remove('stage-refresh');
    void box.offsetWidth;
    box.classList.add('stage-refresh');
  }

  // ── Logging System ──
  function logDiag(message, level = 'INFO') {
    const time = new Date().toLocaleTimeString();
    const entry = `[${time}] [${level}] ${message}`;
    console.log(entry);

    if (el.diagLogs) {
      const line = document.createElement('div');
      line.textContent = entry;
      if (level === 'ERROR') line.style.color = '#fca5a5';
      if (level === 'WARN') line.style.color = '#fcd34d';
      if (level === 'CMD') line.style.color = '#7dd3fc';
      el.diagLogs.appendChild(line);
      el.diagLogs.scrollTop = el.diagLogs.scrollHeight;
    }
  }

  // ── Digital Clock, Session Countdown & Self-Transition ──
  function serverNowDate() {
    return new Date(Date.now() + serverTimeOffsetMs);
  }

  function loadSmartBoardPolicy() {
    fetch('/api/settings/public')
      .then(r => r.ok ? r.json() : null)
      .then(pub => {
        if (pub && pub.models && pub.models.smartBoard) {
          smartBoardPolicy = Object.assign({}, smartBoardPolicy, pub.models.smartBoard);
        }
      })
      .catch(() => {});
  }
  loadSmartBoardPolicy();
  setInterval(loadSmartBoardPolicy, 5 * 60 * 1000);

  function parseHhmmToMin(hhmm) {
    const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }

  let sharedAudioCtx = null;
  function playPeriodChime() {
    if (!smartBoardPolicy.chimeEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
        sharedAudioCtx = new Ctx();
      }
      const ctx = sharedAudioCtx;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        ctx.resume().catch(() => {});
      }
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const start = ctx.currentTime + i * 0.14;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.09, start + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.42);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.45);
      });
    } catch (_) {}
  }

  function updatePeriodProgressAndNextUp(now) {
    const ppCard = document.getElementById('periodProgressCard');
    const ppFill = document.getElementById('periodProgressFill');
    const ppRem = document.getElementById('periodRemainingText');
    const ppLabel = document.getElementById('periodProgressLabel');
    const nub = document.getElementById('nextUpBanner');
    const nubText = document.getElementById('nextUpBannerText');
    if (!ppCard || !activeContext) return;

    const period = activeContext.period || activeContext.currentPeriod;
    const state = activeContext.state || activeContext.scheduleStatus || 'free';
    const startMin = parseHhmmToMin(period?.startTime || period?.start);
    const endMin = parseHhmmToMin(period?.endTime || period?.end);
    const curMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;

    if (state === 'in_class' && startMin !== null && endMin !== null && endMin > startMin) {
      const total = endMin - startMin;
      const elapsed = Math.max(0, Math.min(total, curMin - startMin));
      const pct = Math.round((elapsed / total) * 100);
      const remMin = Math.max(0, Math.ceil(endMin - curMin));
      ppCard.style.display = 'block';
      if (ppFill) ppFill.style.width = `${pct}%`;
      if (ppRem) ppRem.textContent = remMin <= 1 ? '< 1 min left' : `${remMin} min left`;
      if (ppLabel) ppLabel.textContent = `${period.label || ('Period ' + (period.periodNumber || ''))} · ${pct}% elapsed`;

      const next = activeContext.next || activeContext.nextSlot;
      if (nub && nubText) {
        if (remMin <= 5 && next && (next.subjectName || next.subject)) {
          const nextSub = next.subjectName || next.subject;
          const nextFac = next.teacherName || next.teacher || next.facultyName || '';
          nubText.textContent = `${nextSub}${nextFac ? ' · ' + nextFac : ''} starts in ${remMin}m`;
          nub.style.display = 'flex';
        } else {
          nub.style.display = 'none';
        }
      }
    } else {
      ppCard.style.display = 'none';
      if (nub) nub.style.display = 'none';
    }
  }

  function updateStandbyAndBurnIn(now) {
    const overlay = document.getElementById('standbyOverlay');
    const startMin = parseHhmmToMin(smartBoardPolicy.displayStartTime);
    const endMin = parseHhmmToMin(smartBoardPolicy.displayEndTime);
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const outsideHours = (startMin !== null && endMin !== null && endMin > startMin)
      ? (nowMin < startMin || nowMin >= endMin)
      : false;
    const awakeTemp = Date.now() < standbyWakeUntilMs;

    if (overlay) {
      if (outsideHours && !awakeTemp && !activeSession) {
        overlay.style.display = 'flex';
        const sc = document.getElementById('standbyClock');
        const sr = document.getElementById('standbyRoom');
        if (sc) sc.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        if (sr) sr.textContent = (el.roomName && el.roomName.textContent) || 'Smart Board Kiosk';
      } else {
        overlay.style.display = 'none';
      }
    }

    const intervalMs = Math.max(5, Number(smartBoardPolicy.burnInIntervalMin) || 15) * 60 * 1000;
    if (Date.now() - lastBurnInShiftMs >= intervalMs) {
      lastBurnInShiftMs = Date.now();
      burnInStep = (burnInStep + 1) % 4;
      const offsets = [[0, 0], [2, 1], [-2, 2], [1, -2]];
      const [dx, dy] = offsets[burnInStep];
      const shell = document.getElementById('kioskShell') || document.querySelector('.kiosk-shell');
      if (shell) shell.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }
  }

  function cacheBoardContext(ctx) {
    try {
      const devId = (boardData && boardData.deviceId) || sessionStorage.getItem('eams_board_device_id') || 'default';
      localStorage.setItem('eams_board_cached_ctx_' + devId, JSON.stringify({ savedAt: Date.now(), ctx }));
    } catch (_) {}
  }

  function restoreCachedBoardContext() {
    try {
      const devId = (boardData && boardData.deviceId) || sessionStorage.getItem('eams_board_device_id') || 'default';
      const raw = localStorage.getItem('eams_board_cached_ctx_' + devId);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.ctx) {
        renderContext(parsed.ctx);
        return true;
      }
    } catch (_) {}
    return false;
  }

  (function bindStandbyWake() {
    const overlay = document.getElementById('standbyOverlay');
    if (overlay && !overlay.dataset.bound) {
      overlay.dataset.bound = '1';
      overlay.addEventListener('click', () => {
        standbyWakeUntilMs = Date.now() + 15 * 60 * 1000;
        overlay.style.display = 'none';
      });
    }
  })();

  function updateClock() {
    const now = serverNowDate();
    let hours = now.getHours();
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const seconds = String(now.getSeconds()).padStart(2, '0');
    const hhmm = `${String(hours).padStart(2, '0')}:${minutes}`;
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;

    if (el.clockTime) el.clockTime.textContent = `${String(hours).padStart(2, '0')}:${minutes}:${seconds}`;
    if (el.clockAmPm) el.clockAmPm.textContent = ampm;

    if (el.clockDate) {
      const options = { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' };
      el.clockDate.textContent = now.toLocaleDateString(undefined, options);
    }

    updatePeriodProgressAndNextUp(now);
    updateStandbyAndBurnIn(now);
    if (activeBroadcastEndsAtMs > 0) {
      const remSec = Math.max(0, Math.floor((activeBroadcastEndsAtMs - now.getTime()) / 1000));
      const metaEl = document.getElementById('boardBroadcastMeta');
      const barEl = document.getElementById('boardBroadcastBar');
      if (remSec <= 0) {
        activeBroadcastEndsAtMs = 0;
        if (barEl) barEl.classList.remove('vis');
      } else if (metaEl) {
        const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
        const ss = String(remSec % 60).padStart(2, '0');
        metaEl.textContent = `Ends in ${mm}:${ss}`;
      }
    }

    // Uptime calculation
    const elapsedSec = Math.floor((Date.now() - startTime) / 1000);
    const m = Math.floor(elapsedSec / 60);
    const s = elapsedSec % 60;
    if (el.diagUptime) el.diagUptime.textContent = `${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;

    tickLiveSession(now.getTime());
    checkLocalPeriodTransition(hhmm);
  }

  function checkLocalPeriodTransition(hhmm) {
    if (!activeContext || !Array.isArray(activeContext.schedule) || !activeContext.schedule.length) return;
    const occupied = activeContext.schedule.find(p =>
      p.slot && p.slot.status !== 'cancelled' && p.slot.start && p.slot.end &&
      hhmm >= p.slot.start && hhmm <= p.slot.end
    );
    const tpPeriods = activeContext.timingSet?.periods || [];
    const tpMatch = !occupied ? tpPeriods.find(p => p.start && p.end && hhmm >= p.start && hhmm <= p.end) : null;
    const newKey = occupied
      ? `in:${occupied.period}:${occupied.slot.classId || ''}`
      : (tpMatch ? `tp:${tpMatch.periodNumber || tpMatch.number}:${tpMatch.isBreak ? 'b' : 'f'}` : 'idle');

    if (!lastLocalPeriodKey) {
      lastLocalPeriodKey = newKey;
      return;
    }
    if (newKey !== lastLocalPeriodKey) {
      lastLocalPeriodKey = newKey;
      if (occupied) {
        const nextOcc = activeContext.schedule.find(p => p.slot && p.slot.status !== 'cancelled' && p.period > occupied.period);
        renderContext({
          ...activeContext,
          state: 'in_class',
          period: {
            periodNumber: occupied.period,
            label: occupied.periodLabel || `Period ${occupied.period}`,
            start: occupied.slot.start,
            end: occupied.slot.end,
            time12: occupied.slot.time12,
            isBreak: false
          },
          slot: occupied.slot,
          next: nextOcc ? {
            period: nextOcc.period,
            time12: nextOcc.slot.time12,
            subject: nextOcc.slot.subjectName,
            teacher: nextOcc.slot.teacherName,
            className: nextOcc.slot.className,
            room: nextOcc.slot.room,
            type: nextOcc.slot.type
          } : null
        });
      }
      fetchTimetableContext();
    }
  }

  setInterval(updateClock, 1000);
  updateClock();

  // ── Audio Feedback Chime (Web Audio API) ──
  function playAlertChime() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15); // A5

      gain.gain.setValueAtTime(0.3, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start();
      osc.stop(ctx.currentTime + 0.6);
    } catch (e) {
      console.warn('Audio chime skipped (user interaction required):', e);
    }
  }

  // ── Remote Identification Trigger ──
  let identifyTimeout = null;
  function showIdentifyBanner(roomLabel) {
    if (el.identifyDeviceId) el.identifyDeviceId.textContent = deviceId;
    if (el.identifyRoomName) el.identifyRoomName.textContent = roomLabel ? `Room: ${roomLabel}` : 'Classroom Facility';

    el.identifyOverlay.classList.add('show');
    playAlertChime();
    logDiag(`Identify command triggered for device ${deviceId}`, 'CMD');

    if (identifyTimeout) clearTimeout(identifyTimeout);
    identifyTimeout = setTimeout(() => {
      el.identifyOverlay.classList.remove('show');
    }, 6000);
  }

  // ── WebSocket Connection Management ──
  async function connectWebSocket() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    deviceId = localStorage.getItem('eams_board_deviceId') || deviceId;
    boardApiKey = localStorage.getItem('eams_board_key') || boardApiKey;
    boardToken = sessionStorage.getItem('eams_board_token') || localStorage.getItem('eams_board_token') || boardToken;

    if (!deviceId || (!boardApiKey && !boardToken)) {
      logDiag('No board credentials available for WebSocket connection', 'ERROR');
      if (window.openSetupModal) window.openSetupModal();
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    let wsUrl = null;

    // S5.3: Authenticate with single-use WebSocket ticket (valid 30s) via API key OR httpOnly board cookie
    if (boardApiKey || !boardToken) {
      try {
        logDiag('Requesting one-time WebSocket ticket...');
        const ticketBody = boardApiKey ? { deviceId, boardApiKey } : { deviceId: deviceId || '' };
        const ticketRes = await fetch('/api/timetable/boards/ws-ticket', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ticketBody)
        });
        const ticketData = await ticketRes.json().catch(() => ({}));
        if (ticketRes.ok && ticketData.ticket) {
          wsUrl = `${protocol}//${window.location.host}/ws/board?ticket=${encodeURIComponent(ticketData.ticket)}`;
          if (ticketData.deviceId) {
            deviceId = ticketData.deviceId;
            localStorage.setItem('eams_board_deviceId', deviceId);
            if (el.deviceTag) el.deviceTag.textContent = `DEV: ${deviceId}`;
            if (el.diagDeviceId) el.diagDeviceId.textContent = deviceId;
          }
          if (ticketData.token) {
            boardToken = ticketData.token;
            sessionStorage.setItem('eams_board_token', boardToken);
          }
          hideAwaitingOverlay();
          logDiag('Obtained one-time WS ticket.');
        } else if (ticketData.code === 'BOARD_AWAITING') {
          showAwaitingOverlay(ticketData.deviceId || deviceId);
          return;
        } else {
          logDiag(`Failed to obtain WS ticket: ${ticketData.error || 'Unauthorized'}`, 'WARN');
        }
      } catch (ticketErr) {
        logDiag(`Ticket request error: ${ticketErr.message}`, 'WARN');
      }
    }

    // Do not fall back to placing boardToken in the WebSocket URL query string (prevents log leakage).
    // Requires a short-lived single-use ticket obtained from /api/timetable/boards/ws-ticket.

    if (!wsUrl) {
      logDiag('Authentication failed. Opening pairing modal...', 'ERROR');
      setConnectionStatus('disconnected');
      const ocp = document.getElementById('offlineCachePill'); if (ocp) ocp.style.display = 'inline-flex';
      if (!activeContext) restoreCachedBoardContext();
      if (window.openSetupModal) window.openSetupModal();
      return;
    }

    logDiag(`Connecting to WebSocket: ${wsUrl.replace(/([?&](?:ticket|token)=)[^&]+/g, '$1[REDACTED]')}...`);
    setConnectionStatus('connecting');

    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      logDiag(`WebSocket instantiation failed: ${err.message}`, 'ERROR');
      scheduleReconnect();
      return;
    }

    ws.onopen = function () {
      logDiag('WebSocket connection established. Sending handshake/registration...');
      setConnectionStatus('connected');
          const ocp = document.getElementById('offlineCachePill'); if (ocp) ocp.style.display = 'none';

      // Start heartbeat loop (every 20s)
      sendHeartbeat();
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(sendHeartbeat, 20000);

      // Safety refresh: fetch context via REST every 60s in case WS push missed
      if (contextRefreshTimer) clearInterval(contextRefreshTimer);
      contextRefreshTimer = setInterval(fetchTimetableContext, 60000);
    };

    ws.onmessage = function (event) {
      try {
        const msg = JSON.parse(event.data);
        handleIncomingMessage(msg);
      } catch (err) {
        logDiag(`Malformed message payload: ${event.data}`, 'WARN');
      }
    };

    ws.onclose = function (event) {
      logDiag(`WebSocket closed (code: ${event.code}, reason: ${event.reason || 'None'})`, 'WARN');
      setConnectionStatus('disconnected');
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (contextRefreshTimer) clearInterval(contextRefreshTimer);
      if (event.code === 4003) {
        sessionStorage.removeItem('eams_board_token');
        localStorage.removeItem('eams_board_token');
        boardToken = '';
        boardApiKey = '';
        if (window.openSetupModal) window.openSetupModal();
        return;
      }
      scheduleReconnect();
    };

    ws.onerror = function (err) {
      logDiag('WebSocket encountered an error', 'ERROR');
      ws.close();
    };
  }

  function scheduleReconnect() {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      logDiag('Attempting reconnection...');
      connectWebSocket();
    }, 4000);
  }

  function setConnectionStatus(status) {
    if (el.diagWsState) el.diagWsState.textContent = status.toUpperCase();

    if (status === 'connected') {
      el.netDot.className = 'net-dot';
      el.netStatusText.textContent = latencyMs > 0 ? `Online (${latencyMs}ms)` : 'Online';
      el.netPill.style.borderColor = 'rgba(74, 222, 128, 0.48)';
    } else if (status === 'connecting') {
      el.netDot.className = 'net-dot reconnecting';
      el.netStatusText.textContent = 'Connecting…';
      el.netPill.style.borderColor = 'rgba(251, 191, 36, 0.5)';
    } else {
      el.netDot.className = 'net-dot offline';
      el.netStatusText.textContent = 'Offline';
      el.netPill.style.borderColor = 'rgba(248, 113, 113, 0.5)';
    }
  }

  // ── Heartbeat Telemetry ──
  function sendHeartbeat() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    lastPingTimestamp = performance.now();
    heartbeatCount++;

    const payload = {
      type: 'heartbeat',
      deviceId: deviceId,
      timestamp: new Date().toISOString(),
      telemetry: {
        screenWidth: window.screen.width,
        screenHeight: window.screen.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio || 1,
        userAgent: navigator.userAgent,
        uptimeSeconds: Math.floor((Date.now() - startTime) / 1000)
      }
    };

    ws.send(JSON.stringify(payload));
    if (el.diagHeartbeats) el.diagHeartbeats.textContent = `${heartbeatCount} sent`;
  }

  // ── Message Dispatcher ──
  function handleIncomingMessage(msg) {
    switch (msg.type) {
      case 'init_ack':
        logDiag(`Handshake acknowledged by server. Board ID: ${msg.board?._id || 'Registered'}`);
        boardData = msg.board;
        if (msg.board?.currentIp && el.diagIp) {
          el.diagIp.textContent = `${msg.board.currentIp} (${msg.board.ipType || 'DHCP'})`;
        }
        if (msg.activeBroadcast && msg.activeBroadcast.active) {
          handleIncomingMessage(msg.activeBroadcast);
        }
        if (msg.roomContext || msg.context) {
          renderContext(msg.roomContext || msg.context);
        } else {
          fetchTimetableContext();
        }
        break;

      case 'pong':
        if (lastPingTimestamp) {
          latencyMs = Math.round(performance.now() - lastPingTimestamp);
          setConnectionStatus('connected');
        }
        break;

      case 'context_update':
        logDiag('Real-time timetable context push received');
        renderContext(msg.context);
        break;

      case 'attendance_mark':
        if (msg.mark) {
          logDiag(`Mark received: ${msg.mark.studentName || 'Student'} (${msg.mark.maskedRegNo || '***'})`);
          appendLiveMark(msg.mark);
        }
        break;

      case 'board_unlinked':
        logDiag('Smart board unlinked from room. Switching to pairing mode...', 'WARN');
        activeContext = null;
        if (el.classBadge) el.classBadge.style.display = 'none';
        checkBoardPairingStatus();
        break;

      case 'board_deleted':
        logDiag('Smart board was deregistered by administrator.', 'ERROR');
        sessionStorage.removeItem('eams_board_token');
        localStorage.removeItem('eams_board_token');
        boardToken = '';
        boardApiKey = '';
        if (window.openSetupModal) window.openSetupModal();
        break;

      case 'command':
        handleRemoteCommand(msg);
        break;

      case 'board_live_banner': {
        try {
          const barEl = document.getElementById('boardBroadcastBar');
          const textEl = document.getElementById('boardBroadcastMsg');
          const metaEl = document.getElementById('boardBroadcastMeta');
          if (barEl && textEl) {
            const prefix = msg.kind === 'hall_shift' ? '[HALL SHIFT] ' : '[SUBSTITUTION] ';
            textEl.textContent = prefix + (msg.message || msg.title || 'Schedule updated');
            barEl.classList.add('vis');
            if (msg.endsAt) {
              const endMs = new Date(msg.endsAt).getTime();
              if (Number.isFinite(endMs) && endMs > Date.now()) {
                activeBroadcastEndsAtMs = endMs;
              }
            }
            if (metaEl && !activeBroadcastEndsAtMs) metaEl.textContent = msg.title || 'Live Update';
          }
        } catch (_) {}
        break;
      }
      case 'broadcast':
        logDiag(`Live broadcast pushed to board: category=${msg.category || 'announcement'} emergency=${Boolean(msg.emergency)}`, msg.emergency ? 'WARN' : 'INFO');
        (function renderBoardBroadcast() {
          var bar = document.getElementById('boardBroadcastBar');
          if (!bar) return;
          if (window._boardBcTimer) {
            clearTimeout(window._boardBcTimer);
            window._boardBcTimer = null;
          }
          if (!msg.active || !msg.message) {
            bar.classList.remove('vis');
            return;
          }
          activeBroadcastEndsAtMs = msg.endsAt ? new Date(msg.endsAt).getTime() : 0;
          var cat = String(msg.category || 'announcement').toLowerCase();
          var isEmg = Boolean(msg.emergency && cat === 'alert');
          var st = String(msg.statusTier || (isEmg || cat === 'alert' ? 'imp' : 'normal')).toLowerCase();
          bar.dataset.bcType = cat;
          bar.dataset.bcEmergency = isEmg ? 'true' : 'false';
          bar.dataset.bcStatus = st;
          var pillEl = document.getElementById('boardBroadcastPill');
          if (pillEl) pillEl.textContent = isEmg ? 'EMERGENCY' : String(msg.label || cat).toUpperCase();
          var stEl = document.getElementById('boardBroadcastStatus');
          if (stEl) {
            stEl.dataset.bcStatus = st;
            stEl.textContent = st.toUpperCase();
          }
          var msgEl = document.getElementById('boardBroadcastMsg');
          if (msgEl) msgEl.textContent = msg.message;
          var metaEl = document.getElementById('boardBroadcastMeta');
          if (metaEl) metaEl.textContent = msg.senderName || '';
          bar.classList.add('vis');

          var autoEndAt = msg.endsAt || msg.expiresAt;
          if (!isEmg && autoEndAt) {
            var msLeft = new Date(autoEndAt).getTime() - Date.now();
            if (msLeft > 0 && msLeft <= 24 * 3600 * 1000) {
              window._boardBcTimer = setTimeout(function () {
                bar.classList.remove('vis');
              }, msLeft + 500);
            }
          }
        })();
        break;

      case 'maintenance':
        logDiag(`Timetable maintenance status update: active=${msg.active}`, 'WARN');
        const maintEl = document.getElementById('maintenanceOverlay');
        if (maintEl) {
          if (window._boardMaintTimer) {
            clearTimeout(window._boardMaintTimer);
            window._boardMaintTimer = null;
          }
          if (msg.active) {
            maintEl.style.display = 'flex';
            const msgEl = document.getElementById('boardMaintMessage');
            if (msgEl && msg.message) msgEl.textContent = msg.message;
            const endEl = document.getElementById('boardMaintEndTime');
            if (endEl && msg.endTime) {
              const dt = new Date(msg.endTime);
              endEl.textContent = `Estimated reopening: ${dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
              const remainingMs = dt.getTime() - Date.now();
              if (remainingMs > 0) {
                window._boardMaintTimer = setTimeout(() => {
                  maintEl.style.display = 'none';
                  fetchTimetableContext();
                }, remainingMs + 1000);
              }
            }
            const winEl = document.getElementById('boardMaintWindowId');
            if (winEl && msg.windowTrackId) {
              winEl.textContent = `Window: ${msg.windowTrackId}`;
            }
          } else {
            maintEl.style.display = 'none';
            fetchTimetableContext();
          }
        }
        break;

      default:
        logDiag(`Unhandled message type: ${msg.type}`);
    }
  }

  // ── Remote Commands Dispatcher ──
  function handleRemoteCommand(msg) {
    const cmd = msg.command;
    logDiag(`Executing remote command: [${cmd}]`, 'CMD');

    switch (cmd) {
      case 'identify':
        const roomLabel = activeContext?.room?.name ? `${activeContext.room.name} (${activeContext.room.roomNumber})` : 'Classroom';
        showIdentifyBanner(roomLabel);
        break;

      case 'reload':
        logDiag('Reloading kiosk display upon admin request...');
        window.location.reload();
        break;

      case 'resync':
        logDiag('Resyncing schedule context...');
        fetchTimetableContext();
        break;

      case 'ping':
        playAlertChime();
        logDiag('Ping command acknowledged from admin console', 'CMD');
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong', clientTime: Date.now(), serverTime: msg.payload?.dispatchedAt }));
        }
        break;

      case 'wake_up':
        playAlertChime();
        logDiag(`Wake up command received for ${msg.payload?.className || 'class'}`, 'CMD');
        const pOverlay = document.getElementById('pairingCodeOverlay');
        if (pOverlay) pOverlay.style.display = 'none';
        hideAwaitingOverlay();
        fetchTimetableContext();
        break;

      default:
        logDiag(`Unknown command: ${cmd}`, 'WARN');
    }
  }

  // ── HTTP Context Fetcher (Fallback / Direct Sync) ──
  async function fetchTimetableContext() {
    try {
      const token = sessionStorage.getItem('eams_board_token') ||
                    localStorage.getItem('eams_board_token');
      if (!token) {
        logDiag('No board token for context fetch', 'WARN');
        return;
      }
      const res = await fetch(`/api/timetable/boards/${encodeURIComponent(deviceId)}/context`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await res.json();
      if (data.unlinked) {
        activeContext = null;
        if (el.classBadge) el.classBadge.style.display = 'none';
        checkBoardPairingStatus();
        return;
      }
      if (data.ok && data.context) {
        renderContext(data.context);
      }
    } catch (err) {
      logDiag(`Failed to fetch timetable context: ${err.message}`, 'WARN');
    }
  }

  // ── Context Renderer (Frozen Contract) ──
  function renderContext(ctx) {
    activeContext = ctx;
    if (!ctx) return;
    cacheBoardContext(ctx);

    if (ctx.serverTime) {
      const srvMs = new Date(ctx.serverTime).getTime();
      if (!isNaN(srvMs)) serverTimeOffsetMs = srvMs - Date.now();
    }

    const state = ctx.state || ctx.scheduleStatus || 'free';
    const linkedClass = ctx.linkedClass || ctx.room?.linkedClass || null;
    const period = ctx.period || ctx.currentPeriod;
    const slot = ctx.slot || ctx.currentSlot;
    const next = ctx.next || ctx.nextSlot;
    const occupantName = (state === 'in_class' && slot?.className) ? slot.className : (linkedClass?.name || '');

    const renderSig = `${state}|${period?.periodNumber || period?.label || ''}|${slot?.subjectName || ''}|${slot?.teacherName || ''}`;
    if (renderSig !== lastRenderedSignature) {
      lastRenderedSignature = renderSig;
      pulseStageTransition();
      const chimeKey = `${period?.periodNumber || period?.label || ''}|${state}`;
      if (lastChimePeriodKey && lastChimePeriodKey !== chimeKey) {
        playPeriodChime();
      }
      lastChimePeriodKey = chimeKey;
    }

    const subBanner = document.getElementById('subCalloutBanner');
    const subBannerText = document.getElementById('subCalloutText');
    if (subBanner && subBannerText) {
      const subReasons = [];
      if (slot && (slot.isSubstitution || slot.substitutedBy || slot.substituteName)) {
        const subBy = slot.substituteName || slot.substitutedBy || slot.teacherName || 'Substitute Faculty';
        const orig = slot.originalTeacherName || slot.originalFaculty || '';
        subReasons.push(orig ? `Substitution: ${subBy} covering for ${orig}` : `Substitution: ${subBy}`);
      }
      if (slot && (slot.roomChanged || slot.relocatedFrom)) {
        subReasons.push(slot.relocatedFrom ? `Room Change: Relocated from ${slot.relocatedFrom}` : 'Room Change Active');
      }
      if (subReasons.length) {
        subBannerText.textContent = subReasons.join(' · ');
        subBanner.style.display = 'flex';
      } else {
        subBanner.style.display = 'none';
      }
    }

    if (occupantName) {
      if (el.classBadge) {
        el.classBadge.style.display = 'flex';
        if (el.boardClassName) el.boardClassName.textContent = occupantName;
        if (el.boardClassSub) {
          el.boardClassSub.textContent = state === 'in_class' ? 'Active Occupant' : 'Home Class';
        }
      }
    } else {
      if (el.classBadge) el.classBadge.style.display = 'none';
    }

    // Room info
    if (ctx.room) {
      if (el.roomName) el.roomName.textContent = `${ctx.room.name || ctx.room.hallNo || 'Room'} · ${ctx.room.hallNo || ''}`;
      let bldgTxt = ctx.room.buildingName ? `${ctx.room.buildingName} (Floor ${ctx.room.floor ?? 0})` : 'Campus Building';
      if (occupantName) {
        bldgTxt += ` · ${state === 'in_class' ? 'Occupant' : 'Home'}: ${occupantName}`;
      }
      if (el.buildingName) el.buildingName.textContent = bldgTxt;
    }

    // Reset state classes
    el.heroCard.classList.remove('state-break', 'state-free', 'state-ended', 'state-pre_class');

    if (state === 'in_class' && period && slot) {
      el.periodBadge.textContent = period.label || `Period ${period.periodNumber}`;
      el.periodTiming.textContent = period.time12 || (period.start && period.end ? `${period.start} – ${period.end}` : '');
      el.classTag.textContent = slot.className || linkedClass?.name || slot.section || '';

      el.subjectKicker.textContent = `Academic Session · ${slot.className || occupantName || ''}`;
      el.subjectTitle.textContent = slot.subjectName || slot.subject || 'Academic Subject';
      el.subjectType.textContent = slot.type || 'Theory';

      if (el.facultyRow) el.facultyRow.style.display = 'flex';
      const fName = slot.teacherName || slot.teacher || 'Faculty Instructor';
      el.facultyName.textContent = fName;
      el.facultyTitle.textContent = 'Class Instructor';

      const initials = fName.split(' ').map(n => n[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
      el.facultyAvatar.textContent = initials || 'FAC';

      if (slot.isSubstitute || slot.originalTeacherName) {
        el.substituteBadge.style.display = 'flex';
      } else {
        el.substituteBadge.style.display = 'none';
      }

      el.attStatusHeadline.textContent = 'Awaiting Teacher Verification';
      el.attStatusSub.textContent = 'Faculty will initiate attendance verification from the Faculty Portal. The live QR & PIN token will appear here.';
    } else if (state === 'break' && period) {
      el.heroCard.classList.add('state-break');
      el.periodBadge.textContent = period.label || 'Break';
      el.periodTiming.textContent = period.time12 || (period.start && period.end ? `${period.start} – ${period.end}` : '');
      el.classTag.textContent = 'Intermission';
      el.subjectKicker.textContent = 'Classroom Idle';
      el.subjectTitle.textContent = 'Academic Recess / Lunch';
      el.subjectType.textContent = ctx.nextRoomUse ? `Next used: ${ctx.nextRoomUse.time12} · ${ctx.nextRoomUse.className}` : 'No Class in Session';
      if (el.facultyRow) el.facultyRow.style.display = 'none';
      el.attStatusHeadline.textContent = 'Classroom in Recess';
      el.attStatusSub.textContent = 'Attendance verification is suspended during break intervals.';
    } else if (state === 'day_ended') {
      el.heroCard.classList.add('state-ended');
      el.periodBadge.textContent = 'Day Concluded';
      el.periodTiming.textContent = 'After Hours';
      el.classTag.textContent = 'Closed';
      el.subjectKicker.textContent = 'Timetable Complete';
      el.subjectTitle.textContent = 'Academic Day Completed';
      el.subjectType.textContent = 'Classroom Standby';
      if (el.facultyRow) el.facultyRow.style.display = 'none';
      el.attStatusHeadline.textContent = 'Standby Mode';
      el.attStatusSub.textContent = 'All academic periods for today have finished.';
    } else if (state === 'pre_class') {
      el.heroCard.classList.add('state-pre_class');
      el.periodBadge.textContent = period ? (period.label || `Period ${period.periodNumber}`) : 'Upcoming';
      el.periodTiming.textContent = period ? (period.time12 || (period.start && period.end ? `${period.start} – ${period.end}` : '')) : 'Before First Period';
      el.classTag.textContent = 'Room Free';
      el.subjectKicker.textContent = 'Classroom Ready';
      el.subjectTitle.textContent = 'Room free';
      el.subjectType.textContent = ctx.nextRoomUse ? `Next used: ${ctx.nextRoomUse.time12} · ${ctx.nextRoomUse.className} (${ctx.nextRoomUse.subject})` : 'No Classes Scheduled Today';
      if (el.facultyRow) el.facultyRow.style.display = 'none';
      el.attStatusHeadline.textContent = 'Pre-Class';
      el.attStatusSub.textContent = ctx.nextRoomUse ? `Next class: ${ctx.nextRoomUse.subject} at ${ctx.nextRoomUse.time12}` : 'The first period has not started yet.';
    } else if (state === 'holiday') {
      el.heroCard.classList.add('state-free');
      el.periodBadge.textContent = 'Holiday';
      el.periodTiming.textContent = 'No Classes Today';
      el.classTag.textContent = 'Closed';
      el.subjectKicker.textContent = 'Institutional Holiday';
      el.subjectTitle.textContent = 'Academic Activities Suspended';
      el.subjectType.textContent = 'Holiday Schedule';
      if (el.facultyRow) el.facultyRow.style.display = 'none';
      el.attStatusHeadline.textContent = 'Holiday';
      el.attStatusSub.textContent = 'No classes scheduled for today.';
    } else {
      el.heroCard.classList.add('state-free');
      el.periodBadge.textContent = period ? (period.label || 'Room Free') : 'Room Free';
      el.periodTiming.textContent = period ? (period.time12 || (period.start && period.end ? `${period.start} – ${period.end}` : '')) : 'Available';
      el.classTag.textContent = 'Room Free';
      el.subjectKicker.textContent = 'Room Status';
      el.subjectTitle.textContent = 'Room free';
      if (ctx.nextRoomUse) {
        const nextT = ctx.nextRoomUse.time12 || '';
        const nextC = ctx.nextRoomUse.className || '';
        const nextS = ctx.nextRoomUse.subject || '';
        el.subjectType.textContent = 'Next used: ' + nextT + ' · ' + nextC + ' (' + nextS + ')';
      } else {
        el.subjectType.textContent = 'No more classes scheduled today';
      }
      if (el.facultyRow) el.facultyRow.style.display = 'none';
      el.attStatusHeadline.textContent = 'Room free';
      el.attStatusSub.textContent = ctx.nextRoomUse
        ? `Next class: ${ctx.nextRoomUse.subject} by ${ctx.nextRoomUse.teacher} at ${ctx.nextRoomUse.time12}.`
        : 'No active attendance requirement for this period slot.';
    }

    if (el.scheduleTimelineWrap && el.scheduleTimeline) {
      const occUpcoming = (state === 'in_class' && Array.isArray(ctx.occupantUpcoming) && ctx.occupantUpcoming.length > 0)
        ? ctx.occupantUpcoming
        : null;

      if (occUpcoming) {
        el.scheduleTimelineWrap.style.display = 'block';
        if (el.timingSetLabel) {
          el.timingSetLabel.textContent = `${slot?.className || 'Class'} Schedule · ${ctx.timingSet?.name || 'Timing'}`;
        }
        const esc = (txt) => typeof window.escapeHtml === 'function' ? window.escapeHtml(txt) : txt;
        const htmlParts = [];
        occUpcoming.slice(0, 3).forEach(function (item, idx) {
          if (idx > 0) htmlParts.push('<div class="timeline-flow-arrow" aria-hidden="true">➔</div>');
          const badgeLabel = idx === 0 ? 'Current Slot' : 'Next Slot';
          const badgeClass = idx === 0 ? 'current' : (idx === 1 ? 'next' : 'later');
          const metaParts = [item.type, item.teacherName, item.room ? `Room ${item.room}` : ''].filter(Boolean);
          htmlParts.push(
            '<div class="timeline-slot ' + (idx === 0 ? 'current' : (idx === 1 ? 'next' : '')) + '">' +
              '<div class="timeline-slot-top">' +
                '<span class="timeline-slot-badge ' + badgeClass + '">' + badgeLabel + '</span>' +
                '<span class="timeline-slot-num">' + esc(item.label || ('Period ' + item.period)) + '</span>' +
              '</div>' +
              (item.time12 ? '<div class="timeline-slot-time">' + esc(item.time12) + '</div>' : '') +
              '<div class="timeline-slot-subj" title="' + esc(item.subjectName) + '">' + esc(item.subjectName || 'Scheduled') + '</div>' +
              (metaParts.length ? '<div class="timeline-slot-meta">' + esc(metaParts.join(' · ')) + '</div>' : '') +
            '</div>'
          );
        });
        el.scheduleTimeline.innerHTML = htmlParts.join('');
      } else if (ctx.timingSet && Array.isArray(ctx.timingSet.periods) && ctx.timingSet.periods.length > 0) {
        el.scheduleTimelineWrap.style.display = 'block';
        if (el.timingSetLabel) {
          el.timingSetLabel.textContent = `Room Timing: ${ctx.timingSet.name || ctx.timingSet.code || 'Default'}`;
        }

        const to12 = (t) => {
          if (!t) return '';
          const parts = String(t).split(':').map(Number);
          if (isNaN(parts[0])) return t;
          const ampm = parts[0] >= 12 ? 'PM' : 'AM';
          const h12 = parts[0] % 12 || 12;
          return `${h12}:${String(parts[1] || 0).padStart(2, '0')} ${ampm}`;
        };

        const allPeriods = ctx.timingSet.periods;
        const schedList = Array.isArray(ctx.schedule) ? ctx.schedule : [];

        let curIdx = -1;
        if (period) {
          curIdx = allPeriods.findIndex(function (p) {
            if (period.start && period.end && p.start === period.start && p.end === period.end) return true;
            const pNum = p.periodNumber || p.number;
            const curNum = period.periodNumber || period.number;
            return pNum === curNum && Boolean(p.isBreak) === Boolean(period.isBreak);
          });
        }
        if (curIdx < 0) curIdx = state === 'day_ended' ? allPeriods.length : 0;

        const progressionSlots = [];
        if (state === 'day_ended' || curIdx >= allPeriods.length) {
          progressionSlots.push({
            isEnd: true, badge: 'DAY CONCLUDED', badgeClass: 'upcoming',
            title: 'Academic Day Completed', time: 'After Hours',
            subj: 'All scheduled sessions for today have concluded', meta: 'Classroom in Standby Mode',
            isBreak: false, isCurrent: false
          });
        } else {
          for (let step = 0; step < 3; step++) {
            const slotIdx = curIdx + step;
            if (slotIdx >= allPeriods.length) break;
            const p = allPeriods[slotIdx];
            const pNum = p.periodNumber || p.number;
            const isBrk = Boolean(p.isBreak);
            const isCur = step === 0;
            const matchingSchedule = schedList.find(function (s) { return s.period === pNum; });
            const slotData = matchingSchedule ? matchingSchedule.slot : null;

            let badgeLabel = isCur ? 'Current Slot' : 'Next Slot';
            let badgeClass = isCur ? (isBrk ? 'current-break' : 'current') : (step === 1 ? 'next' : 'later');
            const pTitle = p.label || (isBrk ? 'Break' : ('Period ' + pNum));
            const timeStr = (p.start && p.end) ? (to12(p.start) + ' – ' + to12(p.end)) : '';

            let subjText = 'Room free';
            let metaText = 'No class scheduled in this room';
            if (isBrk) {
              subjText = p.label || 'Academic Recess';
              metaText = 'Break Interval';
            } else if (slotData && slotData.subjectName) {
              subjText = slotData.subjectName;
              const parts = [];
              if (slotData.className) parts.push(slotData.className);
              if (slotData.teacherName) parts.push(slotData.teacherName);
              metaText = parts.join(' · ') || 'Academic Class';
            }
            progressionSlots.push({ badge: badgeLabel, badgeClass, title: pTitle, time: timeStr, subj: subjText, meta: metaText, isBreak: isBrk, isCurrent: isCur });
          }
        }

        const esc = (txt) => typeof window.escapeHtml === 'function' ? window.escapeHtml(txt) : txt;
        const htmlParts = [];
        progressionSlots.forEach(function (slotItem, idx) {
          if (idx > 0) htmlParts.push('<div class="timeline-flow-arrow" aria-hidden="true">➔</div>');
          const slotClasses = ['timeline-slot', slotItem.isCurrent ? 'current' : (slotItem.badgeClass === 'next' ? 'next' : ''), slotItem.isBreak ? 'break' : '', slotItem.isEnd ? 'concluded' : ''].filter(Boolean).join(' ');
          htmlParts.push(
            '<div class="' + slotClasses + '">' +
              '<div class="timeline-slot-top">' +
                '<span class="timeline-slot-badge ' + esc(slotItem.badgeClass) + '">' + esc(slotItem.badge) + '</span>' +
                '<span class="timeline-slot-num">' + esc(slotItem.title) + '</span>' +
              '</div>' +
              (slotItem.time ? '<div class="timeline-slot-time">' + esc(slotItem.time) + '</div>' : '') +
              '<div class="timeline-slot-subj" title="' + esc(slotItem.subj) + '">' + esc(slotItem.subj) + '</div>' +
              (slotItem.meta ? '<div class="timeline-slot-meta">' + esc(slotItem.meta) + '</div>' : '') +
            '</div>'
          );
        });
        el.scheduleTimeline.innerHTML = htmlParts.join('');
      } else {
        el.scheduleTimelineWrap.style.display = 'none';
      }
    }

    if (next) {
      el.nextPeriodLabel.textContent = `Period ${next.period} · ${next.time12 || ''}`;
      el.nextSubjectTitle.textContent = next.isFree ? 'Room free' : (next.subject || 'Upcoming Subject');
      el.nextFacultyName.textContent = next.isFree
        ? (next.teacher || 'Available')
        : ([next.className || next.section, next.teacher].filter(Boolean).join(' · ') || 'Scheduled Faculty');
    } else if (ctx.nextRoomUse) {
      el.nextPeriodLabel.textContent = `Period ${ctx.nextRoomUse.period} · ${ctx.nextRoomUse.time12 || ''}`;
      el.nextSubjectTitle.textContent = ctx.nextRoomUse.subject || 'Upcoming Class';
      el.nextFacultyName.textContent = [ctx.nextRoomUse.className, ctx.nextRoomUse.teacher].filter(Boolean).join(' · ');
    } else {
      el.nextPeriodLabel.textContent = state === 'day_ended' ? 'First Period Tomorrow' : 'Following Slot';
      el.nextSubjectTitle.textContent = state === 'day_ended' ? 'First Period Tomorrow' : 'Room free';
      el.nextFacultyName.textContent = 'No further classes today';
    }

    renderBoardSession(ctx.session || null);
  }

  function renderBoardSession(sess) {
    activeSession = sess || null;
    currentQrWindowIndex = null;
    if (!sess) {
      activeSessionMarks = [];
      activeSessionTotalMarked = 0;
      if (el.attStandbyBox) el.attStandbyBox.style.display = 'flex';
      if (el.liveSessionBox) el.liveSessionBox.style.display = 'none';
      return;
    }

    if (el.attStandbyBox) el.attStandbyBox.style.display = 'none';
    if (el.liveSessionBox) el.liveSessionBox.style.display = 'flex';

    activeSessionMarks = Array.isArray(sess.recentMarks) ? sess.recentMarks.slice(0, 60) : [];
    activeSessionTotalMarked = Number(sess.totalMarked || activeSessionMarks.length || 0);
    activeSessionTotalStudents = Number(sess.totalStudents || 0);

    if (sess.type === 'quickpass' || sess.type === 'code') {
      if (el.sessionModePill) el.sessionModePill.textContent = sess.type === 'quickpass' ? 'Quick Pass' : 'Live Passcode';
      if (el.sessionMetaText) {
        el.sessionMetaText.textContent = sess.type === 'quickpass'
          ? `${sess.subjectName || 'Attendance'} · Rotation ${sess.currentRotation || 1} of ${sess.rotationCount || 1}${sess.extraPass?.used ? ' (Extra)' : ''}`
          : `${sess.subjectName || 'Attendance'} · Passcode Active`;
      }
      if (el.sessionCodeWrap) el.sessionCodeWrap.style.display = 'flex';
      if (el.sessionQrWrap) el.sessionQrWrap.style.display = 'none';
      if (el.sessionCodeGrid) {
        const clean = String(sess.currentCode || '').trim();
        const groups = clean.match(/.{1,4}/g) || [clean];
        const esc = (t) => typeof window.escapeHtml === 'function' ? window.escapeHtml(t) : String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        el.sessionCodeGrid.innerHTML = groups.map(g => `<span>${esc(g)}</span>`).join('');
      }
    } else if (sess.type === 'scanlive') {
      if (el.sessionModePill) el.sessionModePill.textContent = 'Scan Live QR';
      if (el.sessionMetaText) {
        el.sessionMetaText.textContent = `${sess.subjectName || 'Attendance'} · Rotation ${sess.currentRotation || 1} of ${sess.totalRotations || 1}${sess.extraPass?.used ? ' (Extra)' : ''}`;
      }
      if (el.sessionCodeWrap) el.sessionCodeWrap.style.display = 'none';
      if (el.sessionQrWrap) el.sessionQrWrap.style.display = 'flex';
    }

    renderSessionMarks();
    tickLiveSession(serverNowDate().getTime());
  }

  function renderSessionMarks(highlightFirst = false) {
    const totalStu = Number(activeSessionTotalStudents || 0);
    if (el.sessionMarksCount) {
      el.sessionMarksCount.textContent = totalStu > 0
        ? `${activeSessionTotalMarked} / ${totalStu} Marked`
        : `${activeSessionTotalMarked} Marked`;
    }
    const progWrap = document.getElementById('sessionProgressWrap');
    const progFill = document.getElementById('sessionProgressFill');
    const progPct = document.getElementById('sessionProgressPct');
    if (progWrap && progFill && progPct) {
      if (totalStu > 0) {
        const pct = Math.min(100, Math.round((activeSessionTotalMarked / totalStu) * 100));
        progWrap.style.display = 'flex';
        progFill.style.width = `${pct}%`;
        progPct.textContent = `${pct}%`;
      } else {
        progWrap.style.display = 'none';
      }
    }
    if (!el.sessionMarksList) return;
    if (smartBoardPolicy.showLiveAttendanceList === false) {
      el.sessionMarksList.style.display = 'none';
      return;
    }
    el.sessionMarksList.style.display = 'block';
    const esc = (t) => typeof window.escapeHtml === 'function' ? window.escapeHtml(t) : String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    if (!activeSessionMarks.length) {
      el.sessionMarksList.innerHTML = '<li><span class="sm-name" style="color:var(--text-on-dark-muted);font-weight:500;">Waiting for students to mark attendance…</span></li>';
      return;
    }
    el.sessionMarksList.innerHTML = activeSessionMarks.slice(0, 60).map((m, idx) => {
      const t = m.markedAt ? new Date(m.markedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '--:--:--';
      const cls = highlightFirst && idx === 0 ? ' class="mark-enter"' : '';
      return `<li${cls}><span class="sm-name">${esc(m.studentName || 'Student')}</span><span class="sm-time-badge">${esc(t)}</span></li>`;
    }).join('');
  }

  function appendLiveMark(mark) {
    if (!activeSession) return;
    activeSessionMarks.unshift(mark);
    if (activeSessionMarks.length > 60) activeSessionMarks = activeSessionMarks.slice(0, 60);
    activeSessionTotalMarked = Number(mark.totalMarked || (activeSessionTotalMarked + 1));
    if (mark.totalStudents) activeSessionTotalStudents = Number(mark.totalStudents);
    renderSessionMarks(true);
  }

  function tickLiveSession(nowMs) {
    if (!activeSession) return;

    if (activeSession.type === 'scanlive') {
      const endMs = activeSession.rotationsEndAt ? new Date(activeSession.rotationsEndAt).getTime() : 0;
      if (endMs && nowMs >= endMs) {
        renderBoardSession(null);
        fetchTimetableContext();
        return;
      }
      const wins = Array.isArray(activeSession.windows) ? activeSession.windows : [];
      const curWin = wins.find(w => nowMs >= w.startsAtMs && nowMs < w.endsAtMs) || wins[wins.length - 1] || null;
      if (curWin) {
        const leftSec = Math.max(0, Math.ceil((curWin.endsAtMs - nowMs) / 1000));
        if (el.sessionCountdown) el.sessionCountdown.textContent = `${leftSec}s`;
        if (currentQrWindowIndex !== curWin.windowIndex) {
          currentQrWindowIndex = curWin.windowIndex;
          if (el.sessionQrImg && curWin.qrDataUrl) el.sessionQrImg.src = curWin.qrDataUrl;
          if (el.sessionQrWindowLbl) el.sessionQrWindowLbl.textContent = `QR Window ${curWin.qrTrackId || ''} · Scan in Muster`;
        }
      }
    } else {
      const expMs = activeSession.expiresAt ? new Date(activeSession.expiresAt).getTime() : 0;
      const leftSec = expMs ? Math.max(0, Math.ceil((expMs - nowMs) / 1000)) : 0;
      if (el.sessionCountdown) el.sessionCountdown.textContent = `${leftSec}s`;
      if (expMs && nowMs >= expMs && (activeSession.currentRotation || 1) >= (activeSession.rotationCount || 1)) {
        renderBoardSession(null);
        fetchTimetableContext();
      }
    }
  }

  // ── Diagnostics Modal Interactions (Ctrl+D) ──
  function toggleDiagnostics(open) {
    if (!el.diagModal) return;
    var shouldOpen = open === undefined ? !el.diagModal.classList.contains('open') : Boolean(open);
    if (shouldOpen) {
      el.diagModal.style.display = 'flex';
      el.diagModal.classList.add('open');
    } else {
      el.diagModal.classList.remove('open');
      el.diagModal.style.display = 'none';
    }
  }
  window.toggleDiagnostics = toggleDiagnostics;

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      toggleDiagnostics();
    } else if (e.key === 'Escape' && el.diagModal.classList.contains('open')) {
      toggleDiagnostics(false);
    }
  });

  if (el.diagCloseBtn) {
    el.diagCloseBtn.addEventListener('click', () => toggleDiagnostics(false));
  }

  if (el.netPill) {
    el.netPill.addEventListener('click', () => toggleDiagnostics(true));
  }

  // ── 6-Digit Board Login Code Input Wiring ──
  function getSetupPinInputs() {
    return Array.from({ length: 6 }, (_, i) => document.getElementById(`setupPin${i}`)).filter(Boolean);
  }

  function syncSetupPinHidden() {
    const code = getSetupPinInputs().map(inp => (inp.value || '').replace(/\D/g, '').slice(0, 1)).join('');
    const hidden = document.getElementById('setupApiKey');
    if (hidden) hidden.value = code;
    return code;
  }

  function clearSetupPinInputs() {
    getSetupPinInputs().forEach(inp => { inp.value = ''; });
    const hidden = document.getElementById('setupApiKey');
    if (hidden) hidden.value = '';
  }

  (function wireSetupPinInputs() {
    const inputs = getSetupPinInputs();
    inputs.forEach((inp, idx) => {
      inp.addEventListener('input', (e) => {
        const digits = String(e.target.value || '').replace(/\D/g, '');
        if (digits.length > 1) {
          for (let j = 0; j < digits.length && (idx + j) < inputs.length; j++) {
            inputs[idx + j].value = digits[j];
          }
          const nextIdx = Math.min(inputs.length - 1, idx + digits.length);
          inputs[nextIdx].focus();
        } else {
          e.target.value = digits;
          if (digits && idx < inputs.length - 1) inputs[idx + 1].focus();
        }
        syncSetupPinHidden();
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !inp.value && idx > 0) {
          inputs[idx - 1].value = '';
          inputs[idx - 1].focus();
          syncSetupPinHidden();
        } else if (e.key === 'ArrowLeft' && idx > 0) {
          inputs[idx - 1].focus();
        } else if (e.key === 'ArrowRight' && idx < inputs.length - 1) {
          inputs[idx + 1].focus();
        } else if (e.key === 'Enter') {
          if (syncSetupPinHidden().length === 6 && typeof window.submitBoardSetup === 'function') {
            window.submitBoardSetup();
          }
        }
      });
      inp.addEventListener('paste', (e) => {
        const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
        const digits = pasted.replace(/\D/g, '').slice(0, 6);
        if (!digits) return;
        e.preventDefault();
        for (let j = 0; j < inputs.length; j++) {
          inputs[j].value = digits[j] || '';
        }
        inputs[Math.min(inputs.length - 1, digits.length)].focus();
        syncSetupPinHidden();
      });
    });
  })();

  // ── Hardware Setup & 6-Digit Login Modal ──
  window.openSetupModal = function() {
    const modal = document.getElementById('setupModal');
    const inpId = document.getElementById('setupDeviceId');
    const errBox = document.getElementById('setupErr');
    if (!modal) return;
    if (errBox) errBox.style.display = 'none';
    if (inpId) inpId.value = deviceId || localStorage.getItem('eams_board_deviceId') || '';
    clearSetupPinInputs();
    modal.style.display = 'flex';
    modal.classList.add('open');
    setTimeout(() => {
      const firstPin = document.getElementById('setupPin0');
      if (inpId && !inpId.value) inpId.focus();
      else if (firstPin) firstPin.focus();
    }, 60);
  };

  window.closeSetupModal = function() {
    const modal = document.getElementById('setupModal');
    if (modal) {
      modal.classList.remove('open');
      modal.style.display = 'none';
    }
  };

  window.submitBoardSetup = async function() {
    const inpId = document.getElementById('setupDeviceId')?.value.trim().toUpperCase();
    const inpKey = syncSetupPinHidden();
    const errBox = document.getElementById('setupErr');
    const btn = document.getElementById('setupConnectBtn');

    if (!inpId) {
      if (errBox) { errBox.textContent = 'Device ID is required.'; errBox.style.display = 'block'; }
      return;
    }
    if (!/^\d{6}$/.test(inpKey)) {
      if (errBox) { errBox.textContent = 'Please enter the 6-digit board login code.'; errBox.style.display = 'block'; }
      const firstEmpty = getSetupPinInputs().find(i => !i.value) || document.getElementById('setupPin0');
      if (firstEmpty) firstEmpty.focus();
      return;
    }

    if (errBox) errBox.style.display = 'none';

    try {
      await withBtn(btn, {
        busy: 'Connecting…',
        done: 'Connected',
        doneMs: 600,
        onDone: () => window.closeSetupModal()
      }, async () => {
        const res = await fetch('/api/timetable/boards/auth/handshake', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deviceId: inpId,
            loginCode: inpKey,
            boardApiKey: inpKey,
            clientInfo: { screenWidth: window.screen.width, screenHeight: window.screen.height }
          })
        });
        const data = await res.json();
        if (!res.ok || (!data.ok && !data.success)) {
          throw new Error(data.error || 'Invalid credentials. Device not recognized.');
        }

        localStorage.setItem('eams_board_deviceId', inpId);
        localStorage.removeItem('eams_board_key');
        sessionStorage.removeItem('eams_board_logged_out');
        hideAwaitingOverlay();
        if (data.token) {
          localStorage.setItem('eams_board_token', data.token);
          sessionStorage.setItem('eams_board_token', data.token);
        }

        deviceId = inpId;
        boardApiKey = inpKey;
        if (data.token) boardToken = data.token;

        try {
          window.history.replaceState({}, document.title, window.location.pathname);
        } catch (e) { /* ignore */ }

        if (el.deviceTag) el.deviceTag.textContent = `DEV: ${deviceId}`;
        if (el.diagDeviceId) el.diagDeviceId.textContent = deviceId;

        logDiag(`Board paired successfully as ${deviceId}. Connecting...`);
        checkBoardPairingStatus();
        connectWebSocket();
        return data;
      });
    } catch (err) {
      if (typeof dbToast === 'function') dbToast('Couldn’t connect the display', 'error', err);
      if (errBox) { errBox.textContent = err.message; errBox.style.display = 'block'; }
    }
  };

  // ── Auto Fullscreen Handlers ──
  window.enterKioskFullscreen = function() {
    const docEl = document.documentElement;
    if (docEl.requestFullscreen) {
      docEl.requestFullscreen().catch(() => {});
    } else if (docEl.webkitRequestFullscreen) {
      docEl.webkitRequestFullscreen();
    }
    const overlay = document.getElementById('fsLaunchOverlay');
    if (overlay) overlay.style.display = 'none';
  };

  window.toggleKioskFullscreen = function() {
    if (!document.fullscreenElement) {
      window.enterKioskFullscreen();
    } else {
      if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
    }
  };

  // Attempt auto-fullscreen on first user interaction
  document.addEventListener('click', () => {
    const overlay = document.getElementById('fsLaunchOverlay');
    if (overlay && overlay.style.display !== 'none') {
      window.enterKioskFullscreen();
    }
  }, { once: true });

  // ── Unlinked Smart Board 6-Digit Pairing Flow ──
  let pairingCountdownTimer = null;
  let pairingPollTimer = null;

  function getBoardPairingHeaders() {
    const h = {};
    if (boardToken) h['Authorization'] = `Bearer ${boardToken}`;
    if (boardApiKey) h['x-board-key'] = boardApiKey;
    return h;
  }

  async function checkBoardPairingStatus() {
    if (!boardToken && !boardApiKey) return;
    try {
      const res = await fetch(`/api/timetable/boards/pairing-code?device=${encodeURIComponent(deviceId)}`, {
        credentials: 'same-origin',
        headers: getBoardPairingHeaders()
      });
      const data = await res.json();
      if (!res.ok) {
        if (data && data.code === 'BOARD_AWAITING') {
          showAwaitingOverlay(deviceId);
        }
        return;
      }

      const overlay = document.getElementById('pairingCodeOverlay');
      if (data.linked) {
        if (overlay) overlay.style.display = 'none';
        if (el.roomName && data.roomHallNo) {
          el.roomName.textContent = data.roomName ? `${data.roomHallNo} (${data.roomName})` : data.roomHallNo;
        }
        if (el.buildingName && data.buildingName) {
          el.buildingName.textContent = data.buildingName;
        }
        if (data.linkedClass && el.classBadge && el.boardClassName) {
          el.classBadge.style.display = 'flex';
          el.boardClassName.textContent = data.linkedClass.name;
        }
        fetchTimetableContext();
      } else if (data.pairingCode) {
        if (overlay) overlay.style.display = 'flex';
        const code = String(data.pairingCode).padStart(6, '0');
        for (let i = 0; i < 6; i++) {
          const digitEl = document.getElementById(`pcd-${i}`);
          if (digitEl) digitEl.textContent = code[i] || '-';
        }
        const devIdEl = document.getElementById('pairingDeviceId');
        if (devIdEl) devIdEl.textContent = deviceId;

        startPairingCountdown(new Date(data.expiresAt).getTime());
        startPairingPoll();
      }
    } catch (err) {
      console.warn('Pairing check skipped/failed:', err);
    }
  }

  function startPairingCountdown(expiryTime) {
    if (pairingCountdownTimer) clearInterval(pairingCountdownTimer);
    function update() {
      const remainingSec = Math.max(0, Math.floor((expiryTime - Date.now()) / 1000));
      const m = Math.floor(remainingSec / 60);
      const s = remainingSec % 60;
      const timerEl = document.getElementById('pairingTimer');
      if (timerEl) timerEl.textContent = `${m}:${String(s).padStart(2, '0')}`;
      if (remainingSec <= 0) {
        clearInterval(pairingCountdownTimer);
        checkBoardPairingStatus();
      }
    }
    update();
    pairingCountdownTimer = setInterval(update, 1000);
  }

  function startPairingPoll() {
    if (pairingPollTimer) clearInterval(pairingPollTimer);
    pairingPollTimer = setInterval(async () => {
      try {
        const res = await fetch(`/api/timetable/boards/pairing-code?device=${encodeURIComponent(deviceId)}`, {
          headers: getBoardPairingHeaders()
        });
        const data = await res.json();
        if (data.linked) {
          clearInterval(pairingPollTimer);
          if (pairingCountdownTimer) clearInterval(pairingCountdownTimer);
          const overlay = document.getElementById('pairingCodeOverlay');
          if (overlay) overlay.style.display = 'none';
          playAlertChime();
          window.location.reload();
        }
      } catch (e) {}
    }, 5000);
  }

  // ── Self-Registration (TR-BOD-XXX + Awaiting Approval + Cookie) & Logout ──
  function showAwaitingOverlay(idText) {
    const overlay = document.getElementById('awaitingApprovalOverlay');
    const idEl = document.getElementById('awaitingDeviceId');
    if (idEl) idEl.textContent = idText || deviceId || '--';
    if (overlay) overlay.style.display = 'flex';
    const pairingOverlay = document.getElementById('pairingCodeOverlay');
    if (pairingOverlay) pairingOverlay.style.display = 'none';
    setConnectionStatus('disconnected');
    startAwaitingPoll();
  }

  function hideAwaitingOverlay() {
    if (awaitingPollTimer) {
      clearInterval(awaitingPollTimer);
      awaitingPollTimer = null;
    }
    const overlay = document.getElementById('awaitingApprovalOverlay');
    if (overlay) overlay.style.display = 'none';
  }

  function startAwaitingPoll() {
    if (awaitingPollTimer) return;
    awaitingPollTimer = setInterval(async () => {
      try {
        const res = await fetch('/api/timetable/boards/self-status', {
          credentials: 'same-origin',
          headers: getBoardPairingHeaders()
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data.deviceId) {
          deviceId = data.deviceId;
          localStorage.setItem('eams_board_deviceId', deviceId);
        }
        if (data.status === 'Active') {
          hideAwaitingOverlay();
          logDiag(`Board ${deviceId} approved by administrator! Connecting...`);
          await connectWebSocket();
          checkBoardPairingStatus();
        }
      } catch (_) {}
    }, 4000);
  }

  async function selfRegisterBoardOnLoad() {
    try {
      logDiag('Self-registering Smart Board display...');
      const res = await fetch('/api/timetable/boards/self-register', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          telemetry: {
            screenWidth: window.screen.width,
            screenHeight: window.screen.height,
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
            devicePixelRatio: window.devicePixelRatio || 1
          }
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.board?.deviceId) {
        throw new Error(data.error || 'Self-registration failed.');
      }

      deviceId = data.board.deviceId;
      localStorage.setItem('eams_board_deviceId', deviceId);
      sessionStorage.removeItem('eams_board_logged_out');

      if (el.deviceTag) el.deviceTag.textContent = `DEV: ${deviceId}`;
      if (el.diagDeviceId) el.diagDeviceId.textContent = deviceId;

      if (data.board.status === 'Awaiting' || data.isAwaiting) {
        logDiag(`Self-registered as ${deviceId} (Awaiting administrator approval).`, 'WARN');
        showAwaitingOverlay(deviceId);
      } else if (data.board.status === 'Active') {
        logDiag(`Board ${deviceId} is Active. Connecting via ticket...`);
        hideAwaitingOverlay();
        await connectWebSocket();
        checkBoardPairingStatus();
      } else {
        logDiag(`Board ${deviceId} status is ${data.board.status}.`, 'WARN');
        if (window.openSetupModal) window.openSetupModal();
      }
    } catch (err) {
      logDiag(`Self-registration skipped: ${err.message}`, 'WARN');
      if (window.openSetupModal) window.openSetupModal();
    }
  }

  window.logoutBoard = async function () {
    const activeToken = boardToken;
    const activeKey = boardApiKey;
    const activeDeviceId = deviceId;

    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    if (contextRefreshTimer) { clearInterval(contextRefreshTimer); contextRefreshTimer = null; }
    if (pairingCountdownTimer) { clearInterval(pairingCountdownTimer); pairingCountdownTimer = null; }
    if (pairingPollTimer) { clearInterval(pairingPollTimer); pairingPollTimer = null; }
    hideAwaitingOverlay();

    if (ws) {
      try { ws.onclose = null; ws.close(1000, 'Board logged out'); } catch (_) {}
      ws = null;
    }

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (activeToken) headers['Authorization'] = `Bearer ${activeToken}`;
      if (activeKey) headers['x-board-key'] = activeKey;
      await fetch('/api/timetable/boards/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify({ deviceId: activeDeviceId || '' })
      });
    } catch (_) {}

    localStorage.removeItem('eams_board_token');
    sessionStorage.removeItem('eams_board_token');
    localStorage.removeItem('eams_board_key');
    sessionStorage.setItem('eams_board_logged_out', '1');
    boardToken = '';
    boardApiKey = '';

    const pairingOverlay = document.getElementById('pairingCodeOverlay');
    if (pairingOverlay) pairingOverlay.style.display = 'none';
    toggleDiagnostics(false);
    setConnectionStatus('disconnected');

    if (el.roomName) el.roomName.textContent = 'Session Logged Out';
    if (el.buildingName) el.buildingName.textContent = 'Pair device to reconnect';
    if (el.classBadge) el.classBadge.style.display = 'none';

    logDiag(`Board session logged out for device: ${activeDeviceId}`, 'WARN');
    if (typeof dbToast === 'function') dbToast('Smart Board logged out.', 'info');
    if (window.openSetupModal) window.openSetupModal();
  };

  // ── Initialize ──
  logDiag(`Muster Smart Board initialized${deviceId ? ' for device: ' + deviceId : ''}`);
  if (sessionStorage.getItem('eams_board_logged_out') === '1') {
    logDiag('Board is logged out. Opening pairing modal.', 'WARN');
    setTimeout(() => { if (window.openSetupModal) window.openSetupModal(); }, 300);
  } else if (boardToken || boardApiKey) {
    checkBoardPairingStatus();
    connectWebSocket();
  } else {
    selfRegisterBoardOnLoad();
  }

})();