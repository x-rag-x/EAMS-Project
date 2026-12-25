/**
 * public/js/pages/board.cast.js
 * The material a teacher casts, on the whole screen of the board: PDF, video, image or link, under remote control.
 * Files open from the copy that the board stores (board.files.js).
 * The cast ends with the class (state.endsAt), also when nobody stops it.
 */
(function (global) {
  'use strict';

  var _state = null;
  var _now = Date.now();
  var _isMirror = false; // the live view on the teacher page: no sound
  var _request = 0;      // counts what was asked for, so a late answer for an older file or page is dropped
  var _fileUrl = '';
  var _isMissing = false; // the file did not load, and is tried again
  var _tries = 0;
  var _retryTimer = null;

  var esc = global.escapeHtml;
  function byId(id) { return document.getElementById(id); }

  function isSafeMediaUrl(raw) {
    var u = String(raw || '').trim();
    if (u.charAt(0) === '/' && u.charAt(1) !== '/') return true;
    return /^https?:\/\//i.test(u);
  }

  function isPaged(state) {
    return state.kind === 'pdf' || (state.kind === 'ppt' && state.hasPdfPreview);
  }

  /** The new page loads behind the one on screen, so a page change does not flash white. */
  function showPage(state, url) {
    var view = byId('castView');
    var old = view.querySelectorAll('iframe');
    var frame = document.createElement('iframe');
    frame.className = 'cast-frame is-loading';
    frame.title = state.title || 'Material';
    frame.src = url + '#page=' + (Number(state.page) || 1) + '&toolbar=0&navpanes=0&view=Fit';
    var swap = function () {
      frame.classList.remove('is-loading');
      old.forEach(function (f) { f.remove(); });
    };
    frame.addEventListener('load', function () { setTimeout(swap, 250); });
    view.appendChild(frame);
    if (!old.length) frame.classList.remove('is-loading');
  }

  function showCard(state, text) {
    byId('castView').innerHTML =
      '<div class="cast-card">' +
        (state.qrDataUrl && /^data:image\/png;base64,/.test(state.qrDataUrl) ? '<img class="cast-qr" src="' + esc(state.qrDataUrl) + '" alt="QR code that opens the link">' : '') +
        '<div><h2>' + esc(state.title) + '</h2>' +
        '<p>' + esc(text || (state.qrDataUrl ? 'Scan the code to open this on your phone' : 'This cannot be shown on the board')) + '</p>' +
        (state.externalUrl ? '<p class="cast-url">' + esc(state.externalUrl) + '</p>' : '') + '</div>' +
      '</div>';
  }

  // ── Video: every screen follows the time the server keeps ──
  function videoTime(state) {
    var t = Number(state.videoTime) || 0;
    return state.isPlaying === false ? t : t + Math.max(0, _now - (Number(state.videoTimeAt) || _now)) / 1000;
  }

  function syncVideo(isSeek) {
    var vid = byId('castVideo');
    if (!vid || !_state) return;
    var want = videoTime(_state);
    if (vid.duration) want = Math.min(want, vid.duration);
    if (isSeek || Math.abs(vid.currentTime - want) > 2) vid.currentTime = want;
    vid.muted = _isMirror || _state.isMuted === true;
    if (_state.isPlaying === false) vid.pause();
    else {
      // A browser may refuse sound until somebody touched the board. Then it plays without sound.
      vid.play().catch(function () { vid.muted = true; vid.play().catch(function () {}); });
    }
  }

  function showVideo(state, url) {
    byId('castView').innerHTML = '<video id="castVideo" class="cast-video" playsinline preload="auto"></video>';
    var vid = byId('castVideo');
    vid.addEventListener('loadedmetadata', function () { syncVideo(true); });
    vid.addEventListener('error', function () {
      if (!vid.isConnected) return;
      if (vid.error && vid.error.code === 4) showCard(state, 'This board cannot play this video. MP4 works best.');
      else tryAgain();
    });
    vid.src = url;
  }

  function showImage(state, url) {
    byId('castView').innerHTML = '<img class="cast-img" src="' + esc(url) + '" alt="' + esc(state.title) + '">';
    byId('castView').firstChild.addEventListener('error', function () {
      if (this.isConnected) showCard(state, 'This picture cannot be opened. The file may be damaged.');
    });
  }

  // ── Loading ──
  /** What the board says while a file loads. `part` is how much is here, from 0 to 1. */
  function say(text, part) {
    byId('castWait').hidden = !text;
    byId('castWaitText').textContent = text || '';
    byId('castWaitBar').hidden = part === undefined;
    byId('castWaitBar').value = part || 0;
  }

  /** The network failed. The board goes on trying as long as the file is cast. */
  function tryAgain() {
    _isMissing = true;
    say('The network is slow. Trying again…');
    clearTimeout(_retryTimer);
    _retryTimer = setTimeout(showFile, Math.min(30000, 3000 * Math.pow(2, _tries++)));
  }

  /** Show the file, or the page it is on now. The first time the board has to fetch it, which can take a while. */
  function showFile() {
    var mine = ++_request;
    var isLate = function () { return mine !== _request; };
    var onPart = function (part) { if (!isLate()) say('Loading ' + (_state.title || 'the file') + '…', part); };
    // A stored file opens at once, so nothing is said about it
    var slow = setTimeout(onPart, 600, 0);
    global.BoardFiles.open(_state, onPart).then(function (url) {
      if (isLate()) return URL.revokeObjectURL(url);
      if (!isSafeMediaUrl(url) && !/^blob:/.test(url)) return showCard(_state);
      URL.revokeObjectURL(_fileUrl);
      _fileUrl = url;
      _isMissing = false;
      _tries = 0;
      say('');
      if (isPaged(_state)) showPage(_state, url);
      else if (_state.kind === 'video') showVideo(_state, url);
      else showImage(_state, url);
      place(_state);
    }).catch(function () {
      if (!isLate()) tryAgain();
    }).finally(function () { clearTimeout(slow); });
  }

  function clear() {
    _request++;
    clearTimeout(_retryTimer);
    _isMissing = false;
    _tries = 0;
    say('');
    byId('castView').innerHTML = ''; // also ends the sound of a video or an embedded page
    URL.revokeObjectURL(_fileUrl);
    _fileUrl = '';
  }

  function render(state) {
    clear();
    if (isPaged(state) && navigator.pdfViewerEnabled === false) {
      showCard(state, _isMirror ? 'This device cannot show PDF files here. Use the buttons to turn the pages on the board.'
        : 'The browser of this board cannot show PDF files. Upload the pages as pictures (JPG or PNG).');
    } else if (isPaged(state) || state.kind === 'video' || state.kind === 'image') {
      showFile();
    } else if (state.kind === 'link' && state.embeddable && isSafeMediaUrl(state.streamUrl)) {
      byId('castView').innerHTML = '<iframe class="cast-frame" src="' + esc(state.streamUrl) + '" title="' + esc(state.title) + '" sandbox="allow-scripts allow-same-origin allow-presentation allow-popups" allow="autoplay; fullscreen" allowfullscreen></iframe>';
    } else showCard(state);
  }

  /** Title line, zoom, rotation and the paused screen. */
  function update(state) {
    byId('castTitle').textContent = state.title || 'Material';
    var bits = [];
    if (isPaged(state)) bits.push('Page ' + (state.page || 1));
    if (state.teacherName) bits.push(state.teacherName);
    byId('castMeta').textContent = bits.join(' · ');
    var view = byId('castView');
    view.style.setProperty('--zoom', Number(state.zoom) || 1);
    view.style.setProperty('--rotate', (Number(state.rotate) || 0) + 'deg');
    view.classList.toggle('is-side', (Number(state.rotate) || 0) % 180 !== 0);
    byId('castBlank').hidden = !state.isBlanked;
  }

  /** Zoomed in: centred across, and as far down as the teacher moved. */
  function place(state) {
    var view = byId('castView');
    view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2;
    view.scrollTop = (view.scrollHeight - view.clientHeight) * (Number(state.panY) || 0);
  }

  function startCast(state) {
    if (!state || (state.endsAt && _now >= state.endsAt)) return;
    // The board only reconnected, or opened the file before the server said so: what is on screen stays
    var isSame = Boolean(_state) && !_isMissing && _state.materialId === state.materialId && _state.fileId === state.fileId &&
      (Boolean(state.fileId) || _state.streamUrl === state.streamUrl);
    var before = _state;
    _state = Object.assign({}, state);
    byId('boardCastStage').hidden = false;
    global.BoardStage.layout();
    update(_state);
    if (isSame) follow(before.page);
    else render(_state);
    place(_state);
  }

  /** The same file: only its page or its time can be another. While it loads there is nothing to change yet. */
  function follow(page, isSeek) {
    if (_state.kind === 'video') syncVideo(isSeek);
    else if (_fileUrl && isPaged(_state) && _state.page !== page) showFile();
  }

  function applyControl(msg) {
    if (!_state || !msg) return;
    var page = _state.page;
    if (msg.state) _state = Object.assign({}, _state, msg.state);
    update(_state);
    follow(page, msg.action === 'seek');
    place(_state);
  }

  function stopCast() {
    if (!_state) return;
    clear();
    _state = null;
    byId('boardCastStage').hidden = true;
    global.BoardStage.layout();
    global.BoardFiles.close();
  }

  /** Called every second with the server's time. */
  function tick(nowMs) {
    _now = nowMs;
    if (_state && _state.endsAt && nowMs >= _state.endsAt) stopCast();
  }

  global.BoardCast = {
    startCast: startCast, applyControl: applyControl, stopCast: stopCast, tick: tick,
    setMirror: function () { _isMirror = true; global.BoardFiles.setMirror(); },
    getState: function () { return _state; }
  };
})(window);
