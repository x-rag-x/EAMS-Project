'use strict';

/**
 * tests/_infra/app.js
 * Isolated Express + HTTP + 4-WebSocket ephemeral `:0` server factory.
 * Never touches port 3000 or starts background schedulers.
 */

require('./bootstrap');
const http = require('http');

let cachedApp = null;

function getApp() {
  if (!cachedApp) {
    cachedApp = require('../../app');
  }
  return cachedApp;
}

async function startTestServer({ attachWebSockets = true } = {}) {
  const app = getApp();
  const server = http.createServer(app);
  const openSockets = new Set();

  server.on('connection', (sock) => {
    openSockets.add(sock);
    sock.on('close', () => openSockets.delete(sock));
  });

  if (attachWebSockets) {
    const { initBoardSocket, handleBoardUpgrade } = require('../../services/board.socket');
    const { initTimetableSocket, handleTimetableUpgrade } = require('../../services/timetable.socket');
    const { handleNotifyUpgrade } = require('../../services/notify/socket');

    initBoardSocket(server, { attachUpgrade: false });
    initTimetableSocket(server, { attachUpgrade: false });

    server.on('upgrade', (req, socket, head) => {
      const pathname = (req.url || '').split('?')[0];
      if (pathname === '/ws/board' || pathname === '/ws/board-view' || pathname === '/ws/monitor') {
        handleBoardUpgrade(req, socket, head);
      } else if (pathname === '/ws/timetable') {
        handleTimetableUpgrade(req, socket, head);
      } else if (pathname === '/ws/notify') {
        handleNotifyUpgrade(req, socket, head).catch(() => socket.destroy());
      } else {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nNot Found\r\n\r\n');
        socket.destroy();
      }
    });
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = addr.port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}`;

  async function close() {
    for (const sock of openSockets) {
      try { sock.destroy(); } catch (_) {}
    }
    openSockets.clear();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { app, server, port, baseUrl, wsBaseUrl, close };
}

module.exports = {
  getApp,
  startTestServer,
};
