const fs = require('fs');
const path = require('path');

const RUNTIME_DIR = process.env.DEV_RUNNER_RUNTIME_DIR
  ? path.resolve(process.env.DEV_RUNNER_RUNTIME_DIR)
  : path.join(__dirname, '..', '.agents', 'runtime');
const SERVER_PID_FILE = path.join(RUNTIME_DIR, 'server-process.json');

/**
 * Record live dev server PID metadata for multi-agent runtime coordination.
 * Runs strictly in non-production environments when .agents/ exists.
 * @param {number|string} port
 */
function registerStart(port) {
  try {
    if (process.env.NODE_ENV === 'production') return;
    const agentsDir = path.join(__dirname, '..', '.agents');
    if (!fs.existsSync(agentsDir)) return;

    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    const payload = {
      pid: process.pid,
      ppid: process.ppid || null,
      port: Number(port) || 3000,
      watchMode: process.execArgv.some((arg) => arg.startsWith('--watch')) || process.env.MUSTER_DEV_RUNNER === '1',
      startedAt: new Date().toISOString(),
    };
    const tmpFile = `${SERVER_PID_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpFile, SERVER_PID_FILE);
  } catch (_) {
    // Non-fatal: dev runtime tracking must never interfere with server startup
  }
}

/**
 * Remove the dev server PID record if it belongs to the exiting process.
 */
function registerStop() {
  try {
    if (!fs.existsSync(SERVER_PID_FILE)) return;
    const raw = fs.readFileSync(SERVER_PID_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (data && data.pid === process.pid) {
      fs.unlinkSync(SERVER_PID_FILE);
    }
  } catch (_) {
    // Non-fatal cleanup
  }
}

module.exports = { registerStart, registerStop };
