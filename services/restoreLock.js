/**
 * services/restoreLock.js
 * "Pause sign-ins and edits while restoring" (Bulk imports › Restore from backup).
 * In-memory, single instance (decision 6 in docs/bulk-roles-plan.md). Always released in a finally.
 * While active: non-Sudo-Admin writes and new sign-ins get 503 (middleware/maintenance.js).
 */
let state = null; // { by, startedAt, runId }

const MESSAGE = 'Muster is restoring a backup. Sign-ins and edits are paused for a few minutes. Please try again shortly.';

function acquire(info) {
  if (state) return false;
  state = { by: info.by || '', startedAt: new Date(), runId: info.runId || '' };
  return true;
}

function release() {
  state = null;
}

function isActive() {
  return Boolean(state);
}

function current() {
  return state ? { ...state } : null;
}

module.exports = { acquire, release, isActive, current, MESSAGE };
