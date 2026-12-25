const pkg = require('./package.json');
console.log('\n  ┌─────────────────────────────────────────────────────────────┐');
console.log(`  │   Muster — Attendance Management System             v${pkg.version}   │`);
console.log('  └─────────────────────────────────────────────────────────────┘\n');

require('dotenv').config();
// Hosts run in UTC, 5:30 behind the college. Set before anything reads the clock; a TZ from the environment wins.
process.env.TZ = process.env.TZ || 'Asia/Kolkata';
const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');
if (process.env.FORCE_DNS === 'true') {
  const servers = process.env.DNS_SERVERS
    ? process.env.DNS_SERVERS.split(',').map(s => s.trim()).filter(Boolean)
    : ['8.8.8.8', '8.8.4.4'];
  try {
    dns.setServers(servers);
    console.log(`  [DNS] Forced DNS resolver → ${servers.join(', ')}`);
  } catch (e) {
    console.warn(`  [DNS] Failed to override DNS servers: ${e.message}`);
  }
}

const mongoose = require('mongoose');
const cfg = require('./config');
const app = require('./app');

// Start HTTP & WebSocket server listener
const http = require('http');
const server = http.createServer(app);
// Prevent Node's 5s default keepAliveTimeout from closing idle sockets mid-POST under Chrome reuse
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
// Unified WebSocket upgrade router (B10): single router for /ws/board, /ws/board-view, /ws/monitor, /ws/timetable; closes unknown paths
const { initBoardSocket, handleBoardUpgrade } = require('./services/board.socket');
initBoardSocket(server, { attachUpgrade: false });
const { initTimetableSocket, handleTimetableUpgrade } = require('./services/timetable.socket');
initTimetableSocket(server, { attachUpgrade: false });
const { handleNotifyUpgrade } = require('./services/notify/socket');
const { checkSystemBlockSync } = require('./utils/securityBlockService');

server.on('upgrade', (req, socket, head) => {
  if (cfg.NODE_ENV === 'production') {
    const lock = checkSystemBlockSync({
      cookieHeader: (req.headers && req.headers.cookie) || '',
      deviceId: (req.headers && req.headers['x-device-id']) || '',
    });
    if (lock && lock.blocked) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nSystem temporarily blocked due to developer tools policy.\r\n\r\n');
      socket.destroy();
      return;
    }
  }
  const pathname = (req.url || '').split('?')[0];

  if (pathname === '/ws/board' || pathname === '/ws/board-view' || pathname === '/ws/monitor') {
    handleBoardUpgrade(req, socket, head);
  } else if (pathname === '/ws/timetable') {
    handleTimetableUpgrade(req, socket, head);
  } else if (pathname === '/ws/notify') {
    handleNotifyUpgrade(req, socket, head).catch(() => socket.destroy());
  } else {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nNot Found: Unrecognized WebSocket endpoint\r\n\r\n');
    socket.destroy();
  }
});

const isDevFastBoot = process.env.MUSTER_DEV_RUNNER === '1' || cfg.NODE_ENV === 'development';
const { startBellScheduler, stopBellScheduler } = require('./services/bellScheduler');
const { startSubAdminExpiryScheduler, stopSubAdminExpiryScheduler } = require('./services/subAdminExpiryService');
const { startTrustDailyScheduler, stopTrustDailyScheduler } = require('./services/trustDailyService');
const { startBulkSweeper, stopBulkSweeper } = require('./services/bulk/sweeper');
const { startTimetableGoLiveJob, stopTimetableGoLiveJob } = require('./jobs/timetableGoLive');
const autoGenRunner = require('./services/autogen/runner');
require('./services/autogen/notifier');

const alertTick = require('./jobs/alertTick');
const odCompletion = require('./jobs/odCompletion');
const substitutionExpiry = require('./jobs/substitutionExpiry');
substitutionExpiry.setOnExpired(require('./services/notify/requests').substitutionsExpired);
const timetableVersionClose = require('./jobs/timetableVersionClose');
const actingRoles = require('./jobs/actingRoles');
const notifyRetention = require('./jobs/notifyRetention');
const notifyDigest = require('./jobs/notifyDigest');
const grievanceAutoClose = require('./jobs/grievanceAutoClose');
const archiveCleanup = require('./jobs/archiveCleanup');
const grievanceArchive = require('./jobs/grievanceArchive');
const archiveIntegrity = require('./jobs/archiveIntegrity');
const dayStart = require('./jobs/dayStart');
const workspaceShareExpiry = require('./jobs/workspaceShareExpiry');
const approvalReminders = require('./jobs/approvalReminders');
const timetableViewRun = require('./jobs/timetableViewRun');
const importWindowJob = require('./jobs/importWindow');
const bulkMailQueueJob = require('./jobs/bulkMailQueue');
const actionLogArchiveJob = require('./jobs/actionLogArchive');
const systemMaintenanceJob = require('./jobs/systemMaintenance');
const systemBackupJob = require('./jobs/systemBackup');
const attendanceWarning = require('./jobs/attendanceWarning');
const beforeBell = require('./jobs/beforeBell');
if (cfg.NODE_ENV === 'production') {
  require('./services/opsAlert').setSender(require('./services/notify/opsNotice').opsNotice);
  const errorReports = require('./services/errorReports');
  errorReports.switchOn();
  const tell = () => errorReports.tellCrashes().catch(err => console.warn('[errorReports] could not tell about a crash', err.name));
  if (mongoose.connection.readyState === 1) tell(); else mongoose.connection.once('open', tell);
}

function startBackgroundServices() {
  startBellScheduler();
  startSubAdminExpiryScheduler();
  startTrustDailyScheduler();
  startBulkSweeper();
  startTimetableGoLiveJob();
  alertTick.startJob(60 * 1000);
  odCompletion.startJob(60 * 60 * 1000);
  substitutionExpiry.startJob(15 * 60 * 1000);
  timetableVersionClose.startJob(5 * 60 * 1000);
  actingRoles.startJob(60 * 60 * 1000);
    notifyRetention.startJob();
    notifyDigest.startJob();
    grievanceAutoClose.startJob();
    archiveCleanup.startJob();
    grievanceArchive.startJob();
    archiveIntegrity.startJob();
  dayStart.startJob(60 * 60 * 1000);
  workspaceShareExpiry.startJob(6 * 60 * 60 * 1000);
  approvalReminders.startJob();
  timetableViewRun.startJob(60 * 1000);
  importWindowJob.startJob(10 * 60 * 1000);
  bulkMailQueueJob.startJob(5 * 60 * 1000);
  actionLogArchiveJob.startJob(24 * 60 * 60 * 1000);
  systemMaintenanceJob.startJob(20 * 1000);
  systemBackupJob.startJob(60 * 1000);
  // These write notices to real people, so only the live server runs them
  if (cfg.NODE_ENV === 'production') {
    attendanceWarning.startJob();
    beforeBell.startJob();
  }
}

let deferredBackgroundTimer = null;
const DEV_BG_DEFER_MS = Number(process.env.DEV_BG_DEFER_MS) || 15000;

if (!isDevFastBoot) {
  startBackgroundServices();
}

// Recover interrupted AutoGen runs once MongoDB connection is ready
if (mongoose.connection && mongoose.connection.readyState === 1) {
  autoGenRunner.recoverOnBoot().catch(() => {});
} else if (mongoose.connection && typeof mongoose.connection.once === 'function') {
  mongoose.connection.once('open', () => {
    autoGenRunner.recoverOnBoot().catch(() => {});
  });
}

const PORT = process.env.PORT || cfg.PORT;
const LISTEN_HOST = process.env.HOST || undefined;
const onServerListen = () => {
  if (cfg.isDevServer()) {
    try { require('./utils/devRuntimeRegistry').registerStart(PORT); } catch (_) {}
  }
  console.log(`  [1/4] Environment   →  ${cfg.NODE_ENV}`);
  if (cfg.NODE_ENV === 'development') {
    console.log('        • Timetable   : TEST MODE, effective-date and go-live waits are OFF');
  }
  console.log(`  [2/4] HTTP Server   →  http://${LISTEN_HOST || 'localhost'}:${PORT}`);
  console.log(`        • WebSockets  : /ws/board, /ws/monitor, /ws/timetable active`);
  if (isDevFastBoot) {
    console.log(`        • Schedulers  : Bell (30s) · SubAdmin (60s) · Trust (24h) [deferred ${Math.round(DEV_BG_DEFER_MS / 1000)}s in dev]`);
    console.log(`        • Background  : Bulk sweeper & GoLive workers [deferred ${Math.round(DEV_BG_DEFER_MS / 1000)}s in dev]`);
    deferredBackgroundTimer = setTimeout(() => {
      deferredBackgroundTimer = null;
      startBackgroundServices();
    }, DEV_BG_DEFER_MS);
    if (deferredBackgroundTimer.unref) deferredBackgroundTimer.unref();
  } else {
    console.log(`        • Schedulers  : Bell (30s) · SubAdmin (60s) · Trust (24h)`);
    console.log(`        • Background  : Bulk sweeper & GoLive workers active`);
  }
};
if (LISTEN_HOST) {
  server.listen(PORT, LISTEN_HOST, onServerListen);
} else {
  server.listen(PORT, onServerListen);
}

// Graceful Shutdown Handler (Checklist R3)
function gracefulShutdown(signal) {
  console.log('[Server] Received ' + signal + '. Starting graceful shutdown...');
  if (deferredBackgroundTimer) {
    clearTimeout(deferredBackgroundTimer);
    deferredBackgroundTimer = null;
  }
  if (cfg.isDevServer()) {
    try { require('./utils/devRuntimeRegistry').registerStop(); } catch (_) {}
  }

  // Stop background jobs
  try { stopBellScheduler(); } catch (_) {}
  try { stopSubAdminExpiryScheduler(); } catch (_) {}
  try { stopTrustDailyScheduler(); } catch (_) {}
  try { stopBulkSweeper(); } catch (_) {}
  try { stopTimetableGoLiveJob(); } catch (_) {}
  try { alertTick.stopJob(); } catch (_) {}
  try { odCompletion.stopJob(); } catch (_) {}
  try { substitutionExpiry.stopJob(); } catch (_) {}
  try { timetableVersionClose.stopJob(); } catch (_) {}
  try { actingRoles.stopJob(); } catch (_) {}
    try { notifyRetention.stopJob(); } catch (_) {}
    try { notifyDigest.stopJob(); } catch (_) {}
    try { grievanceAutoClose.stopJob(); } catch (_) {}
    try { archiveCleanup.stopJob(); } catch (_) {}
    try { grievanceArchive.stopJob(); } catch (_) {}
    try { archiveIntegrity.stopJob(); } catch (_) {}
  try { dayStart.stopJob(); } catch (_) {}
  try { workspaceShareExpiry.stopJob(); } catch (_) {}
  try { approvalReminders.stopJob(); } catch (_) {}
  try { timetableViewRun.stopJob(); } catch (_) {}
  try { importWindowJob.stopJob(); } catch (_) {}
  try { bulkMailQueueJob.stopJob(); } catch (_) {}
  try { actionLogArchiveJob.stopJob(); } catch (_) {}
  try { systemMaintenanceJob.stopJob(); } catch (_) {}
  try { systemBackupJob.stopJob(); } catch (_) {}
  try { attendanceWarning.stopJob(); } catch (_) {}
  try { beforeBell.stopJob(); } catch (_) {}

  // Stop HTTP server after terminating active AutoGen worker threads cleanly
  Promise.resolve(autoGenRunner.gracefulShutdown(2500)).catch(() => {}).finally(() => {
    server.close(async () => {
      console.log('[Server] HTTP server closed.');
      try {
        if (mongoose.connection && mongoose.connection.readyState !== 0) {
          await mongoose.connection.close(false);
          console.log('[Server] MongoDB connection closed.');
        }
      } catch (err) {
        console.error('[Server] Error closing MongoDB connection:', err.message);
      }
      process.exit(0);
    });
  });

  // Force exit after 10s if connections fail to close
  setTimeout(() => {
    console.error('[Server] Graceful shutdown timed out. Forcing exit.');
    process.exit(1);
  }, 10000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
