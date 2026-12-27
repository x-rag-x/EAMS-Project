/**
 * Classroom board: sign-in and pairing, the WebSocket connection (/ws/board), remote commands and notices.
 * What is on screen is drawn by board.stage.js and board.cast.js.
 *
 * /board.html?mirror=1 is the live view inside the teacher page. It has no connection of its own: the teacher page
 * passes on the frames of the room, so it shows what the board shows.
 */

(function () {
  'use strict';

  const { BoardStage, BoardCast, BoardFiles } = window;

  // ── Global State & Credentials ──
  const params = new URLSearchParams(window.location.search);
  const isMirror = params.get('mirror') === '1' && window.parent !== window;
  const queryDevice = isMirror ? '' : (params.get('device') || params.get('deviceId'));

  // Migrate any legacy URL parameters to localStorage and scrub URL immediately (Fix F15)
  if (queryDevice) localStorage.setItem('eams_board_deviceId', queryDevice.trim().toUpperCase());
  if (!isMirror) localStorage.removeItem('eams_board_key'); // Scrub any plain text password from localStorage
  if (window.location.search && !isMirror) {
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
  let failedTries = 0;
  let heartbeatTimer = null;
  let contextRefreshTimer = null;
  let lastPingTimestamp = null;
  let latencyMs = 0;
  const startTime = Date.now();
  let activeContext = null;
  let serverTimeOffsetMs = 0;
  let smartBoardPolicy = { displayStartTime: '08:00', displayEndTime: '17:00', chimeEnabled: true, burnInIntervalMin: 15, showLiveAttendanceList: true };
  let standbyWakeUntilMs = 0;
  let lastBurnInShiftMs = Date.now();
  let burnInStep = 0;
  let activeBroadcastEndsAtMs = 0;

  // DOM Elements
  const el = {};
  ['roomName', 'boardClassName', 'clockTime', 'clockAmPm', 'clockDate', 'netPill', 'netStatusText', 'identifyOverlay',
    'identifyDeviceId', 'identifyRoomName', 'diagModal', 'diagDeviceId', 'diagWsState', 'diagIp', 'diagResolution',
    'diagHeartbeats', 'diagUptime', 'diagLogs'].forEach(id => { el[id] = document.getElementById(id); });

  if (el.diagDeviceId) el.diagDeviceId.textContent = deviceId;
  if (el.diagResolution) el.diagResolution.textContent = `${window.innerWidth} x ${window.innerHeight} (${Math.round((window.devicePixelRatio || 1) * 100) / 100}x)`;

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
  function serverNowMs() {
    return Date.now() + serverTimeOffsetMs;
  }

  function loadSmartBoardPolicy() {
    fetch('/api/settings/public')
      .then(r => r.ok ? r.json() : null)
      .then(pub => {
        if (pub && pub.models && pub.models.smartBoard) {
          smartBoardPolicy = Object.assign({}, smartBoardPolicy, pub.models.smartBoard);
          BoardStage.setShowNames(smartBoardPolicy.showLiveAttendanceList !== false);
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

  function updateStandbyAndBurnIn(nowMs) {
    const overlay = document.getElementById('standbyOverlay');
    const startMin = parseHhmmToMin(smartBoardPolicy.displayStartTime);
    const endMin = parseHhmmToMin(smartBoardPolicy.displayEndTime);
    const nowMin = BoardStage.minutesOf(nowMs);
    const outsideHours = (startMin !== null && endMin !== null && endMin > startMin)
      ? (nowMin < startMin || nowMin >= endMin)
      : false;
    const asleep = outsideHours && Date.now() >= standbyWakeUntilMs && !BoardStage.isBusy();
    if (overlay) {
      overlay.style.display = asleep ? 'flex' : 'none';
      if (asleep) {
        document.getElementById('standbyClock').textContent = BoardStage.clock12(Math.floor(nowMin));
        document.getElementById('standbyRoom').textContent = el.roomName.textContent;
      }
    }

    const intervalMs = Math.max(5, Number(smartBoardPolicy.burnInIntervalMin) || 15) * 60 * 1000;
    if (Date.now() - lastBurnInShiftMs >= intervalMs) {
      lastBurnInShiftMs = Date.now();
      burnInStep = (burnInStep + 1) % 4;
      const offsets = [[0, 0], [2, 1], [-2, 2], [1, -2]];
      const [dx, dy] = offsets[burnInStep];
      const shell = document.getElementById('kioskShell');
      if (shell) shell.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }
  }

  // The timetable of today stays on screen while the board is offline. Codes are never kept.
  const cacheKey = () => `eams_board_cached_ctx_${deviceId || 'default'}`;
  const dayOf = (ms) => BoardStage.ist(ms).toISOString().slice(0, 10);

  function cacheBoardContext(ctx) {
    try {
      localStorage.setItem(cacheKey(), JSON.stringify({ savedAt: serverNowMs(), ctx: { ...ctx, session: null } }));
    } catch (_) {}
  }

  function restoreCachedBoardContext() {
    try {
      const saved = JSON.parse(localStorage.getItem(cacheKey()) || 'null');
      if (!saved || !saved.ctx || dayOf(saved.savedAt) !== dayOf(serverNowMs())) return;
      activeContext = saved.ctx;
      BoardStage.setContext(saved.ctx);
    } catch (_) {}
  }

  (function bindStandbyWake() {
    const overlay = document.getElementById('standbyOverlay');
    if (overlay && !overlay.dataset.bound) {
      overlay.dataset.bound = '1';
      const wake = () => {
        standbyWakeUntilMs = Date.now() + 15 * 60 * 1000;
        overlay.style.display = 'none';
      };
      overlay.addEventListener('click', wake);
      overlay.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') wake(); });
    }
  })();

  function updateClock() {
    const nowMs = serverNowMs();
    const [time, ampm] = BoardStage.clock12(Math.floor(BoardStage.minutesOf(nowMs))).split(' ');
    el.clockTime.textContent = time;
    el.clockAmPm.textContent = ampm;
    el.clockDate.textContent = BoardStage.ist(nowMs)
      .toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

    BoardStage.tick(nowMs);
    if (!isMirror) {
      updateStandbyAndBurnIn(nowMs);
      openAlone();
    }
    if (activeBroadcastEndsAtMs > 0) {
      const remSec = Math.max(0, Math.floor((activeBroadcastEndsAtMs - nowMs) / 1000));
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

  }

  // A new period: a short chime, and the latest timetable in case it changed
  BoardStage.on({
    moment: (now) => {
      if (isMirror) return;
      playPeriodChime();
      // The bell rings on every board at once, so they ask one after the other. A file that opens by itself does not wait.
      setTimeout(askServer, BoardFiles.hasAuto(now.block, dayOf(serverNowMs())) ? 500 : Math.random() * 10000);
    },
    sessionOver: () => fetchTimetableContext()
  });

  /** The latest timetable, today's files, and what is on this board now. */
  function askServer() {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'request_context' }));
    else fetchTimetableContext();
  }

  // ── A class started and the server does not answer: the board opens the file it stored for this class ──
  const ANSWER_WAIT_MS = 8000;
  let isOpeningAlone = false;

  async function openAlone() {
    const now = BoardStage.now();
    const nowMs = serverNowMs();
    const today = dayOf(nowMs);
    if (isOpeningAlone || !now || now.state !== 'class' || BoardStage.isBusy() || !BoardFiles.hasAuto(now.block, today)) return;
    const sinceStart = (BoardStage.minutesOf(nowMs) - now.block.start) * 60000;
    if (sinceStart < ANSWER_WAIT_MS || BoardFiles.heardSince(nowMs - sinceStart)) return;
    isOpeningAlone = true;
    const cast = await BoardFiles.autoFile(now.block, today).catch(() => null);
    isOpeningAlone = false;
    if (!cast || BoardStage.isBusy()) return;
    logDiag(`No answer from the server. Opening the stored file "${cast.title}"`, 'WARN');
    BoardCast.startCast(cast);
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
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }

    deviceId = localStorage.getItem('eams_board_deviceId') || deviceId;
    boardApiKey = localStorage.getItem('eams_board_key') || boardApiKey;
    boardToken = sessionStorage.getItem('eams_board_token') || localStorage.getItem('eams_board_token') || boardToken;

    // An approved board has only its httpOnly cookie after a restart of the browser: the server checks it with the ticket
    if (!deviceId) {
      logDiag('No board credentials available for WebSocket connection', 'ERROR');
      if (window.openSetupModal) window.openSetupModal();
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    let wsUrl = null;
    let isRefused = false; // the server said no; anything else (no network, server restarting, too busy) passes by itself
    let reason = '';

    // S5.3: Always authenticate WebSocket with a single-use ticket (valid 30s) via API key OR httpOnly board cookie
    try {
      logDiag('Requesting one-time WebSocket ticket...');
      const requestTicket = async (bodyObj) => {
        const res = await fetch('/api/timetable/boards/ws-ticket', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyObj)
        });
        const data = await res.json().catch(() => ({}));
        return { res, data };
      };

      let { res: ticketRes, data: ticketData } = await requestTicket(
        boardApiKey ? { deviceId, boardApiKey } : { deviceId: deviceId || '' }
      );
      // If a single-use 6-digit temp code was already consumed during handshake, fall back to the httpOnly board cookie
      if (!ticketRes.ok && ticketRes.status === 401 && boardApiKey) {
        boardApiKey = '';
        ({ res: ticketRes, data: ticketData } = await requestTicket({ deviceId: deviceId || '' }));
      }

      if (ticketRes.ok && ticketData.ticket) {
        wsUrl = `${protocol}//${window.location.host}/ws/board?ticket=${encodeURIComponent(ticketData.ticket)}`;
        if (ticketData.deviceId) {
          deviceId = ticketData.deviceId;
          localStorage.setItem('eams_board_deviceId', deviceId);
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
        isRefused = !isPassing(ticketRes.status);
        logDiag(`Failed to obtain WS ticket: ${ticketData.error || `error ${ticketRes.status}`}`, 'WARN');
        if (ticketData.code === 'BOARD_INACTIVE') {
          reason = ticketData.error;
          startAwaitingPoll(); // it comes back by itself when an administrator makes it active again
        }
      }
    } catch (ticketErr) {
      logDiag(`Ticket request error: ${ticketErr.message}`, 'WARN');
    }

    // Do not fall back to placing boardToken in the WebSocket URL query string (prevents log leakage).
    // Requires a short-lived single-use ticket obtained from /api/timetable/boards/ws-ticket.

    if (!wsUrl) {
      setConnectionStatus('disconnected');
      if (!activeContext) restoreCachedBoardContext();
      if (!isRefused) {
        scheduleReconnect();
        return;
      }
      logDiag('Authentication failed. Opening pairing modal...', 'ERROR');
      if (window.openSetupModal) window.openSetupModal(reason);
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
        logDiag(`A message from the server could not be used: ${err.message}`, 'WARN'); // not the message: its file links need no sign-in
      }
    };

    const socket = ws;
    ws.onclose = function (event) {
      if (ws !== socket) return; // a newer connection of this page is on already
      logDiag(`WebSocket closed (code: ${event.code}, reason: ${event.reason || 'None'})`, 'WARN');
      setConnectionStatus('disconnected');
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (contextRefreshTimer) clearInterval(contextRefreshTimer);
      if (event.code === 4003) {
        // An administrator disabled or deleted this board, so nothing of its room stays here. The next ticket says which it was.
        sessionStorage.removeItem('eams_board_token');
        localStorage.removeItem('eams_board_token');
        boardToken = '';
        boardApiKey = '';
        clearRoom();
        connectWebSocket();
        return;
      }
      if (event.code === 4000) waitForOtherPage();
      else scheduleReconnect();
    };

    ws.onerror = function (err) {
      logDiag('WebSocket encountered an error', 'ERROR');
      ws.close();
    };
  }

  const isPassing = (status) => status === 429 || status >= 500;

  // About 4 s, then slower, up to half a minute. The random part keeps 70 boards from coming back in the same second.
  function scheduleReconnect(run = connectWebSocket) {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    const wait = Math.min(30000, 4000 * 2 ** failedTries) * (0.75 + Math.random() / 2);
    failedTries++;
    reconnectTimer = setTimeout(() => {
      logDiag('Attempting reconnection...');
      run();
    }, wait);
  }

  // This board was opened in another window or on another device, and the newest page has the connection. Taking it back at once
  // would make the two throw each other out without end, so this page asks now and then whether the other one is gone.
  function waitForOtherPage() {
    el.netStatusText.textContent = 'In another window';
    if (reconnectTimer) clearTimeout(reconnectTimer);
    const timer = setTimeout(async () => {
      let isTaken = true;
      try {
        const res = await fetch('/api/timetable/boards/self-status', { credentials: 'same-origin', headers: getBoardPairingHeaders() });
        if (!isPassing(res.status)) {
          const data = await res.json();
          isTaken = Boolean(res.ok && data.connected && data.status === 'Active');
        }
      } catch { /* no network: ask again */ }
      if (reconnectTimer !== timer) return; // signed out, or connecting already
      if (isTaken) waitForOtherPage();
      else connectWebSocket();
    }, 15000 * (0.75 + Math.random() / 2));
    reconnectTimer = timer;
  }

  function setConnectionStatus(status) {
    const label = { connected: 'Online', connecting: 'Connecting', disconnected: 'Offline' }[status] || 'Offline';
    if (el.diagWsState) el.diagWsState.textContent = label;
    if (el.diagHeartbeats) el.diagHeartbeats.textContent = status === 'connected' && latencyMs ? `${latencyMs} ms` : '--';
    el.netPill.dataset.net = status;
    el.netStatusText.textContent = label;
    if (status === 'disconnected' && !activeContext) restoreCachedBoardContext();
  }

  // ── Heartbeat Telemetry ──
  function sendHeartbeat() {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    lastPingTimestamp = performance.now();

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
  }

  // ── Message Dispatcher ──
  function handleIncomingMessage(msg) {
    switch (msg.type) {
      case 'init_ack':
        failedTries = 0;
        if (msg.serverTime) setServerTime(msg.serverTime);
        if (!isMirror) logDiag(`Connected as ${msg.deviceId || deviceId}`);
        if (msg.ip && el.diagIp) el.diagIp.textContent = `${msg.ip}${msg.ipType ? ` (${msg.ipType})` : ''}`;
        if (msg.activeBroadcast && msg.activeBroadcast.active) handleIncomingMessage(msg.activeBroadcast);
        if (msg.context) renderContext(msg.context);
        else fetchTimetableContext();
        BoardFiles.setList(msg.files, serverNowMs());
        showCast(msg.activeCast);
        break;

      case 'heartbeat_request':
        sendHeartbeat();
        break;

      case 'heartbeat_ack':
      case 'pong':
        if (lastPingTimestamp) {
          latencyMs = Math.max(1, Math.round(performance.now() - lastPingTimestamp));
          setConnectionStatus('connected');
        }
        break;

      case 'context_update':
        logDiag('Real-time timetable context push received');
        renderContext(msg.context);
        BoardFiles.setList(msg.files, serverNowMs());
        if ('activeCast' in msg) showCast(msg.activeCast);
        break;

      case 'room_files':
        logDiag('Files of today received');
        BoardFiles.setList(msg.files, serverNowMs());
        break;

      case 'attendance_mark':
        if (msg.mark) {
          logDiag(`Mark received: ${msg.mark.studentName || 'Student'} (${msg.mark.maskedRegNo || '***'})`);
          BoardStage.addMark(msg.mark);
        }
        break;

      case 'board_unlinked':
        logDiag('Smart board unlinked from room. Switching to pairing mode...', 'WARN');
        clearRoom();
        checkBoardPairingStatus();
        break;

      case 'board_deleted':
        logDiag('Smart board was deregistered by administrator.', 'ERROR'); // the server closes the connection next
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
            document.getElementById('boardBroadcastPill').textContent = msg.kind === 'hall_shift' ? 'Room change' : 'Substitute';
            textEl.textContent = msg.message || msg.title || 'The timetable changed';
            barEl.classList.add('vis');
            if (msg.endsAt) {
              const endMs = new Date(msg.endsAt).getTime();
              if (Number.isFinite(endMs) && endMs > Date.now()) {
                activeBroadcastEndsAtMs = endMs;
              }
            }
            if (metaEl && !activeBroadcastEndsAtMs) metaEl.textContent = '';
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
          if (pillEl) pillEl.textContent = isEmg ? 'Emergency' : String(msg.label || cat).replace(/^./, c => c.toUpperCase());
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

      case 'material_cast':
        logDiag('Live classroom material cast received');
        if (msg.payload) showCast(msg.payload);
        break;
      case 'material_control':
        if (msg.payload) BoardCast.applyControl(msg.payload);
        break;
      case 'material_stop':
        logDiag('Live classroom material cast stopped');
        showCast(null);
        break;
      default:
        logDiag(`Unhandled message type: ${msg.type}`);
    }
  }

  /** The server knows what is on this board. A cast that was stopped while the board was offline must go. */
  function showCast(cast) {
    BoardFiles.heard(serverNowMs());
    if (cast) BoardCast.startCast(cast);
    else BoardCast.stopCast();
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
    if (isMirror) return;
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
        clearRoom();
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

  function setServerTime(iso) {
    const ms = new Date(iso).getTime();
    if (!Number.isNaN(ms)) serverTimeOffsetMs = ms - Date.now();
  }

  function renderContext(ctx) {
    if (!ctx) return;
    activeContext = ctx;
    if (ctx.serverTime) setServerTime(ctx.serverTime);
    if (!isMirror) cacheBoardContext(ctx);
    BoardStage.tick(serverNowMs());
    BoardStage.setContext(ctx);
  }

  /** The board no longer belongs to a room. */
  function clearRoom() {
    activeContext = null;
    el.boardClassName.hidden = true;
    BoardCast.stopCast();
    BoardFiles.clear();
    BoardStage.setSession(null);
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
  window.openSetupModal = function(reason = '') {
    const modal = document.getElementById('setupModal');
    const inpId = document.getElementById('setupDeviceId');
    const errBox = document.getElementById('setupErr');
    if (!modal) return;
    if (errBox) { errBox.textContent = reason; errBox.style.display = reason ? 'block' : 'none'; }
    if (inpId) inpId.value = deviceId || localStorage.getItem('eams_board_deviceId') || '';
    clearSetupPinInputs();
    modal.style.display = 'flex';
    modal.classList.add('open');
    setTimeout(() => {
      if (modal.contains(document.activeElement)) return; // somebody is typing already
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
          credentials: 'same-origin',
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
        boardApiKey = ''; // Handshake sets httpOnly board cookie (avoids re-sending consumed single-use temp code)
        if (data.token) boardToken = data.token;

        try {
          window.history.replaceState({}, document.title, window.location.pathname);
        } catch (e) { /* ignore */ }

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

  // ── Full screen: a prompt until somebody taps it (browsers only allow it after a tap) ──
  const fsPrompt = document.getElementById('fsPrompt');
  const isFullscreen = () => Boolean(document.fullscreenElement) || window.innerHeight >= window.screen.height;

  function toggleFullscreen() {
    const docEl = document.documentElement;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (docEl.requestFullscreen) docEl.requestFullscreen().catch(() => {});
    else if (docEl.webkitRequestFullscreen) docEl.webkitRequestFullscreen();
    fsPrompt.hidden = true;
  }

  fsPrompt.addEventListener('click', toggleFullscreen);
  document.getElementById('fsToggleBtn').addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => { fsPrompt.hidden = true; });

  const ACTIONS = {
    'logout': () => window.logoutBoard(),
    'setup': () => window.openSetupModal(),
    'setup-close': () => window.closeSetupModal(),
    'setup-submit': () => window.submitBoardSetup(),
    'diag-close': () => toggleDiagnostics(false)
  };
  document.querySelectorAll('[data-act]').forEach(btn => btn.addEventListener('click', () => ACTIONS[btn.dataset.act]()));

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
        if (data.roomHallNo) el.roomName.textContent = data.roomHallNo;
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
    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/timetable/boards/self-status', {
          credentials: 'same-origin',
          headers: getBoardPairingHeaders()
        });
        if (!res.ok) return;
        const data = await res.json();
        if (awaitingPollTimer !== timer) return; // on a slow network an earlier answer, or somebody with a code, was faster
        if (data.deviceId) {
          deviceId = data.deviceId;
          localStorage.setItem('eams_board_deviceId', deviceId);
        }
        if (data.status === 'Active') {
          hideAwaitingOverlay();
          window.closeSetupModal();
          logDiag(`Board ${deviceId} approved by administrator! Connecting...`);
          await connectWebSocket();
          checkBoardPairingStatus();
        }
      } catch (_) {}
    }, 4000);
    awaitingPollTimer = timer;
  }

  async function selfRegisterBoardOnLoad(explicit) {
    // BUG-038: Never silently register a new smart board on bare page load; require explicit action/pairing
    if (explicit !== true && !localStorage.getItem('eams_board_deviceId')) {
      logDiag('Board not paired yet. Waiting for explicit setup action.');
      if (window.openSetupModal) window.openSetupModal();
      return;
    }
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
      if (isPassing(res.status)) {
        logDiag(`The server is busy (${res.status}). Trying again soon.`, 'WARN');
        setConnectionStatus('disconnected');
        scheduleReconnect(selfRegisterBoardOnLoad);
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok || !data.board?.deviceId) {
        throw new Error(data.error || 'Self-registration failed.');
      }

      deviceId = data.board.deviceId;
      localStorage.setItem('eams_board_deviceId', deviceId);
      sessionStorage.removeItem('eams_board_logged_out');

      if (el.diagDeviceId) el.diagDeviceId.textContent = deviceId;

      if (data.board.status === 'Awaiting' || data.isAwaiting) {
        logDiag(`Self-registered as ${deviceId} (Awaiting administrator approval).`, 'WARN');
        showAwaitingOverlay(deviceId);
      } else {
        logDiag(`Board ${deviceId} is ${data.board.status}. Connecting via ticket...`);
        hideAwaitingOverlay();
        await connectWebSocket(); // a board that is not active hears why
        checkBoardPairingStatus();
      }
    } catch (err) {
      logDiag(`Self-registration skipped: ${err.message}`, 'WARN');
      if (err instanceof TypeError) { // fetch could not reach the server
        setConnectionStatus('disconnected');
        scheduleReconnect(selfRegisterBoardOnLoad);
      } else if (window.openSetupModal) window.openSetupModal();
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

    clearRoom();
    el.roomName.textContent = 'Signed out';

    logDiag(`Board session logged out for device: ${activeDeviceId}`, 'WARN');
    if (typeof dbToast === 'function') dbToast('Smart Board logged out.', 'info');
    if (window.openSetupModal) window.openSetupModal();
  };

  // ── Initialize ──
  if (isMirror) {
    document.body.classList.add('is-mirror');
    BoardCast.setMirror();
    window.addEventListener('message', (e) => {
      if (e.origin !== window.location.origin || e.source !== window.parent || !e.data || !e.data.boardFrame) return;
      if (e.data.boardFrame.type !== 'command') handleIncomingMessage(e.data.boardFrame);
    });
    window.parent.postMessage({ boardMirror: 'ready' }, window.location.origin);
    return;
  }

  fsPrompt.hidden = isFullscreen();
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