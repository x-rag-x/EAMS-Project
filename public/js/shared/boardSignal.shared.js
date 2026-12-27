/**
 * public/js/shared/boardSignal.shared.js
 * Whether a smart board is online, from its last signal only. A board that loses its power or network stays stored as
 * "Connected", so the stored state alone says nothing. Used by the Rooms page (window.BoardSignal) and by the server.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BoardSignal = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LIMIT_MS = 5 * 60 * 1000;

  /** Time of the last signal in ms, 0 when the board never sent one. */
  function lastSignal(board) {
    var times = [board && board.lastSeenAt, board && board.lastHeartbeatAt].map(function (t) { return t ? new Date(t).getTime() : 0; });
    return Math.max(times[0] || 0, times[1] || 0);
  }

  /** 'online', 'offline' (said goodbye, or silent for more than 5 minutes) or 'never'. */
  function state(board, now) {
    var last = lastSignal(board);
    if (!last) return 'never';
    return board.connectionStatus === 'Connected' && (now || Date.now()) - last <= LIMIT_MS ? 'online' : 'offline';
  }

  var LABEL = { online: 'Online', offline: 'Offline', never: 'Never connected' };

  return { LIMIT_MS: LIMIT_MS, lastSignal: lastSignal, state: state, label: function (board, now) { return LABEL[state(board, now)]; } };
}));
