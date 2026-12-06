/**
 * jobs/importWindow.js
 * Opens and closes the student import window on its dates (Bulk imports, PROMPT §7.2).
 * A manual close always wins. Imports already past 'draft' can still finish after closing.
 */
'use strict';

const mongoose = require('mongoose');
const M = require('../models');

let timer = null;
let isRunning = false;

async function sweep(now = new Date()) {
  if (isRunning) return { opened: 0, closed: 0 };
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return { opened: 0, closed: 0 };
  isRunning = true;
  try {
    const opened = await M.ImportWindow.updateMany(
      { status: 'scheduled', opensAt: { $lte: now }, closesAt: { $gt: now } },
      { $set: { status: 'open' }, $push: { history: { action: 'opened', by: 'SYSTEM', at: now, detail: 'Opened on its date' } } }
    );
    const closed = await M.ImportWindow.updateMany(
      { status: { $in: ['open', 'scheduled'] }, closesAt: { $lte: now } },
      { $set: { status: 'closed', closedBy: 'SYSTEM', closedAt: now }, $push: { history: { action: 'closed', by: 'SYSTEM', at: now, detail: 'Closed on its date' } } }
    );
    return { opened: opened.modifiedCount || 0, closed: closed.modifiedCount || 0 };
  } catch (err) {
    console.error('[ImportWindow Job] sweep error:', err.message);
    return { opened: 0, closed: 0, error: err.message };
  } finally {
    isRunning = false;
  }
}

function startJob(intervalMs = 10 * 60 * 1000) {
  if (timer) return;
  timer = setInterval(() => { sweep().catch(() => {}); }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  if (mongoose.connection && mongoose.connection.readyState === 1) sweep().catch(() => {});
  else if (mongoose.connection) mongoose.connection.once('connected', () => sweep().catch(() => {}));
}

function stopJob() {
  if (timer) clearInterval(timer);
  timer = null;
  isRunning = false;
}

module.exports = { sweep, startJob, stopJob };
