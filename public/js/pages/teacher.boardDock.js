/**
 * public/js/pages/teacher.boardDock.js
 * The board of the class a teacher is taking, on every page of the teacher portal: a button in the top bar with a panel
 * that holds a live view of the board, the controls of a cast and the materials that are ready.
 *
 * The live view is /board.html?mirror=1. It gets the same frames as the board in the room, over /ws/board-view.
 * teacher.materials.js owns the class list and the cast requests, and calls render() when either changes.
 */
(function (global) {
  'use strict';

  const L = global.TaLogic;
  const esc = global.escapeHtml;
  const $ = (id) => document.getElementById(id);
  const plans = () => global.TeacherMaterials;
  const CLOSED_KEY = 'teacher_board_panel_closed'; // the cast during which the teacher hid the panel

  let row = null;        // the class running now
  let isOpen = false;
  let online = false;
  let note = '';         // why there is no live view
  let socket = null;
  let frame = null;      // the live view
  let retryTimer = null;
  let retryMs = 5000;
  let controlsOf = '';   // cast the controls were built for

  const keyOf = (r) => (r ? `${r.date}|${r.classId}|${r.periodNumber}` : '');
  const castKey = (st) => (st ? `${st.sessionId}|${st.materialId}|${st.startedAt || ''}` : '');
  const isPaged = (st) => st.kind === 'pdf' || (st.kind === 'ppt' && st.hasPdfPreview);

  // ── Live view ──
  function buildView() {
    if (frame) return;
    frame = document.createElement('iframe');
    frame.src = '/board.html?mirror=1';
    frame.title = 'Live view of the board';
    frame.tabIndex = -1;
    $('bd-view').appendChild(frame);
  }

  function dropView() {
    clearTimeout(retryTimer);
    const ws = socket;
    socket = null;
    if (ws) ws.close();
    if (frame) frame.remove();
    frame = null;
  }

  async function connect() {
    clearTimeout(retryTimer);
    const asked = keyOf(row);
    if (!frame || !row || socket) return;
    let ticket;
    try {
      ticket = (await plans().api('/api/board-materials/board-view', { method: 'POST', body: { sessionId: row.sessionId }, background: true })).data.ticket;
    } catch (err) {
      if (keyOf(row) !== asked) return;
      note = err.status >= 400 && err.status < 500 && err.status !== 429 ? err.message : 'Trying to reach the board…';
      if (note !== err.message) retry();
      paintHead();
      return;
    }
    if (!frame || socket || keyOf(row) !== asked) return;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/board-view?ticket=${encodeURIComponent(ticket)}`);
    socket = ws;
    ws.onmessage = (e) => {
      if (socket !== ws) return;
      let msg;
      try { msg = JSON.parse(e.data); } catch (_) { return; }
      if (msg && typeof msg === 'object') onFrame(msg);
    };
    ws.onclose = (e) => {
      if (socket !== ws) return;
      socket = null;
      if (e.code === 4000) note = e.reason || 'The live view has ended';
      else if (e.code !== 4001) { note = 'Trying to reach the board…'; retry(); }
      paintHead();
    };
  }

  function retry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, retryMs);
    retryMs = Math.min(60000, retryMs * 2);
  }

  function onFrame(msg) {
    if (frame) frame.contentWindow.postMessage({ boardFrame: msg }, location.origin);
    const p = msg.payload || {};
    if (msg.type === 'init_ack') {
      retryMs = 5000;
      note = '';
      online = Boolean(msg.boardOnline);
      onCast(msg.activeCast || null);
    } else if (msg.type === 'board_status') online = Boolean(msg.online);
    else if (msg.type === 'material_cast') onCast(p);
    else if (msg.type === 'material_control') onCast(p.state);
    else if (msg.type === 'material_stop') onCast(null);
    paintHead();
  }

  function onCast(state) {
    if (state && row && String(state.classId) !== String(row.classId)) return;
    plans().setCast(row, state);
  }

  // ── Panel ──
  function paintHead() {
    if (!row) return;
    const isLive = Boolean(row.activeCast);
    const room = row.room || 'the room';
    $('bd').classList.toggle('is-casting', isLive);
    $('bd').classList.toggle('is-online', online);
    $('bd-btn-text').textContent = isLive ? `Casting in ${room}` : `Board ${room}`;
    $('bd-room').textContent = `${room} · ${row.className}`;
    $('bd-state').textContent = online ? 'Board is on' : 'Board is off';
    $('bd-note').textContent = note || (online ? '' : 'The board is off or not connected. It shows your cast as soon as it connects.');
    $('bd-note').hidden = !$('bd-note').textContent;
  }

  const btn = (action, label, value, cls) =>
    `<button type="button" class="bd-ctl${cls ? ` ${cls}` : ''}" data-rc="${action}"${value === undefined ? '' : ` data-val="${value}"`}>${label}</button>`;

  function controlsHtml(st) {
    const zoom = `<div class="bd-zoom" role="group" aria-label="Zoom"><button type="button" class="bd-ctl" data-zoom="-0.25" aria-label="Zoom out">−</button>` +
      `<output id="bd-zoom"></output><button type="button" class="bd-ctl" data-zoom="0.25" aria-label="Zoom in">+</button></div>${btn('pan', 'Up', -1, 'is-pan')}${btn('pan', 'Down', 1, 'is-pan')}`;
    let main = '';
    if (isPaged(st)) {
      main = `<div class="bd-row bd-pages">${btn('prev', 'Previous')}<label>Page <input type="number" id="bd-page" min="1" max="2000" inputmode="numeric"></label>${btn('next', 'Next', undefined, 'is-main')}</div><div class="bd-row">${zoom}</div>`;
    } else if (st.kind === 'video') {
      main = `<div class="bd-row">${btn('seek', '−10 s', -10)}${btn('play', 'Play', undefined, 'is-main')}${btn('seek', '+10 s', 10)}</div>` +
        `<div class="bd-row">${btn('seek', 'From the start', -1000000)}${btn('mute', 'Mute')}</div>`;
    } else if (st.kind === 'image') {
      main = `<div class="bd-row">${zoom}</div><div class="bd-row">${btn('rotate', 'Rotate')}</div>`;
    } else {
      main = `<p class="bd-hint">${st.embeddable ? 'Start and pause it on the board itself.' : 'The board shows a QR code that opens this link.'}</p>`;
    }
    return `<p class="bd-title" id="bd-title"></p>${main}<div class="bd-row">${btn('blank', 'Hide screen')}${btn('stop', 'Stop casting', undefined, 'is-stop')}</div>`;
  }

  /** Built once per cast, then only the values change: a button that was just pressed keeps the focus. */
  function paintControls() {
    const st = row.activeCast;
    const box = $('bd-live');
    box.hidden = !st;
    if (!st) { controlsOf = ''; return; }
    if (controlsOf !== castKey(st)) { controlsOf = castKey(st); box.innerHTML = controlsHtml(st); }
    $('bd-title').textContent = st.title || 'Material';
    const page = $('bd-page');
    if (page && document.activeElement !== page) page.value = st.page || 1;
    const zoom = $('bd-zoom');
    if (zoom) zoom.textContent = `${Math.round((st.zoom || 1) * 100)}%`;
    box.querySelectorAll('.is-pan').forEach((b) => { b.disabled = !(st.zoom > 1); }); // nothing is cut off before that
    const swap = (on, off, isOn, labels) => {
      const b = box.querySelector(`[data-rc="${on}"], [data-rc="${off}"]`);
      if (b) { b.dataset.rc = isOn ? off : on; b.textContent = labels[isOn ? 1 : 0]; }
    };
    swap('play', 'pause', st.isPlaying !== false, ['Play', 'Pause']);
    swap('mute', 'unmute', Boolean(st.isMuted), ['Mute', 'Unmute']);
    swap('blank', 'unblank', Boolean(st.isBlanked), ['Hide screen', 'Show screen']);
  }

  function paintList() {
    const list = row.materials || [];
    const html = list.length
      ? `<h3>Ready for this class</h3><ul>${list.map(({ material: m }) =>
        `<li><span class="bd-kind">${esc(plans().kindLabel(m.kind))}</span><span class="bd-name" title="${esc(m.title)}">${esc(m.title)}</span>${plans().castButtonHtml(row, m)}</li>`).join('')}</ul>`
      : '<p class="bd-hint">Nothing is prepared for this class.</p>';
    const box = $('bd-list');
    if (box._html !== html) { box._html = html; box.innerHTML = html; }
  }

  /** The class or its cast changed. */
  function render() {
    const next = plans().runningRow();
    const isOther = keyOf(next) !== keyOf(row);
    row = next;
    $('bd').hidden = !row;
    if (!row) { if (isOpen) toggle(false); return; }
    if (isOther) {
      online = Boolean(row.boardOnline);
      note = '';
      if (isOpen) { dropView(); buildView(); }
    } else if (!socket) online = Boolean(row.boardOnline);
    // Not for a file that opened by itself: the panel would cover the attendance button just when the class starts
    if (!isOpen && row.activeCast && !row.activeCast.isAuto && sessionStorage.getItem(CLOSED_KEY) !== castKey(row.activeCast)) toggle(true);
    paintHead();
    if (!isOpen) return;
    paintControls();
    paintList();
  }

  function toggle(open) {
    isOpen = open && Boolean(row);
    $('bd-panel').hidden = !isOpen;
    $('bd-btn').setAttribute('aria-expanded', String(isOpen));
    if (isOpen) { buildView(); paintHead(); paintControls(); paintList(); } else dropView();
  }

  function hide() {
    if (row && row.activeCast) sessionStorage.setItem(CLOSED_KEY, castKey(row.activeCast));
    toggle(false);
    $('bd-btn').focus();
  }

  function bind() {
    $('bd-btn').addEventListener('click', () => (isOpen ? hide() : toggle(true)));
    // "Take Attendance" in the menu and on the dashboard. The buttons of a class free the board in teacher.page.js.
    document.querySelectorAll('button[onclick="nav(\'att\')"]').forEach((b) => b.addEventListener('click', () => plans().freeBoard()));
    $('bd-close').addEventListener('click', hide);
    $('bd-panel').addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
    $('bd-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-mat-act="cast"]');
      if (b && row) plans().startCast(row.sessionId, b.dataset.matId, b);
    });
    $('bd-live').addEventListener('click', (e) => {
      const b = e.target.closest('[data-rc], [data-zoom]');
      if (!b || !row || !row.activeCast) return;
      if (b.dataset.zoom) {
        const zoom = Math.min(3, Math.max(1, (row.activeCast.zoom || 1) + Number(b.dataset.zoom)));
        plans().control(row, 'zoom', zoom);
      } else if (b.dataset.rc === 'stop') plans().stopCast(row.sessionId, b);
      else plans().control(row, b.dataset.rc, b.dataset.val === undefined ? undefined : Number(b.dataset.val));
    });
    $('bd-live').addEventListener('change', (e) => {
      if (e.target.id === 'bd-page' && row && Number(e.target.value) >= 1) plans().control(row, 'goto', Math.floor(Number(e.target.value)));
    });
    global.addEventListener('message', (e) => {
      if (frame && e.source === frame.contentWindow && e.origin === location.origin && e.data && e.data.boardMirror === 'ready') connect();
    });
  }

  global.BoardDock = { render, open: () => toggle(true), close: () => toggle(false) };
  document.addEventListener('DOMContentLoaded', () => { bind(); if (global.getToken && global.getToken()) plans().watch(); });
})(window);
