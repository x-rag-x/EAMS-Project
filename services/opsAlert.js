'use strict';

/**
 * The server reporting a problem of its own (backups, email, Drive) to the Sudo Admins.
 * server.js plugs in the sender on the live server only; without one nothing is sent. The sender is not required here
 * because the notice code loads the mailer, which reports to this file.
 * Never throws and never blocks the work that found the problem.
 */
const QUIET_MS = 10 * 60 * 1000; // a failing mail server is hit many times a minute; ask the sender once in ten
const lastTry = new Map();
let sender = null;

function setSender(fn) {
  sender = fn;
  lastTry.clear();
}

/** problem: 'backup' | 'email' | 'drive'. `email: false` when email itself is the problem. */
async function raise(problem, message, { email } = {}) {
  if (!sender || Date.now() - (lastTry.get(problem) || 0) < QUIET_MS) return;
  lastTry.set(problem, Date.now());
  try {
    await sender(problem, message, { email });
  } catch (err) {
    console.warn('[opsAlert] could not raise', problem, err.name);
  }
}

module.exports = { raise, setSender };
