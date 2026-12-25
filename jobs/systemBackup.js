'use strict';

const mongoose = require('mongoose');
const M = require('../models');
const { getSetting } = require('../utils/settingsCache');
const { createFullBackup } = require('../services/backupRestoreService');
const jobTimer = require('../utils/jobTimer');

let _running = false;
let _doneYmd = ''; // nothing more to do on this day
const MAX_TRIES = 4; // the first and three more
const RETRY_MS = 15 * 60 * 1000;

function currentIstHm() {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = {};
  for (const p of fmt.formatToParts(new Date())) parts[p.type] = p.value;
  const hr = parts.hour === '24' ? '00' : parts.hour;
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, hm: `${hr}:${parts.minute}` };
}

/**
 * One backup a day, at the set time or as soon after it as the server is up. Tries are counted from the records, so a
 * restart neither repeats a good backup nor starts the count again.
 */
async function tick() {
  if (_running) return;
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return;
  _running = true;
  try {
    const cfg = await getSetting('backup').catch(() => null);
    if (!cfg || cfg.scheduleEnabled === false) return;
    const targetHm = String(cfg.time || '02:00').trim();
    const { ymd, hm } = currentIstHm();
    // A developer's computer only keeps the exact minute: starting it in the afternoon must not back up the database
    const due = process.env.NODE_ENV === 'development' ? hm === targetHm : hm >= targetHm;
    if (!due || _doneYmd === ymd) return;

    const tries = await M.BackupRecord.find({ type: 'scheduled', createdAt: { $gte: new Date(ymd + 'T00:00:00+05:30') } })
      .sort({ createdAt: -1 }).select('status createdAt error driveFileId').lean();
    if (tries.some(t => t.status === 'completed' && t.driveFileId)) {
      _doneYmd = ymd;
      return;
    }
    if (tries.length >= MAX_TRIES) return await giveUp(ymd, tries[0].error);
    if (tries.length && Date.now() - new Date(tries[0].createdAt).getTime() < RETRY_MS) return;

    let result;
    try {
      result = await createFullBackup({
        user: { name: 'System', username: 'system', role: 'sudo', trackId: 'SYS-SCHED' },
        ip: '127.0.0.1',
        userAgent: 'Muster Scheduler',
        kind: 'Scheduled',
        type: 'scheduled'
      });
    } catch (err) {
      console.warn('[SystemBackupJob] Scheduled backup error:', err.message);
      result = { status: 'failed', retry: true, failureReason: 'The backup stopped with an error' };
    }
    if (result.status === 'completed') _doneYmd = ymd;
    else if (!result.retry || tries.length + 1 >= MAX_TRIES) await giveUp(ymd, result.failureReason);
  } catch (err) {
    console.warn('[SystemBackupJob] Scheduled backup error:', err.message);
  } finally {
    _running = false;
  }
}

async function giveUp(ymd, reason) {
  _doneYmd = ymd;
  await require('../services/opsAlert').raise('backup', `The automatic backup failed today. ${reason || 'The reason is in Control › Backups'}. Open Control › Backups to run one.`);
}

module.exports = { ...jobTimer(() => { tick().catch(() => {}); }, 60 * 1000), tick, reset: () => { _doneYmd = ''; } };
