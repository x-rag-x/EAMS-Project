'use strict';

/**
 * scripts/dev-runner.js
 * Debounced development server supervisor for `npm run dev`.
 * - Starts `server.js` once cleanly (zero restarts if no backend files change).
 * - When relevant files are edited, waits 30s after the last change before restarting once.
 * - Links live supervisor state with `.agents/runtime/dev-runner-state.json` & `RUNTIME_BOARD.md`.
 * - Supports one-shot agent force-restart requests via `.agents/runtime/restart-request.json`
 *   (triggered by `agent_board.py restart`), returning immediately to normal 30s debounce after restart.
 * - Ignores non-runtime directories (.agents, .antigravity, .git, tests, node_modules, etc.)
 *   and static public/ assets (except public/js/shared/ which is required by utils/pageRoutes.js).
 */

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync, execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const WATCH_ROOT = process.env.DEV_WATCH_ROOT
  ? path.resolve(process.env.DEV_WATCH_ROOT)
  : ROOT;
const ENTRY_SCRIPT = process.env.DEV_ENTRY_SCRIPT
  ? path.resolve(ROOT, process.env.DEV_ENTRY_SCRIPT)
  : path.join(ROOT, 'server.js');
const RUNTIME_DIR = process.env.DEV_RUNNER_RUNTIME_DIR
  ? path.resolve(process.env.DEV_RUNNER_RUNTIME_DIR)
  : path.join(ROOT, '.agents', 'runtime');
const RUNNER_STATE_FILE = path.join(RUNTIME_DIR, 'dev-runner-state.json');
const RESTART_REQUEST_FILE = path.join(RUNTIME_DIR, 'restart-request.json');
const SERVER_PID_FILE = path.join(RUNTIME_DIR, 'server-process.json');
const AGENT_BOARD_SCRIPT = path.join(ROOT, '.agents', 'skills', 'agent-board', 'scripts', 'agent_board.py');

const DEBOUNCE_MS = (() => {
  const n = Number(process.env.DEV_RESTART_DEBOUNCE_MS);
  return Number.isFinite(n) && n >= 50 ? n : 30000;
})();
const RUNNER_STARTED_AT_MS = Date.now();

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.agents',
  '.antigravity',
  '.claude',
  '.superpowers',
  '.playwright-mcp',
  'tests',
  'scripts',
  'dev',
  'screenshots',
  'screens',
  'uploads',
  'backups',
  'logs',
  'tmp',
]);

const WATCHED_EXTS = new Set(['.js', '.cjs', '.mjs', '.json']);
const TEMP_FILE_RE = /(?:\.tmp(?:\.\d+)?|~|\.swp|\.swo|\.bak)$/i;

function shouldWatchPath(rawFilename) {
  if (!rawFilename) return false;
  const rel = String(rawFilename).replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel || TEMP_FILE_RE.test(rel)) return false;

  const parts = rel.split('/');
  if (parts.some((seg) => IGNORED_DIRS.has(seg))) return false;

  // Serve updated HTML/CSS/page JS dynamically without restarting Node,
  // except public/js/shared/* which the Express router requires on the server.
  if (parts[0] === 'public' && !rel.startsWith('public/js/shared/')) {
    return false;
  }

  if (rel === '.env') return true;
  const ext = path.extname(rel).toLowerCase();
  return WATCHED_EXTS.has(ext);
}

let child = null;
let restartTimer = null;
let isShuttingDown = false;
let isRestarting = false;
let pendingRestartAfterStop = false;
let lastChangedFile = '';
let runtimePollTimer = null;
let runtimeWatcher = null;
let boardSyncInFlight = false;
let boardSyncQueued = false;
let lastHandledRequestId = '';
let handlingRestartRequest = false;
const watchers = [];

const runnerState = {
  supervisorPid: process.pid,
  childPid: null,
  entryScript: path.relative(ROOT, ENTRY_SCRIPT).replace(/\\/g, '/') || 'server.js',
  port: Number(process.env.PORT) || 3000,
  debounceMs: DEBOUNCE_MS,
  debounceSeconds: Math.round(DEBOUNCE_MS / 1000),
  mode: 'normal',
  state: 'starting',
  lastChangedFile: '',
  scheduledRestartAt: null,
  lastRestartReason: '',
  lastForceRestart: null,
  startedAt: new Date(RUNNER_STARTED_AT_MS).toISOString(),
  updatedAt: new Date().toISOString(),
};

function runtimeTrackingEnabled() {
  if (process.env.NODE_ENV === 'production') return false;
  return Boolean(process.env.DEV_RUNNER_RUNTIME_DIR) || fs.existsSync(path.join(ROOT, '.agents'));
}

function writeRunnerState(patch) {
  if (patch && typeof patch === 'object') {
    Object.assign(runnerState, patch);
  }
  runnerState.updatedAt = new Date().toISOString();
  if (!runtimeTrackingEnabled()) return;

  try {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    const tmpFile = `${RUNNER_STATE_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmpFile, JSON.stringify(runnerState, null, 2), 'utf8');
    fs.renameSync(tmpFile, RUNNER_STATE_FILE);
  } catch (_) {
    // Non-fatal: runtime board tracking must never break dev server supervision
  }
}

function removeRunnerStateFile() {
  try {
    if (fs.existsSync(RUNNER_STATE_FILE)) {
      fs.unlinkSync(RUNNER_STATE_FILE);
    }
  } catch (_) {}
}

function boardSyncEnv() {
  if (!process.env.DEV_RUNNER_RUNTIME_DIR) return process.env;
  return {
    ...process.env,
    AGENT_BOARD_RUNTIME_DIR: RUNTIME_DIR,
  };
}

function syncBoard() {
  if (!runtimeTrackingEnabled()) return;
  if (process.env.DEV_RUNNER_DISABLE_BOARD_SYNC === '1') return;
  if (!fs.existsSync(AGENT_BOARD_SCRIPT)) return;
  if (boardSyncInFlight) {
    boardSyncQueued = true;
    return;
  }

  boardSyncInFlight = true;
  try {
    const proc = spawn('python', [AGENT_BOARD_SCRIPT, 'status'], {
      cwd: ROOT,
      env: boardSyncEnv(),
      stdio: 'ignore',
      windowsHide: true,
    });
    proc.on('exit', () => {
      boardSyncInFlight = false;
      if (boardSyncQueued && !isShuttingDown) {
        boardSyncQueued = false;
        syncBoard();
      }
    });
    proc.on('error', () => {
      boardSyncInFlight = false;
      boardSyncQueued = false;
    });
  } catch (_) {
    boardSyncInFlight = false;
    boardSyncQueued = false;
  }
}

function syncBoardSync() {
  if (!runtimeTrackingEnabled()) return;
  if (process.env.DEV_RUNNER_DISABLE_BOARD_SYNC === '1') return;
  if (!fs.existsSync(AGENT_BOARD_SCRIPT)) return;
  try {
    spawnSync('python', [AGENT_BOARD_SCRIPT, 'status'], {
      cwd: ROOT,
      env: boardSyncEnv(),
      stdio: 'ignore',
      timeout: 2000,
      windowsHide: true,
    });
  } catch (_) {}
}

function checkServerListeningState() {
  if (isShuttingDown || !child || !child.pid) return;
  if (runnerState.state !== 'starting' && runnerState.state !== 'restarting') return;
  try {
    if (!fs.existsSync(SERVER_PID_FILE)) return;
    const raw = fs.readFileSync(SERVER_PID_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (data && Number(data.pid) === Number(child.pid)) {
      writeRunnerState({
        state: 'running',
        mode: 'normal',
        port: Number(data.port) || runnerState.port,
        scheduledRestartAt: null,
      });
      syncBoard();
    }
  } catch (_) {}
}

function consumeRestartRequest() {
  if (isShuttingDown || handlingRestartRequest) return false;
  if (!fs.existsSync(RESTART_REQUEST_FILE)) return false;

  handlingRestartRequest = true;
  try {
    let raw = '';
    try {
      raw = fs.readFileSync(RESTART_REQUEST_FILE, 'utf8');
    } catch (_) {
      return false;
    }
    if (!raw || !raw.trim()) return false;

    let reqObj = null;
    try {
      reqObj = JSON.parse(raw);
    } catch (_) {
      return false;
    }

    const reqId = String((reqObj && reqObj.requestId) || '');
    if (reqId && reqId === lastHandledRequestId) {
      try { fs.unlinkSync(RESTART_REQUEST_FILE); } catch (_) {}
      return false;
    }

    // Consume immediately so a single request causes exactly one restart
    if (reqId) lastHandledRequestId = reqId;
    try {
      if (fs.existsSync(RESTART_REQUEST_FILE)) {
        fs.unlinkSync(RESTART_REQUEST_FILE);
      }
    } catch (_) {}

    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }

    const by = String((reqObj && reqObj.requestedBy) || 'agent').trim() || 'agent';
    const reason = String((reqObj && reqObj.reason) || 'final edit').trim() || 'final edit';
    const secs = Math.round(DEBOUNCE_MS / 1000);

    runnerState.lastForceRestart = {
      requestId: reqId || null,
      requestedBy: by,
      reason,
      requestedAt: (reqObj && reqObj.requestedAt) || null,
      executedAt: new Date().toISOString(),
    };
    runnerState.mode = 'normal';
    runnerState.scheduledRestartAt = null;

    console.log(
      `\n  [DevRunner] Force restart requested by ${by} (${reason}). Restarting now and returning to normal ${secs}s debounce...`
    );

    performRestart(`force-restart by ${by}: ${reason}`).catch((err) => {
      console.error('  [DevRunner] Force restart error:', err.message);
    });
    return true;
  } finally {
    handlingRestartRequest = false;
  }
}

function setupRuntimeLink() {
  if (!runtimeTrackingEnabled()) return;
  try {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    // Clear stale pre-boot restart request left from an earlier stopped session
    if (fs.existsSync(RESTART_REQUEST_FILE)) {
      try {
        const st = fs.statSync(RESTART_REQUEST_FILE);
        if (st.mtimeMs < RUNNER_STARTED_AT_MS - 2000) {
          fs.unlinkSync(RESTART_REQUEST_FILE);
        }
      } catch (_) {}
    }

    runtimeWatcher = fs.watch(RUNTIME_DIR, { recursive: false }, (_eventType, filename) => {
      const name = filename ? String(filename) : '';
      if (!name || name === 'restart-request.json') {
        consumeRestartRequest();
      }
      if (!name || name === 'server-process.json') {
        checkServerListeningState();
      }
    });
    runtimeWatcher.on('error', () => {});
  } catch (_) {}

  runtimePollTimer = setInterval(() => {
    consumeRestartRequest();
    checkServerListeningState();
  }, 500);
  if (runtimePollTimer.unref) runtimePollTimer.unref();
}

function spawnServer() {
  if (isShuttingDown) return;
  const env = {
    ...process.env,
    MUSTER_DEV_RUNNER: '1',
    MUSTER_DEV_DEBOUNCE_MS: String(DEBOUNCE_MS),
    NODE_ENV: process.env.NODE_ENV || 'development',
  };
  child = spawn(process.execPath, [ENTRY_SCRIPT], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  });

  writeRunnerState({
    childPid: child.pid || null,
    state: 'starting',
    mode: 'normal',
    scheduledRestartAt: null,
  });
  syncBoard();

  const spawnedChild = child;
  spawnedChild.on('exit', (code, signal) => {
    if (child === spawnedChild) {
      child = null;
    }
    if (isShuttingDown) return;
    if (isRestarting || pendingRestartAfterStop) return;
    writeRunnerState({
      childPid: null,
      state: code !== 0 && code !== null ? 'crashed' : 'stopped',
      mode: 'normal',
      scheduledRestartAt: null,
    });
    syncBoard();
    if (code !== 0 && code !== null) {
      console.error(
        `\n  [DevRunner] Server exited with code ${code}${signal ? ` (${signal})` : ''}. Waiting for file changes or agent force-restart...`
      );
    }
  });
}

function stopChild() {
  return new Promise((resolve) => {
    const active = child;
    if (!active || active.exitCode !== null || active.signalCode !== null) {
      child = null;
      return resolve();
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      if (child === active) child = null;
      resolve();
    };

    active.once('exit', finish);
    try {
      active.kill('SIGTERM');
    } catch (_) {
      return finish();
    }

    const killTimer = setTimeout(() => {
      if (settled) return;
      try {
        if (process.platform === 'win32' && active.pid) {
          execSync(`taskkill /PID ${active.pid} /T /F`, { stdio: 'ignore' });
        } else {
          active.kill('SIGKILL');
        }
      } catch (_) {
        try { active.kill('SIGKILL'); } catch (__) {}
      }
      setTimeout(finish, 150);
    }, 3500);
    if (killTimer.unref) killTimer.unref();
  });
}

async function performRestart(reason) {
  if (isShuttingDown) return;
  if (isRestarting) {
    pendingRestartAfterStop = true;
    return;
  }
  isRestarting = true;
  pendingRestartAfterStop = false;
  const label = reason || lastChangedFile || 'file change';
  writeRunnerState({
    state: 'restarting',
    mode: 'normal',
    scheduledRestartAt: null,
    lastRestartReason: label,
  });
  syncBoard();
  console.log(`\n  [DevRunner] Restarting server (${label})...`);
  try {
    await stopChild();
  } finally {
    isRestarting = false;
  }
  if (isShuttingDown) return;
  if (pendingRestartAfterStop) {
    pendingRestartAfterStop = false;
  }
  spawnServer();
}

function scheduleRestart(relPath) {
  if (isShuttingDown) return;
  lastChangedFile = relPath;
  const wasPending = Boolean(restartTimer);
  if (restartTimer) clearTimeout(restartTimer);

  const scheduledAt = new Date(Date.now() + DEBOUNCE_MS).toISOString();
  if (!wasPending) {
    const secs = Math.round(DEBOUNCE_MS / 1000);
    console.log(`\n  [DevRunner] Edit detected (${relPath}). Waiting ${secs}s before restarting (agents can force restart via agent_board.py restart)...`);
  }

  writeRunnerState({
    state: 'waiting_restart',
    mode: 'normal',
    lastChangedFile: relPath,
    scheduledRestartAt: scheduledAt,
  });
  if (!wasPending) {
    syncBoard();
  }

  restartTimer = setTimeout(() => {
    restartTimer = null;
    performRestart(lastChangedFile).catch((err) => {
      console.error('  [DevRunner] Restart error:', err.message);
    });
  }, DEBOUNCE_MS);
  if (restartTimer.unref) restartTimer.unref();
}

function setupWatchers() {
  try {
    const rootWatcher = fs.watch(WATCH_ROOT, { recursive: true }, (_eventType, filename) => {
      if (!filename) return;
      const rel = String(filename).replace(/\\/g, '/');
      if (shouldWatchPath(rel)) {
        scheduleRestart(rel);
      }
    });
    rootWatcher.on('error', (err) => {
      console.warn('  [DevRunner] Watcher warning:', err.message);
    });
    watchers.push(rootWatcher);
  } catch (err) {
    // Fallback for environments where recursive fs.watch is unavailable
    const fallbackDirs = ['', 'config', 'middleware', 'models', 'routes', 'services', 'utils', 'validation', 'jobs', 'public/js/shared'];
    for (const dir of fallbackDirs) {
      const full = dir ? path.join(WATCH_ROOT, dir) : WATCH_ROOT;
      if (!fs.existsSync(full)) continue;
      const w = fs.watch(full, { recursive: false }, (_eventType, filename) => {
        if (!filename) return;
        const rel = dir ? `${dir}/${filename}` : String(filename);
        if (shouldWatchPath(rel)) {
          scheduleRestart(rel);
        }
      });
      w.on('error', () => {});
      watchers.push(w);
    }
  }
}

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (runtimePollTimer) {
    clearInterval(runtimePollTimer);
    runtimePollTimer = null;
  }
  if (runtimeWatcher) {
    try { runtimeWatcher.close(); } catch (_) {}
    runtimeWatcher = null;
  }
  for (const w of watchers) {
    try { w.close(); } catch (_) {}
  }
  console.log(`\n  [DevRunner] Received ${signal}. Stopping server...`);
  await stopChild();
  removeRunnerStateFile();
  syncBoardSync();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

if (process.stdin && process.stdin.isTTY) {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    if (String(chunk).trim().toLowerCase() === 'rs') {
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      performRestart('manual rs').catch(() => {});
    }
  });
}

if (require.main === module) {
  const secs = (DEBOUNCE_MS / 1000).toFixed(DEBOUNCE_MS % 1000 === 0 ? 0 : 1);
  console.log(`  [DevRunner] Watching backend files (restart debounce: ${secs}s; linked to RUNTIME_BOARD)...`);
  setupRuntimeLink();
  setupWatchers();
  spawnServer();
}

module.exports = {
  shouldWatchPath,
  DEBOUNCE_MS,
  consumeRestartRequest,
  writeRunnerState,
};
